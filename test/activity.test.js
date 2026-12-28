import assert from 'node:assert/strict'
import test from 'node:test'
import { activityCounts } from '../src/activity.js'

const workspace = (workspaceId, path, ...sessionIds) => ({ workspaceId, path, title: workspaceId, sessionIds })
const session = (id, extra = {}) => ({ id, retainedBy: {}, blank: false, running: false, updatedAt: 0, ...extra })
const view = { groupBy: 'workspace', archivedFilter: 'default' }

function sessionList(...sessions) {
  return { ids: sessions.map(row => row.id), byId: Object.fromEntries(sessions.map(row => [row.id, row])), projectionsBySession: {} }
}

test('多个逻辑位置共享同一份活动投影，空闲会话不读取展示字段', () => {
  const idle = session('idle')
  const active = session('active', { running: true })
  const list = sessionList(idle, active)
  let idleReads = 0
  let activeReads = 0
  Object.defineProperty(idle, 'title', { get() { idleReads++; return 'idle' } })
  Object.defineProperty(active, 'title', { get() { activeReads++; return 'active' } })
  const rows = new Map(['workspace:a', 'workspace:copy', 'group:a'].map(key => [key, ['idle', 'active', 'missing']]))
  const counts = activityCounts({ items: [], pinnedSessionIds: [], archivedSessionIds: [] }, list, new Map(), view, null, rows)
  for (const key of rows.keys()) assert.deepEqual(counts.get(key), { unread: 0, running: 1 })
  assert.equal(idleReads, 0)
  assert.ok(activeReads <= 1)
})

test('同组会话并行运行，结束后独立扣除，实时状态优先于列表摘要', () => {
  const list = sessionList(session('one', { running: true }), session('two'), session('archived', { running: true }))
  const workspaces = { items: [workspace('a', '/a', 'one', 'two', 'archived')], archivedSessionIds: ['archived'], pinnedSessionIds: [] }
  const statuses = new Map([['two', { running: true }]])
  assert.deepEqual(activityCounts(workspaces, list, statuses, view).get('workspace:a'), { unread: 0, running: 2 })
  statuses.set('one', { running: false })
  assert.deepEqual(activityCounts(workspaces, list, statuses, view).get('workspace:a'), { unread: 0, running: 1 })
  statuses.set('two', { running: false })
  assert.equal(activityCounts(workspaces, list, statuses, view).has('workspace:a'), false)
})

test('运行中的子智能体归到主会话，主会话同时运行也只计一次', () => {
  const list = sessionList(session('main', { running: true }), session('child', { origin: 'subagent', running: true }))
  list.projectionsBySession.main = { values: { subagentCatalog: [{ id: 'child' }] } }
  const workspaces = { items: [workspace('a', '/a', 'main', 'child')], archivedSessionIds: [], pinnedSessionIds: [] }
  const statuses = new Map([['main', { completionUnread: true }]])
  const counts = () => activityCounts(workspaces, list, statuses, view).get('workspace:a')
  assert.deepEqual(counts(), { unread: 0, running: 1 })
  statuses.set('main', { running: false, completionUnread: true })
  assert.deepEqual(counts(), { unread: 0, running: 1 })
  statuses.set('child', { running: false, completionUnread: true })
  assert.deepEqual(counts(), { unread: 1, running: 0 })
  statuses.set('main', { running: false })
  assert.equal(counts(), undefined)
})

test('右侧对话不占侧栏行，不额外贡献运行和未读计数', () => {
  const list = sessionList(session('main', { running: true }),
    session('side', { origin: 'side', parentId: 'main', running: true }))
  const workspaces = { items: [workspace('a', '/a', 'main', 'side')], archivedSessionIds: [], pinnedSessionIds: [] }
  const statuses = new Map()
  const counts = () => activityCounts(workspaces, list, statuses, view).get('workspace:a')
  assert.deepEqual(counts(), { unread: 0, running: 1 })
  statuses.set('side', { running: false, completionUnread: true })
  statuses.set('main', { running: false })
  assert.equal(counts(), undefined)
})

test('旧视图未保存归档筛选时沿用侧栏默认值，来源筛选也读取相同值', () => {
  const list = sessionList(session('one', { running: true }), session('archived', { running: true }))
  const workspaces = { items: [workspace('a', '/a', 'one', 'archived')], archivedSessionIds: ['archived'], pinnedSessionIds: [] }
  const counts = activityCounts(workspaces, list, new Map(), { groupBy: 'workspace' }, (items, _, state) => {
    assert.equal(state.archivedFilter, 'default')
    return items
  })
  assert.deepEqual(counts.get('workspace:a'), { unread: 0, running: 1 })
})

test('未读数与原生绿点一致，已读后扣除，运行和等待交互优先', () => {
  const ids = ['done', 'failed', 'pending', 'working', 'archived']
  const list = sessionList(...ids.map(id => session(id)))
  const workspaces = { items: [workspace('a', '/a', ...ids)], archivedSessionIds: ['archived'], pinnedSessionIds: [] }
  const statuses = new Map([
    ['done', { completionUnread: true }],
    ['failed', { completionUnread: true, completionFailed: true }],
    ['pending', { completionUnread: true, pendingInteraction: { kind: 'question' } }],
    ['working', { completionUnread: true, running: true }],
    ['archived', { completionUnread: true }],
  ])
  const counts = () => activityCounts(workspaces, list, statuses, { ...view, archivedFilter: 'show' }).get('workspace:a')
  assert.deepEqual(counts(), { unread: 1, running: 1 })
  statuses.set('done', { completionUnread: false })
  assert.deepEqual(counts(), { unread: 0, running: 1 })
  statuses.set('working', { completionUnread: true, running: false })
  statuses.set('pending', { completionUnread: true })
  assert.deepEqual(counts(), { unread: 2, running: 0 })
  assert.equal(activityCounts(workspaces, list, statuses, { ...view, groupBy: 'flat' }).size, 0)
})

test('按侧栏筛选后的成员计算绿蓝数字和父级汇总，切换来源不修改原列表', () => {
  const list = sessionList(session('one'), session('two', { running: true }), session('child'))
  const workspaces = { items: [workspace('a', '/a', 'one', 'two'), workspace('b', '/a/b', 'child')],
    archivedSessionIds: [], pinnedSessionIds: [] }
  const statuses = new Map([['one', { completionUnread: true }], ['child', { completionUnread: true }]])
  const tree = { ...view, groupBy: 'workspace-tree' }
  const count = rows => activityCounts(workspaces, list, statuses, tree, rows).get('workspace:a')
  assert.deepEqual(count(([parent]) => [{ ...parent, sessionIds: ['two'] }]), { unread: 0, running: 1 })
  assert.deepEqual(count(([parent, child]) => [{ ...parent, sessionIds: [] }, child]), { unread: 1, running: 0 })
  assert.equal(count(() => []), undefined)
  assert.deepEqual(count(), { unread: 2, running: 1 })
})

test('工作区树沿真实目录边界汇总，普通分组只统计自身', () => {
  const list = sessionList(session('one', { running: true }), session('two', { running: true }), session('three'), session('four'))
  const statuses = new Map([['three', { completionUnread: true }], ['four', { completionUnread: true }]])
  const workspaces = { items: [
    workspace('root', '/project', 'four'),
    workspace('similar', '/project-other', 'two'),
    workspace('middle', '/project/src'),
    workspace('leaf', '/project/src/deep', 'one', 'three'),
  ], archivedSessionIds: [], pinnedSessionIds: [] }
  const own = new Map([
    ['workspace:root', { unread: 1, running: 0 }],
    ['workspace:similar', { unread: 0, running: 1 }],
    ['workspace:leaf', { unread: 1, running: 1 }],
  ])
  assert.deepEqual(activityCounts(workspaces, list, statuses, view), own)
  assert.deepEqual(activityCounts(workspaces, list, statuses, { ...view, groupBy: 'workspace-tree' }),
    new Map([...own, ['workspace:root', { unread: 2, running: 1 }], ['workspace:middle', { unread: 1, running: 1 }]]))
})

test('同主目录工作区按 ID 独立计数，树中只有侧栏选中的父行汇总子目录', () => {
  const list = sessionList(session('one', { cwd: '/extra' }), session('two', { running: true }), session('child'))
  const statuses = new Map([['one', { completionUnread: true }], ['child', { completionUnread: true }]])
  const workspaces = { items: [
    { ...workspace('a', '/project', 'one'), defaultEnvironmentId: 'env-a' },
    { ...workspace('b', '/project', 'two'), defaultEnvironmentId: 'env-b' },
    workspace('child', '/project/src', 'child'),
    workspace('extra', '/extra'),
  ], archivedSessionIds: [], pinnedSessionIds: [] }
  const tree = { ...view, groupBy: 'workspace-tree' }
  assert.deepEqual(activityCounts(workspaces, list, statuses, tree), new Map([
    ['workspace:a', { unread: 1, running: 0 }], ['workspace:b', { unread: 1, running: 1 }],
    ['workspace:child', { unread: 1, running: 0 }],
  ]))
  const filtered = activityCounts(workspaces, list, statuses, tree, rows => rows.filter(row => row.workspaceId !== 'b'))
  assert.deepEqual(filtered.get('workspace:a'), { unread: 2, running: 0 })
  assert.equal(filtered.has('workspace:b'), false)
})

test('逻辑行以 Order 筛选后的会话为准，忽略原生视图偏好，保留归档和实时状态规则', () => {
  const list = sessionList(session('one'), session('two', { running: true }), session('loose'),
    session('hidden', { running: true }), session('archived', { running: true }))
  const statuses = new Map([['one', { completionUnread: true }], ['loose', { completionUnread: true }]])
  const workspaces = { items: [workspace('a', '/a', 'one', 'hidden'), workspace('b', '/a/b', 'two', 'archived')],
    archivedSessionIds: ['archived'], pinnedSessionIds: [] }
  const rows = new Map([
    ['workspace:a', ['one']], ['workspace:copy', ['one']], ['group:a', ['two', 'archived']],
    ['group:sessions', ['two', 'loose']], ['group:empty', []],
  ])
  const count = (groupBy, archivedFilter = 'default') => activityCounts(workspaces, list, statuses,
    { groupBy, archivedFilter }, () => assert.fail('逻辑行已筛选'), rows)
  const expected = new Map([
    ['workspace:a', { unread: 1, running: 0 }], ['workspace:copy', { unread: 1, running: 0 }],
    ['group:a', { unread: 0, running: 1 }], ['group:sessions', { unread: 1, running: 1 }],
  ])
  assert.deepEqual(count('flat'), expected)
  assert.deepEqual(count('workspace-tree'), expected)
  assert.deepEqual(count('workspace', 'only'), new Map([['group:a', { unread: 0, running: 1 }]]))
  statuses.set('one', { completionUnread: false })
  statuses.set('two', { running: false })
  assert.deepEqual(count('workspace'), new Map([['group:sessions', { unread: 1, running: 0 }]]))
  rows.clear()
  assert.equal(count('workspace-tree').size, 0)
})
