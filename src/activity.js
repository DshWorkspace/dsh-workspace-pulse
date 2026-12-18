import { deriveGroups, owningParentFolder } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'

/** 使用原生侧栏的完整会话投影汇总活动，保留分组与筛选规则。 */
export function activityCounts(workspaces, sessions, statuses, view, filterRows) {
  const counts = new Map()
  if (view.groupBy === 'flat') return counts

  function add(workspaceId, unread, running) {
    const total = counts.get(workspaceId) ?? { unread: 0, running: 0 }
    total.unread += unread
    total.running += running
    counts.set(workspaceId, total)
  }

  const rowState = {
    archivedSessionIds: workspaces.archivedSessionIds,
    pinnedSessionIds: workspaces.pinnedSessionIds,
    archivedFilter: view.archivedFilter,
  }
  // 聚合页先按侧栏来源筛选，再按可见目录建立父子关系。折叠和「显示更多」不影响计数。
  const items = filterRows ? filterRows(workspaces.items, sessions, rowState) : workspaces.items
  const groups = deriveGroups(sessions, items, rowState, statuses, { expandedGroups: items.map(row => row.workspaceId) })

  const nested = view.groupBy === 'workspace-tree'
  const idsByPath = new Map(nested ? items.map(({ path, workspaceId }) => [path, workspaceId]) : [])
  const paths = [...idsByPath.keys()]
  for (const group of groups) {
    if (group.workspaceId === undefined) continue
    let unread = 0
    let running = 0
    for (const session of group.sessions) {
      // DSH 会保留上一轮的未读标记，运行或等待交互时会话行不显示绿点。
      if (session.running || session.runningSubagentCount > 0) running++
      else if (session.completed && !session.failed && !session.archived && !session.blank && !session.pendingInteraction) unread++
    }
    if (!unread && !running) continue
    add(group.workspaceId, unread, running)
    if (nested) {
      for (let path = owningParentFolder(group.cwd, paths); path !== undefined; path = owningParentFolder(path, paths)) {
        add(idsByPath.get(path), unread, running)
      }
    }
  }
  return counts
}
