import { activityCounts } from './activity.js'
import { observeBadges } from './badges.js'

const namespace = 'dsh-workspace-pulse'
const sidebar = 'sidebar.workspaces'
const strings = {
  zh: {
    unreadOne: '{count} 个未读会话', unreadMany: '{count} 个未读会话',
    runningOne: '{count} 个会话正在运行', runningMany: '{count} 个会话正在运行',
  },
  en: {
    unreadOne: '{count} unread session', unreadMany: '{count} unread sessions',
    runningOne: '{count} session running', runningMany: '{count} sessions running',
  },
}

export const inject = ['sessions', 'workspaces', 'uiSession', 'uiSession.sessionStatus', 'slots', 'locale']

/** 启用后只订阅客户端已有的列表投影，停用时释放监听和标记。 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(namespace, strings))
  ctx.effect(() => {
    const t = ctx.locale.bind(namespace)
    const status = ctx.uiSession.sessionStatus
    const sessions = ctx.sessions.list
    const { list: workspaces, sidebarFilter } = ctx.workspaces
    let view
    let stopView
    let groupRows

    function readCounts() {
      const settings = view?.getSnapshot()
      return settings ? activityCounts(workspaces.getSnapshot(), sessions.getSnapshot(), status.getSnapshot(),
        settings, sidebarFilter?.getSnapshot().filterRows, groupRows) : new Map()
    }
    const badges = observeBadges(document, (kind, count) => t(kind + (count === 1 ? 'One' : 'Many'), { count }), readCounts)
    const refreshCounts = badges.update

    function followView() {
      // WorkspaceBrowser 的 handle 返回与原生侧栏共用的浏览状态实例。
      const next = ctx.slots.entries(sidebar).find(entry => entry.locale === 'workspace')?.store?.create()
      if (next === view) return
      stopView?.()
      view = next
      stopView = view?.subscribe(refreshCounts)
      refreshCounts()
    }

    const stop = [
      sessions.subscribe(refreshCounts),
      workspaces.subscribe(refreshCounts),
      status.subscribe(refreshCounts),
      ctx.locale.subscribe(badges.refresh),
      ctx.slots.subscribe(sidebar, followView),
    ]
    if (sidebarFilter) stop.push(sidebarFilter.subscribe(refreshCounts))
    followView()
    // Order 可以先于或晚于 Pulse 启用。退出分组或停用 Order 时立即恢复原生视图计数。
    ctx.inject(['workspaceGroupRows'], scope => scope.effect(() => {
      const stopRows = scope.workspaceGroupRows.observe(rows => {
        groupRows = rows
        refreshCounts()
      })
      return () => {
        stopRows()
        groupRows = undefined
        refreshCounts()
      }
    }))
    return () => {
      stopView?.()
      for (const dispose of stop) dispose()
      badges.dispose()
    }
  }, 'workspace-pulse: collapsed workspace badges')
}
