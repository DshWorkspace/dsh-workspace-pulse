import assert from 'node:assert/strict'
import test from 'node:test'
import { activityCounts } from '../src/activity.js'

const workspace = (workspaceId, path, ...sessionIds) => ({ workspaceId, path, title: workspaceId, sessionIds })
const session = (id, extra = {}) => ({ id, retainedBy: {}, blank: false, running: false, updatedAt: 0, ...extra })
const view = { groupBy: 'workspace', archivedFilter: 'default' }

function sessionList(...sessions) {
  return { ids: sessions.map(row => row.id), byId: Object.fromEntries(sessions.map(row => [row.id, row])), projectionsBySession: {} }
}

test('同组会话并行运行，结束后独立扣除，实时状态优先于列表摘要', () => {
  const list = sessionList(session('one', { running: true }), session('two'), session('archived', { running: true }))
  const workspaces = { items: [workspace('a', '/a', 'one', 'two', 'archived')], archivedSessionIds: ['archived'], pinnedSessionIds: [] }
  const statuses = new Map([['two', { running: true }]])
  assert.deepEqual(activityCounts(workspaces, list, statuses, view).get('a'), { unread: 0, running: 2 })
  statuses.set('one', { running: false })
  assert.deepEqual(activityCounts(workspaces, list, statuses, view).get('a'), { unread: 0, running: 1 })
  statuses.set('two', { running: false })
  assert.equal(activityCounts(workspaces, list, statuses, view).has('a'), false)
})

test('运行中的子智能体归到主会话，主会话同时运行也只计一次', () => {
  const list = sessionList(session('main', { running: true }), session('child', { origin: 'subagent', running: true }))
  list.projectionsBySession.main = { values: { subagentCatalog: [{ id: 'child' }] } }
  const workspaces = { items: [workspace('a', '/a', 'main', 'child')], archivedSessionIds: [], pinnedSessionIds: [] }
  const statuses = new Map([['main', { completionUnread: true }]])
  const counts = () => activityCounts(workspaces, list, statuses, view).get('a')
  assert.deepEqual(counts(), { unread: 0, running: 1 })
  statuses.set('main', { running: false, completionUnread: true })
  assert.deepEqual(counts(), { unread: 0, running: 1 })
  statuses.set('child', { running: false, completionUnread: true })
  assert.deepEqual(counts(), { unread: 1, running: 0 })
  statuses.set('main', { running: false })
  assert.equal(counts(), undefined)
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
  const counts = () => activityCounts(workspaces, list, statuses, { ...view, archivedFilter: 'show' }).get('a')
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
  const count = rows => activityCounts(workspaces, list, statuses, tree, rows).get('a')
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
    ['root', { unread: 1, running: 0 }],
    ['similar', { unread: 0, running: 1 }],
    ['leaf', { unread: 1, running: 1 }],
  ])
  assert.deepEqual(activityCounts(workspaces, list, statuses, view), own)
  assert.deepEqual(activityCounts(workspaces, list, statuses, { ...view, groupBy: 'workspace-tree' }),
    new Map([...own, ['root', { unread: 2, running: 1 }], ['middle', { unread: 1, running: 1 }]]))
})
