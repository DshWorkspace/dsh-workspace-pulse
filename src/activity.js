import { deriveGroups, owningParentFolder } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'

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
    archivedFilter: view.archivedFilter,
  }
  // 每个逻辑位置作为一个独立分区，复用原生投影的归档、草稿和子智能体规则。
  // 按分组时 DSH 仍保留之前的视图偏好，不能再按目录路径累加。
  const items = groupRows ? Array.from(groupRows, ([workspaceId, sessionIds]) => ({ workspaceId, sessionIds }))
    : filterRows ? filterRows(workspaces.items, sessions, rowState) : workspaces.items
  const groups = deriveGroups(sessions, items, rowState, statuses, { expandedGroups: items.map(row => row.workspaceId) })

  const nested = !groupRows && view.groupBy === 'workspace-tree'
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
