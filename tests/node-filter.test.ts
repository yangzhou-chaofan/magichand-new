import { describe, expect, it } from 'vitest'
import type { TaskNode } from '../shared/types'
import {
  KIND_PRESETS,
  toggleKindPreset,
  EMPTY_NODE_FILTER,
  LEGACY_FLOW_FILTER_STORAGE_KEY,
  NODE_FILTERS_BY_PROJECT_STORAGE_KEY,
  NODE_FILTER_STORAGE_KEY,
  ROOT_FILTER_SCOPE,
  activeNodeFilterRuleCount,
  countNodeFilters,
  filterNodes,
  isNodeFilterActive,
  leavesFilterAfterRead,
  nodeFilterForProject,
  nodeFilterKind,
  nodeFilterScope,
  parseNodeFilter,
  parseNodeFiltersByProject,
  readStoredNodeFilter,
  readStoredNodeFiltersByProject,
  serializeNodeFilter,
  serializeNodeFiltersByProject,
  setNodeFilterForProject,
  toggleNodeFilterKind,
  toggleNodeFilterStatus,
  type NodeFilterByProject,
  type NodeFilterState,
} from '../src/lib/node-filter'

function node(id: string, overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    id,
    sessionId: 'session_1',
    parentId: null,
    title: `Task ${id}`,
    prompt: 'Do the thing',
    status: 'done',
    result: 'A finished result',
    error: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    completedAt: '2026-01-01T00:00:00.000Z',
    dshMessageId: null,
    finishReason: 'completed',
    durationMs: null,
    todos: [],
    activity: [],
    resultReadAt: '2026-01-01T00:01:00.000Z',
    ...overrides,
  }
}

const nodes = [
  node('read-done'),
  node('running', { status: 'running', result: '', resultReadAt: undefined }),
  node('queued', { status: 'queued', result: '', resultReadAt: undefined }),
  node('unread', { resultReadAt: null }),
  node('failed', { status: 'error', finishReason: 'error', resultReadAt: null }),
  node('stopped', { status: 'cancelled', finishReason: 'interrupted' }),
  node('note', { kind: 'note', result: '', resultReadAt: undefined }),
  node('thought', { kind: 'thought', result: '', resultReadAt: undefined }),
  node('result', {
    kind: 'artifact',
    artifact: { kind: 'table', title: 'Table', columns: ['A'], rows: [['1']] },
    resultReadAt: null,
  }),
]

describe('node filter system', () => {
  it('hides results or all non-todos without resetting status and time', () => {
    const base: NodeFilterState = { kinds: [], statuses: ['done'], timeRange: '7d' }
    const hidden = toggleKindPreset(base, KIND_PRESETS[0].kinds)
    const options = { now: Date.parse('2026-01-02T00:00:00Z'), timeZone: 'UTC' }
    const shown = (filter: NodeFilterState) => filterNodes(nodes, filter, options).map(item => item.id)
    expect(shown(hidden)).toEqual(['read-done', 'unread', 'note', 'thought'])
    expect(shown(toggleKindPreset(hidden, KIND_PRESETS[1].kinds))).toEqual(['read-done', 'unread'])
    expect(toggleKindPreset(parseNodeFilter(serializeNodeFilter(hidden)), KIND_PRESETS[0].kinds)).toEqual(base)
  })
  it('classifies artifact nodes as results and others by kind', () => {
    expect(nodeFilterKind(nodes[0])).toBe('task')
    expect(nodeFilterKind(nodes[6])).toBe('human-note')
    expect(nodeFilterKind(nodes[7])).toBe('thought')
    expect(nodeFilterKind(nodes[8])).toBe('result')
  })

  it('filters by any selected status', () => {
    const active = filterNodes(nodes, { statuses: ['active'], kinds: [], timeRange: 'all' })
    expect(active.map((item) => item.id)).toEqual(['running', 'queued'])

    const newOnly = filterNodes(nodes, { statuses: ['new'], kinds: [], timeRange: 'all' })
    expect(newOnly.map((item) => item.id)).toEqual(['unread', 'result'])

    const attention = filterNodes(nodes, { statuses: ['failed', 'stopped'], kinds: [], timeRange: 'all' })
    expect(attention.map((item) => item.id)).toEqual(['failed', 'stopped'])

    const done = filterNodes(nodes, { statuses: ['done'], kinds: [], timeRange: 'all' })
    expect(done.map((item) => item.id)).toEqual(['read-done', 'unread', 'note', 'thought', 'result'])
  })

  it('filters by node type and combines type with status using AND', () => {
    const notes = filterNodes(nodes, { statuses: [], kinds: ['human-note', 'thought'], timeRange: 'all' })
    expect(notes.map((item) => item.id)).toEqual(['note', 'thought'])

    const unreadResults = filterNodes(nodes, { statuses: ['new'], kinds: ['result'], timeRange: 'all' })
    expect(unreadResults.map((item) => item.id)).toEqual(['result'])

    const activeTasks = filterNodes(nodes, { statuses: ['active'], kinds: ['task'], timeRange: 'all' })
    expect(activeTasks.map((item) => item.id)).toEqual(['running', 'queued'])
  })

  it('returns every node when no rules are selected', () => {
    expect(isNodeFilterActive(EMPTY_NODE_FILTER)).toBe(false)
    expect(filterNodes(nodes, EMPTY_NODE_FILTER)).toHaveLength(nodes.length)
    expect(activeNodeFilterRuleCount(EMPTY_NODE_FILTER)).toBe(0)
  })

  it('drops a newly read node from a filter that matches New', () => {
    const unread = nodes.find((item) => item.id === 'unread')!
    const artifact = nodes.find((item) => item.id === 'result')!
    const running = nodes.find((item) => item.id === 'running')!
    const readDone = nodes.find((item) => item.id === 'read-done')!
    const newOnly: NodeFilterState = { statuses: ['new'], kinds: [], timeRange: 'all' }
    const activeOrNew: NodeFilterState = { statuses: ['active', 'new'], kinds: [], timeRange: 'all' }

    expect(leavesFilterAfterRead(unread, newOnly)).toBe(true)
    expect(leavesFilterAfterRead(unread, activeOrNew)).toBe(true)
    expect(leavesFilterAfterRead(artifact, newOnly)).toBe(true)
    const readUnread = { ...unread, resultReadAt: new Date().toISOString() }
    expect(filterNodes([unread, artifact], newOnly).map((item) => item.id)).toEqual([
      'unread',
      'result',
    ])
    expect(filterNodes([readUnread, artifact], newOnly).map((item) => item.id)).toEqual([
      'result',
    ])

    // Still matching another selected status or kind means the node stays.
    const doneOrNew: NodeFilterState = { statuses: ['done', 'new'], kinds: [], timeRange: 'all' }
    expect(leavesFilterAfterRead(unread, doneOrNew)).toBe(false)
    expect(leavesFilterAfterRead(artifact, { statuses: ['new'], kinds: ['result'], timeRange: 'all' })).toBe(true)
    expect(leavesFilterAfterRead(unread, { statuses: ['new'], kinds: ['result'], timeRange: 'all' })).toBe(false)
    expect(leavesFilterAfterRead(running, activeOrNew)).toBe(false)
    expect(leavesFilterAfterRead(readDone, activeOrNew)).toBe(false)
    expect(leavesFilterAfterRead(unread, EMPTY_NODE_FILTER)).toBe(false)
  })

  it('selects and remembers note authors separately, including legacy notes', () => {
    const items = [nodes[6], node('human', { kind: 'note', author: 'human' }),
      node('bot', { kind: 'note', author: 'agent' }), node('idea', { kind: 'thought', author: 'agent' })]
    const shown = (filter: NodeFilterState) => filterNodes(items, filter).map(item => item.id)
    const human = toggleNodeFilterKind(EMPTY_NODE_FILTER, 'human-note')
    const agent = toggleNodeFilterKind(EMPTY_NODE_FILTER, 'agent-note')
    expect(shown(human)).toEqual(['note', 'human'])
    expect(shown(agent)).toEqual(['bot'])
    expect(countNodeFilters(items).kinds).toMatchObject({ 'human-note': 2, 'agent-note': 1 })
    expect(shown(parseNodeFilter('{"kinds":["note"]}'))).toEqual(['note', 'human', 'bot'])
    const hidden = toggleKindPreset(EMPTY_NODE_FILTER, KIND_PRESETS[0].kinds)
    expect(shown(hidden)).toEqual(['note', 'human', 'idea'])
    for (const kinds of [['task', 'note', 'thought'], ['task', 'human-note', 'agent-note', 'thought']]) {
      expect(parseNodeFilter(JSON.stringify({ kinds }))).toEqual(hidden)
    }
    const custom = toggleNodeFilterKind(hidden, 'agent-note')
    expect(parseNodeFilter(serializeNodeFilter(custom))).toEqual(custom)
    expect(shown(toggleKindPreset(EMPTY_NODE_FILTER, KIND_PRESETS[1].kinds))).toEqual([])
    const projects = { human, agent }
    expect(parseNodeFiltersByProject(serializeNodeFiltersByProject(projects))).toEqual(projects)
  })

  it('counts each status and kind independently', () => {
    const counts = countNodeFilters(nodes)
    expect(counts.statuses).toEqual({
      active: 2,
      new: 2,
      done: 5,
      failed: 1,
      stopped: 1,
    })
    expect(counts.kinds).toEqual({ task: 6, 'human-note': 1, 'agent-note': 0, thought: 1, result: 1 })
  })

  it('toggles rules in a stable order and updates the rule count', () => {
    let filter: NodeFilterState = EMPTY_NODE_FILTER
    filter = toggleNodeFilterStatus(filter, 'new')
    filter = toggleNodeFilterStatus(filter, 'active')
    filter = toggleNodeFilterKind(filter, 'result')
    expect(filter).toEqual({ statuses: ['active', 'new'], kinds: ['result'], timeRange: 'all' })
    expect(activeNodeFilterRuleCount(filter)).toBe(3)

    filter = toggleNodeFilterStatus(filter, 'active')
    expect(filter.statuses).toEqual(['new'])
    filter = toggleNodeFilterKind(filter, 'result')
    expect(filter.kinds).toEqual([])
  })

  it('parses and serializes filters, including the legacy active-new toggle', () => {
    expect(parseNodeFilter('off')).toEqual(EMPTY_NODE_FILTER)
    expect(parseNodeFilter(null)).toEqual(EMPTY_NODE_FILTER)
    expect(parseNodeFilter('active-new')).toEqual({ statuses: ['active', 'new'], kinds: [], timeRange: 'all' })

    const stored = serializeNodeFilter({ statuses: ['active', 'new'], kinds: ['result'], timeRange: 'all' })
    expect(parseNodeFilter(stored)).toEqual({ statuses: ['active', 'new'], kinds: ['result'], timeRange: 'all' })
    expect(serializeNodeFilter(EMPTY_NODE_FILTER)).toBe('off')

    expect(
      parseNodeFilter(
        JSON.stringify({
          statuses: ['stopped', 'bogus', 'active', 'active'],
          kinds: ['thought', 4, 'note'],
          timeRange: 'all',
        }),
      ),
    ).toEqual({ statuses: ['active', 'stopped'], kinds: ['human-note', 'agent-note', 'thought'], timeRange: 'all' })
    expect(parseNodeFilter('not-json')).toEqual(EMPTY_NODE_FILTER)
  })

  it('prefers the new storage key and migrates the legacy value on first load', () => {
    expect(
      readStoredNodeFilter((key) =>
        key === NODE_FILTER_STORAGE_KEY
          ? serializeNodeFilter({ statuses: ['failed'], kinds: [], timeRange: 'all' })
          : 'active-new',
      ),
    ).toEqual({ statuses: ['failed'], kinds: [], timeRange: 'all' })

    expect(
      readStoredNodeFilter((key) =>
        key === LEGACY_FLOW_FILTER_STORAGE_KEY ? 'active-new' : null,
      ),
    ).toEqual({ statuses: ['active', 'new'], kinds: [], timeRange: 'all' })

    expect(readStoredNodeFilter(() => null)).toEqual(EMPTY_NODE_FILTER)
  })

  it('keeps filter settings separate per project and for the forest index', () => {
    let byProject: NodeFilterByProject = {}
    const active: NodeFilterState = { statuses: ['active', 'new'], kinds: [], timeRange: 'all' }
    const failedNotes: NodeFilterState = { statuses: ['failed'], kinds: ['human-note'], timeRange: 'all' }

    byProject = setNodeFilterForProject(byProject, 'session_a', active)
    byProject = setNodeFilterForProject(byProject, 'session_b', failedNotes)

    expect(nodeFilterScope(null)).toBe(ROOT_FILTER_SCOPE)
    expect(nodeFilterScope('session_a')).toBe('session_a')
    expect(nodeFilterForProject(byProject, 'session_a')).toEqual(active)
    expect(nodeFilterForProject(byProject, 'session_b')).toEqual(failedNotes)
    expect(nodeFilterForProject(byProject, 'session_c')).toEqual(EMPTY_NODE_FILTER)
    expect(nodeFilterForProject(byProject, null)).toEqual(EMPTY_NODE_FILTER)

    const cleared = setNodeFilterForProject(byProject, 'session_a', EMPTY_NODE_FILTER)
    expect(nodeFilterForProject(cleared, 'session_a')).toEqual(EMPTY_NODE_FILTER)
    expect(nodeFilterForProject(cleared, 'session_b')).toEqual(failedNotes)
    expect(nodeFilterForProject(byProject, 'session_a')).toEqual(active)

    const stored = serializeNodeFiltersByProject(byProject)
    expect(parseNodeFiltersByProject(stored)).toEqual(byProject)
    expect(parseNodeFiltersByProject('not-json')).toEqual({})
    expect(parseNodeFiltersByProject(JSON.stringify({ session_x: 4 }))).toEqual({})
  })

  it('reads per-project filters and migrates an old global filter to one project', () => {
    const storedMap = serializeNodeFiltersByProject({
      session_a: { statuses: ['failed'], kinds: [], timeRange: 'all' },
      session_b: { statuses: [], kinds: ['thought'], timeRange: 'all' },
    })
    expect(
      readStoredNodeFiltersByProject(
        (key) => (key === NODE_FILTERS_BY_PROJECT_STORAGE_KEY ? storedMap : null),
        'session_b',
      ),
    ).toEqual({
      session_a: { statuses: ['failed'], kinds: [], timeRange: 'all' },
      session_b: { statuses: [], kinds: ['thought'], timeRange: 'all' },
    })

    expect(
      readStoredNodeFiltersByProject(
        (key) =>
          key === NODE_FILTER_STORAGE_KEY
            ? serializeNodeFilter({ statuses: ['active'], kinds: [], timeRange: 'all' })
            : null,
        'session_a',
      ),
    ).toEqual({ session_a: { statuses: ['active'], kinds: [], timeRange: 'all' } })

    expect(
      readStoredNodeFiltersByProject(
        (key) => (key === LEGACY_FLOW_FILTER_STORAGE_KEY ? 'active-new' : null),
        null,
      ),
    ).toEqual({ [ROOT_FILTER_SCOPE]: { statuses: ['active', 'new'], kinds: [], timeRange: 'all' } })

    expect(readStoredNodeFiltersByProject(() => null, 'session_a')).toEqual({})
  })
})
