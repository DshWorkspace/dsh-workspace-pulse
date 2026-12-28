import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import pkg from '../package.json' with { type: 'json' }

const root = resolve(import.meta.dirname, '..')
const runtime = join(root, '.runtime')
const dsh = process.env.DSH_WORKSPACE_PULSE_DSH_BIN ?? 'dsh'
const order = process.env.DSH_ORDER_PLUGIN
const codex = process.env.DSH_CODEX_PLUGIN
const multiDirectory = process.argv.includes('--multi-directory')
const artifact = join(root, 'artifacts', `${pkg.name}-${pkg.version}.tgz`)
const prompts = ['Hold fixture one', 'Hold fixture two', 'Hold fixture child']

function deadline(promise, description) {
  return Promise.race([promise, setTimeout(15_000, undefined, { ref: false }).then(() => {
    throw new Error(`等待超时：${description}`)
  })])
}

/** 通过本地 Messages 流控制各会话结束时机，由 DSH 自己产生运行状态。 */
async function startModel() {
  const runs = new Map(prompts.map(text => [text, { started: Promise.withResolvers(), finish: Promise.withResolvers() }]))
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { stream, messages } = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    const message = { id: `msg_${randomUUID()}`, model: 'deepseek-v4-flash', usage: { input_tokens: 3, output_tokens: 1 } }
    if (!stream) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        ...message, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Pulse fixture' }], stop_reason: 'end_turn',
      }))
      return
    }

    const last = JSON.stringify(messages?.at(-1) ?? {})
    const run = runs.get(prompts.find(text => last.includes(text)))
    const encode = event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.write(encode({ type: 'message_start', message: { ...message, type: 'message', role: 'assistant', content: [] } }))
    run?.started.resolve()
    await run?.finish.promise
    response.end([
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Fixture complete.' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
      { type: 'message_stop' },
    ].map(encode).join(''))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, runs }
}

async function seedWorkspaces(home) {
  const parent = join(home, 'Pulse Parent')
  const child = join(parent, 'Pulse Child')
  const sibling = join(home, 'Pulse Other')
  await Promise.all([mkdir(child, { recursive: true }), mkdir(sibling)])
  const time = new Date().toISOString()
  const other = ['Pulse Other', sibling]
  const rows = [['Pulse Parent', parent], ['Pulse Child', child], other]
  const tables = { workspaces: {} }
  if (multiDirectory) {
    // 只有 Pulse Parent 是原生树的父行。另两行分别将同一路径作为附加目录和主目录。
    other.push(parent)
    rows.unshift(['Pulse Twin', parent])
    tables.environments = {}
  }
  for (const [title, ...paths] of rows) {
    const row = { title, sessionIds: [], createdAt: time, updatedAt: time }
    if (multiDirectory) {
      row.defaultEnvironmentId = randomUUID()
      tables.environments[row.defaultEnvironmentId] = {
        resources: paths.map(path => ({ kind: 'dir', path })), createdAt: time, updatedAt: time,
      }
    } else row.path = paths[0]
    tables.workspaces[randomUUID()] = row
  }
  const workspaceIds = Object.keys(tables.workspaces)
  await mkdir(join(home, 'storages'))
  await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: multiDirectory ? 3 : 2 },
    global: { initialized: true, workspaceIds, defaultWorkspaceId: workspaceIds[0], pinnedSessionIds: [], archivedSessionIds: [] },
    tables,
  }))
}

await mkdir(runtime, { recursive: true })
process.env.TMPDIR = runtime
const home = await mkdtemp(join(runtime, 'web-'))
const { server, runs } = await startModel()
const env = {
  ...process.env,
  HOME: home,
  TMPDIR: home,
  DSH_HOME: home,
  DEEPSEEK_API_KEY: 'workspace-pulse-local-test',
  DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}`,
}
const plugin = (...args) => promisify(execFile)(dsh, ['plugin', '--profile', 'web', ...args, '--store-dir', join(home, 'pnpm-store')],
  { cwd: home, env, timeout: 45_000 })
let host, hostExit, browser

async function startWeb() {
  host = spawn(dsh, ['--profile', 'web', '--no-open', '--port', '0'], { cwd: home, env, stdio: ['ignore', 'pipe', 'inherit'] })
  hostExit = once(host, 'close')
  const lines = createInterface({ input: host.stdout })
  try {
    return await deadline((async () => {
      for await (const line of lines) if (line.startsWith('dsh web: ')) return line.slice('dsh web: '.length)
      throw new Error('DSH 未发布地址')
    })(), 'DSH Web 启动')
  } finally {
    lines.close()
  }
}

try {
  await writeFile(join(home, 'package.json'), '{"name":"pulse-web-fixture","private":true}')
  await seedWorkspaces(home)
  const packages = [artifact]
  if (order) packages.push(resolve(order))
  if (process.argv.includes('--order-first')) packages.reverse()
  if (codex) {
    packages.push(resolve(codex))
    env.CODEX_HOME = home
    env.DSH_CODEX_SOCKET = join(home, 'offline.sock')
  }
  await plugin('add', ...packages)
  const url = await startWeb()
  const origin = new URL(url).origin
  // Chromium 的 Unix 套接字路径长度有限，临时目录少嵌套两层。
  browser = await chromium.launch({
    executablePath: process.env.DSH_WORKSPACE_PULSE_CHROMIUM, env: { ...env, TMPDIR: root }, headless: true,
  })
  const context = await browser.newContext({ viewport: { width: 1400, height: 960 }, locale: 'en-US' })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource:')) errors.push(message.text())
  })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.goto(url)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()

  const row = title => page.locator('[data-row-key^="workspace:"]').filter({ has: page.getByText(title, { exact: true }) })
  const parent = row('Pulse Parent')
  const child = row('Pulse Child')
  const other = row('Pulse Other')
  const twin = row('Pulse Twin')
  const badge = '[data-dsh-workspace-pulse]'
  const running = (workspace, n) => workspace.getByRole('img', { name: `${n} session${n === 1 ? '' : 's'} running`, exact: true })
  const unread = workspace => workspace.getByRole('img', { name: '1 unread session', exact: true })
  const main = page.locator('[data-slot="main"]')
  const current = main.locator('[data-conversation-session]:visible')

  async function send(conversation, prompt) {
    const editor = conversation.locator('[data-composer-input][contenteditable="true"]:visible')
    await editor.pressSequentially(prompt)
    await conversation.getByRole('button', { name: 'Send message', exact: true }).click()
    await deadline(runs.get(prompt).started.promise, prompt)
  }

  async function startSession(workspace, title, prompt, reuseDraft = false) {
    const previous = await current.getAttribute('data-conversation-session')
    await workspace.hover()
    await workspace.getByRole('button', { name: `New session in ${title}`, exact: true }).click()
    const next = reuseDraft ? current : main.locator(`[data-conversation-session]:not([data-conversation-session="${previous}"]):visible`)
    await send(next, prompt)
    return page.locator(`[data-row-key="session:${await next.getAttribute('data-conversation-session')}"]`)
  }

  async function collapse(workspace) {
    if (await workspace.getAttribute('aria-expanded') === 'true') await workspace.click()
    assert.equal(await workspace.getAttribute('aria-expanded'), 'false')
    await main.hover()
  }

  async function checkPair(workspace) {
    await unread(workspace).waitFor()
    await running(workspace, 1).waitFor()
    const badges = await workspace.locator(badge).evaluateAll(nodes => nodes.map(node => ({
      label: node.getAttribute('aria-label'),
      text: node.textContent,
      color: getComputedStyle(node).color.match(/\d+/g).map(Number),
      left: node.getBoundingClientRect().left,
      right: node.getBoundingClientRect().right,
    })))
    assert.deepEqual(badges.map(b => [b.label, b.text]), [['1 unread session', '1'], ['1 session running', '1']])
    const [left, right] = badges
    const bounds = await workspace.boundingBox()
    assert.ok(bounds.x <= left.left && right.right <= bounds.x + bounds.width)
    assert.ok(left.right <= right.left)
    assert.ok(left.color[1] > Math.max(left.color[0], left.color[2]))
    assert.ok(right.color[2] > Math.max(right.color[0], right.color[1]))
  }

  // 行框居中时字形仍可能偏低。用截图中比浅色底更鲜明的像素测量数字上下留白。
  async function checkDigitCenter(counter) {
    const png = await counter.screenshot()
    const [top, bottom] = await page.evaluate(async data => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + data
      await image.decode()
      const { width, height } = image
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(image, 0, 0)
      const pixels = ctx.getImageData(0, 0, width, height).data
      const rows = Array(height).fill(0)
      for (let i = 0; i < pixels.length; i += 4) {
        const [r, g, b] = pixels.subarray(i, i + 3)
        const y = Math.floor(i / 4 / width)
        rows[y] = Math.max(rows[y], Math.max(r, g, b) - Math.min(r, g, b))
      }
      const threshold = Math.max(...rows) / 2
      return [rows.findIndex(v => v > threshold), rows.reverse().findIndex(v => v > threshold)]
    }, png.toString('base64'))
    assert.ok(top > 0 && bottom > 0 && Math.abs(top - bottom) <= 1, `计数数字上方留白 ${top}px，下方留白 ${bottom}px`)
  }

  const menu = name => page.getByRole('menuitem', { name, exact: true })
  const group = title => page.locator('[data-row-key^="group:"]').filter({ has: page.getByText(title, { exact: true }) })
  async function option(name) {
    await page.getByRole('button', { name: 'View options', exact: true }).click()
    await menu(name).click()
  }

  // 0.3 在卡片上切换，0.4 从左侧列表进入包详情。只操作对应包的总开关。
  async function pluginSwitch(name) {
    const entry = page.locator(`[data-plugin-package="${name}"]`)
    await entry.waitFor()
    const toggle = entry.getByRole('switch')
    if (await toggle.isVisible()) return toggle
    const button = entry.getByRole('button')
    const title = await button.getAttribute('aria-label')
    await button.click()
    return page.locator(`[data-plugin-detail="${name}"]`).getByRole('switch', { name: `Enable ${title}`, exact: true })
  }

  // 使用真实的移动、复制和折叠操作。父目录与子目录的物理关系只在原生树中参与计数。
  async function checkGroups() {
    async function nameGroup(name) {
      const input = page.getByRole('textbox', { name: 'Group name' })
      await input.fill(name)
      await input.press('Enter')
      await group(name).waitFor()
    }
    async function place(workspace, action, destination) {
      await workspace.click({ button: 'right' })
      await menu(action).hover()
      await menu(destination).click()
    }
    const projects = group('Recent projects')
    const sessions = group('Recent sessions')
    const outer = group('Outer')
    const inner = group('Inner')
    await option('By group')
    await collapse(projects)
    await collapse(sessions)
    await running(projects, 1).waitFor()
    await running(sessions, 1).waitFor()
    await sessions.click()
    await page.locator('[data-row-key^="session:recent:"]').click({ button: 'middle' })
    await page.getByText('Sessions with new activity will appear here', { exact: true }).waitFor()
    await collapse(sessions)
    await running(projects, 1).waitFor()
    assert.equal(await sessions.locator(badge).count(), 0)
    await collapse(parent)
    await unread(parent).waitFor()
    assert.equal(await parent.locator(badge).count(), 1)
    await collapse(child)
    await running(child, 1).waitFor()
    await place(parent, 'Move to group', 'New group…')
    await nameGroup('Outer')
    await outer.click({ button: 'right' })
    await menu('New subgroup…').click()
    await nameGroup('Inner')
    await place(parent, 'Move to group', 'Outer / Inner')
    await place(child, 'Move to group', 'Outer / Inner')
    await place(parent, 'Create copy in', 'Outer')
    await parent.nth(1).waitFor()
    await main.hover()
    await unread(parent.nth(0)).waitFor()
    await unread(parent.nth(1)).waitFor()
    await collapse(inner)
    await checkPair(inner)
    await collapse(outer)
    await inner.waitFor({ state: 'detached' })
    await checkPair(outer)
    await outer.hover()
    assert.equal(await outer.locator(badge + ':visible').count(), 0)
    await outer.getByRole('button', { name: 'Pin group' }).click()
    await main.hover()
    await checkPair(outer)
    await outer.click()
    await outer.locator(badge).first().waitFor({ state: 'detached' })
    await checkPair(inner)
    await collapse(outer)
    await option('In one list')
    await outer.waitFor({ state: 'detached' })
    assert.equal(await page.locator(badge).count(), 0)
    await option('By group')
    await checkPair(outer)
    await option('Workspace Tree')
    await checkPair(parent)
    await option('By group')
    await checkPair(outer)
    console.log('分组嵌套、副本去重、智能组、悬停置顶和切换原生视图通过')
  }

  // 同一个 Host 的聚合页复用分组。用空 Codex 清单隔离个人数据，实际的 DSH 会话仍在运行。
  async function checkSources() {
    const aggregate = await context.newPage()
    aggregate.setDefaultTimeout(10000)
    aggregate.on('pageerror', error => errors.push(error.message))
    await aggregate.route('**/api/codex/catalog*', route => route.fulfill({ json: {
      projects: [], threads: [], workspacePaths: {}, complete: true,
    } }))
    await aggregate.route('**/api/codex/archived*', route => route.fulfill({ json: { threads: [], workspacePaths: {} } }))
    const address = new URL(page.url())
    address.searchParams.set('mode', 'aggregate')
    await aggregate.goto(address.href)
    const outer = aggregate.locator('[data-row-key^="group:"]').filter({ hasText: 'Outer' })
    const projects = aggregate.locator('[data-row-key="group:projects"]')
    await running(outer, 1).waitFor()
    await running(projects, 1).waitFor()
    await aggregate.getByRole('button', { name: 'View options' }).click()
    await aggregate.getByRole('menuitem', { name: 'DSH', exact: true }).click()
    await aggregate.locator(badge).first().waitFor({ state: 'detached' })
    await outer.waitFor()
    await aggregate.getByRole('menuitem', { name: 'All', exact: true }).click()
    await running(outer, 1).waitFor()
    await running(projects, 1).waitFor()
    await aggregate.close()
    console.log('聚合页切换 Agents 后，父组和最近项目计数随来源更新')
  }

  // 初始草稿属于列表第一项。同主目录也不能复用另一个工作区的草稿。
  const first = await startSession(parent, 'Pulse Parent', prompts[0], !multiDirectory)
  const second = await startSession(parent, 'Pulse Parent', prompts[1])
  await collapse(parent)
  await running(parent, 2).waitFor()
  assert.equal(await running(parent, 2).textContent(), '2')
  assert.equal(await other.locator(badge).count(), 0)
  if (multiDirectory) {
    await collapse(twin)
    await collapse(other)
    assert.equal(await twin.locator(badge).count(), 0)
  }
  await parent.click()
  await parent.locator(badge).waitFor({ state: 'detached' })
  await collapse(parent)
  await running(parent, 2).waitFor()
  runs.get(prompts[0]).finish.resolve()
  await checkPair(parent)
  await checkDigitCenter(unread(parent))
  await checkDigitCenter(running(parent, 1))
  await parent.hover()
  await parent.getByRole('button', { name: 'New session in Pulse Parent', exact: true }).waitFor()
  assert.equal(await parent.locator(`${badge}:visible`).count(), 0)
  await other.hover()
  await unread(parent).waitFor()
  await running(parent, 1).waitFor()
  runs.get(prompts[1]).finish.resolve()
  await running(parent, 1).waitFor({ state: 'detached' })
  await unread(parent).waitFor()
  await parent.click()
  await parent.locator(badge).first().waitFor({ state: 'detached' })
  await first.locator('[data-state="done"]').waitFor()
  await first.click()
  await first.locator('[data-state="done"]').waitFor({ state: 'detached' })
  await collapse(parent)
  await parent.locator(badge).waitFor({ state: 'detached' })

  await parent.click()
  await second.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click()
  await second.locator('[data-state="done"]').waitFor()
  await collapse(parent)
  await unread(parent).waitFor()
  if (order) {
    await option('By group')
    await option('Recent projects')
    await group('Recent projects').waitFor()
    await option('Recent sessions')
    await group('Recent sessions').waitFor()
    await option('WorkSpace')
  }
  await startSession(child, 'Pulse Child', prompts[2])
  await collapse(child)
  await running(child, 1).waitFor()
  assert.equal(await parent.locator(badge).count(), 1)
  await unread(parent).waitFor()
  await option('Workspace Tree')
  await checkPair(parent)
  await child.waitFor({ state: 'detached' })
  if (multiDirectory) {
    await twin.waitFor()
    assert.equal(await twin.locator(badge).count(), 0)
    assert.equal(await other.locator(badge).count(), 0)
    console.log('多目录和同主目录下，运行与未读计数只出现在原生树对应的父行')
  }
  if (order) await checkGroups()
  if (order && codex) await checkSources()
  if (!order) {
    await parent.click()
    await second.click({ button: 'right' })
    await menu('Archive session').click()
    await second.waitFor({ state: 'detached' })
    await collapse(parent)
    await running(parent, 1).waitFor()
    assert.equal(await parent.locator(badge).count(), 1)
    await option('Archived only')
    await parent.waitFor()
    await parent.locator(badge).first().waitFor({ state: 'detached' })
    await parent.click()
    await second.waitFor()
    await collapse(parent)
    await option('All conversations (show archived)')
    await running(parent, 1).waitFor()
    assert.equal(await parent.locator(badge).count(), 1)
    console.log('归档后移除未读，切换归档筛选时同步子工作区计数')
  }
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  if (order) {
    const toggle = await pluginSwitch('dsh-ws-manager')
    await toggle.click()
    await group('Outer').waitFor({ state: 'detached' })
    await checkPair(parent)
    await toggle.click()
    await checkPair(group('Outer'))
    runs.get(prompts[2]).finish.resolve()
    await running(group('Outer'), 1).waitFor({ state: 'detached' })
    await running(group('Recent projects'), 1).waitFor({ state: 'detached' })
    await group('Outer').locator('[data-dsh-workspace-pulse="unread"]').waitFor()
  } else await running(parent, 1).waitFor()
  const toggle = await pluginSwitch(pkg.name)
  await toggle.click()
  await page.locator(badge).first().waitFor({ state: 'detached' })
  await (order ? group('Outer') : parent).waitFor()
  if (order) {
    // 分组保持折叠，没有新的树操作，重新启用 Pulse 也要立即取得当前成员。
    await toggle.click()
    await group('Outer').locator('[data-dsh-workspace-pulse="unread"]').waitFor()
    console.log('两个插件分别停用和重新启用后，计数随当前视图恢复')
  }
  assert.deepEqual(errors, [])
  console.log('通过 DSH Web 验收：绿左蓝右、悬停隐藏与移开恢复、完成未读、已读清除、手动标未读、折叠汇总和停用清理')
} finally {
  await browser?.close()
  for (const run of runs.values()) run.finish.resolve()
  if (host?.exitCode === null) host.kill()
  await hostExit
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(home, { recursive: true, force: true })
}
