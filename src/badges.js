import css from './badges.css'

const listSelector = '[data-sidebar-list-area]'
const rowSelector = '[role="treeitem"]:is([data-row-key^="workspace:"], [data-row-key^="group:"])'
const badgeSelector = '[data-dsh-workspace-pulse]'

/** 原生 Workspace 行没有标记插槽，使用行身份添加可独立清除的数字。 */
export function observeBadges(document, labelFor, readCounts) {
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)

  let counts = new Map()
  const marked = new WeakSet()
  let dirty = false
  let queued = false
  let disposed = false

  function renderBadge(row, kind, count, before) {
    let badge = row.querySelector(`:scope > [data-dsh-workspace-pulse="${kind}"]`)
    if (!count) {
      badge?.remove()
      return
    }
    if (!badge) {
      badge = document.createElement('span')
      badge.setAttribute('data-dsh-workspace-pulse', kind)
      badge.setAttribute('role', 'img')
      row.insertBefore(badge, before)
    }
    const text = String(count)
    const label = labelFor(kind, count)
    if (badge.textContent !== text) badge.textContent = text
    if (badge.title !== label) {
      badge.title = label
      badge.setAttribute('aria-label', label)
    }
    return badge
  }

  function render() {
    queued = false
    if (disposed) return
    // 同一次状态变化可能同时通知会话、状态和分组。等已有的渲染微任务读取最终快照。
    if (dirty) {
      dirty = false
      counts = readCounts()
    }
    for (const row of document.querySelectorAll(`${listSelector} ${rowSelector}`)) {
      const id = row.getAttribute('data-row-key')
      const activity = row.getAttribute('aria-expanded') === 'false' ? counts.get(id) : undefined
      if (!activity && !marked.has(row)) continue
      if (activity) marked.add(row)
      else marked.delete(row)
      // 从操作按钮往左插入，任一计数重新出现时仍保持绿左蓝右。
      const actions = row.lastElementChild
      const running = renderBadge(row, 'running', activity?.running, actions)
      renderBadge(row, 'unread', activity?.unread, running ?? actions)
    }
    observer.takeRecords()
  }

  function refresh() {
    if (queued || disposed) return
    queued = true
    queueMicrotask(render)
  }

  const observer = new document.defaultView.MutationObserver(records => {
    const relevant = records.some(({ target, addedNodes }) => target.closest(listSelector)
      || Array.from(addedNodes).some(node => node.nodeType === 1 && (node.matches(listSelector) || node.querySelector(listSelector))))
    if (relevant) refresh()
  })
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-expanded', 'data-row-key'] })

  return {
    refresh,
    update() {
      dirty = true
      refresh()
    },
    dispose() {
      disposed = true
      observer.disconnect()
      for (const badge of document.querySelectorAll(badgeSelector)) badge.remove()
      style.remove()
    },
  }
}
