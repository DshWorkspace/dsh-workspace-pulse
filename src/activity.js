import { deriveFlat, owningParentFolder } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'

// 同一会话可能出现在工作区、副本和多个组中。只把可能有计数的 ID 交给原生投影，
// 仍由 DSH 判断可见性、归档、草稿、子智能体和等待交互状态。
function activeSessions(items, sessions, rowState, statuses) {
  const ids = new Set()
  for (const item of items) {
    for (const id of item.sessionIds) {
      const status = statuses.get(id)
      if (status?.completionUnread || (status?.running ?? sessions.byId[id]?.running)
        || sessions.projectionsBySession[id]?.values.subagentCatalog?.length) ids.add(id)
    }
  }
  const activity = new Map()
  if (!ids.size) return activity
  for (const session of deriveFlat(sessions, [...ids], rowState, statuses)) {
    // 运行和等待交互时，上一轮的未读标记不会显示为绿点。
    if (session.running || session.runningSubagentCount > 0) activity.set(session.id, 'running')
    else if (session.completed && !session.failed && !session.archived && !session.blank && !session.pendingInteraction) {
      activity.set(session.id, 'unread')
    }
  }
  return activity
}

/** 按侧栏行键汇总活动。Order 提供的折叠行已按来源筛选并去重，原生视图按工作区 ID 定位。 */
export function activityCounts(workspaces, sessions, statuses, view, filterRows, groupRows) {
  const counts = new Map()
  if (!groupRows && view.groupBy === 'flat') return counts

  function add(workspaceId, unread, running) {
    const key = groupRows ? workspaceId : 'workspace:' + workspaceId
    const total = counts.get(key) ?? { unread: 0, running: 0 }
    total.unread += unread
    total.running += running
    counts.set(key, total)
  }

  const rowState = {
    archivedSessionIds: workspaces.archivedSessionIds,
    pinnedSessionIds: workspaces.pinnedSessionIds,
    // 早期保存的侧栏视图没有该字段，与原生侧栏一样默认隐藏归档会话。
    archivedFilter: view.archivedFilter ?? 'default',
  }
  // 按分组时 DSH 仍保留之前的视图偏好，不能再按目录路径累加。
  const items = groupRows ? Array.from(groupRows, ([workspaceId, sessionIds]) => ({ workspaceId, sessionIds }))
    : filterRows ? filterRows(workspaces.items, sessions, rowState) : workspaces.items
  const activity = activeSessions(items, sessions, rowState, statuses)
  if (!activity.size) return counts

  const nested = !groupRows && view.groupBy === 'workspace-tree'
  // 多目录工作区的 path 是主目录。与侧栏一致，同路径的最后一行承接子目录，各行自身仍按 ID 统计。
  const idsByPath = new Map(nested ? items.map(({ path, workspaceId }) => [path, workspaceId]) : [])
  const paths = [...idsByPath.keys()]
  for (const item of items) {
    let unread = 0
    let running = 0
    for (const id of item.sessionIds) {
      const kind = activity.get(id)
      if (kind === 'running') running++
      else if (kind === 'unread') unread++
    }
    if (!unread && !running) continue
    add(item.workspaceId, unread, running)
    if (nested) {
      for (let path = owningParentFolder(item.path, paths); path !== undefined; path = owningParentFolder(path, paths)) {
        add(idsByPath.get(path), unread, running)
      }
    }
  }
  return counts
}
