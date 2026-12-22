import { describe, expect, it } from 'vitest'
import type { TaskNode } from '../shared/types'
import {
  ACTIVE_NEW_QUICK_FILTER,
  EMPTY_NODE_FILTER,
  activeNodeFilterRuleCount,
  filterNodes,
  isActiveNewQuickFilter,
  isNodeFilterActive,
  nodeInFocusSubtree,
  parseNodeFilter,
  parseNodeFiltersByProject,
  serializeNodeFilter,
  serializeNodeFiltersByProject,
  setFilterFocusRoot,
  setNodeFilterForProject,
  subtreeIdsForRoot,
  toggleActiveNewQuickFilter,
  type NodeFilterState,
} from '../src/lib/node-filter'

function node(id: string, parentId: string | null, overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    id,
    sessionId: 'session_1',
    parentId,
    title: `Node ${id}`,
    prompt: 'Prompt',
    status: 'done',
    result: 'Result',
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
    ...overrides,
  }
}

const nodes = [
  node('a', null),
  node('b', 'a', { status: 'running' }),
  node('c', 'b', { kind: 'thought' }),
  node('d', 'a', { kind: 'artifact' }),
  node('e', null, { status: 'error' }),
  node('f', 'e'),
]

describe('subtree focus filter', () => {
  it('collects a node and all of its descendants as the focused scope', () => {
    expect([...subtreeIdsForRoot(nodes, 'a')!].sort()).toEqual(['a', 'b', 'c', 'd'])
    expect([...subtreeIdsForRoot(nodes, 'b')!].sort()).toEqual(['b', 'c'])
    expect([...subtreeIdsForRoot(nodes, 'f')!]).toEqual(['f'])
    expect(subtreeIdsForRoot(nodes, null)).toBeNull()
    expect(subtreeIdsForRoot(nodes, 'missing')).toBeNull()
  })

  it('filters to the focused subtree and combines with other rules', () => {
    const focusA: NodeFilterState = { statuses: [], kinds: [], timeRange: 'all', focusRootId: 'a' }
    expect(filterNodes(nodes, focusA).map((item) => item.id)).toEqual(['a', 'b', 'c', 'd'])

    const activeInA = filterNodes(nodes, { ...focusA, statuses: ['active'] })
    expect(activeInA.map((item) => item.id)).toEqual(['b'])

    const thoughtsInA = filterNodes(nodes, { ...focusA, kinds: ['thought'] })
    expect(thoughtsInA.map((item) => item.id)).toEqual(['c'])

    // No focus root means the entire tree is shown.
    expect(filterNodes(nodes, EMPTY_NODE_FILTER).map((item) => item.id)).toHaveLength(nodes.length)
    // A stale root falls back to the rest of the filter instead of hiding everything.
    expect(
      filterNodes(nodes, { ...focusA, focusRootId: 'missing', kinds: ['thought'] }).map(
        (item) => item.id,
      ),
    ).toEqual(['c'])
  })

  it('checks membership in the focused subtree', () => {
    const focusB: NodeFilterState = { statuses: [], kinds: [], timeRange: 'all', focusRootId: 'b' }
    expect(nodeInFocusSubtree(nodes, focusB, 'b')).toBe(true)
    expect(nodeInFocusSubtree(nodes, focusB, 'c')).toBe(true)
    expect(nodeInFocusSubtree(nodes, focusB, 'a')).toBe(false)
    expect(nodeInFocusSubtree(nodes, EMPTY_NODE_FILTER, 'f')).toBe(true)
    // An unknown root behaves like no focus restriction.
    expect(nodeInFocusSubtree(nodes, { ...focusB, focusRootId: 'missing' }, 'a')).toBe(true)
  })

  it('counts subtree focus as an active filter rule and keeps it on quick toggle', () => {
    const focused = setFilterFocusRoot(EMPTY_NODE_FILTER, 'a')
    expect(focused).toEqual({ ...EMPTY_NODE_FILTER, focusRootId: 'a' })
    expect(EMPTY_NODE_FILTER.focusRootId).toBeUndefined()
    expect(isNodeFilterActive(focused)).toBe(true)
    expect(activeNodeFilterRuleCount(focused)).toBe(1)

    const cleared = setFilterFocusRoot(focused, null)
    expect(cleared).toEqual(EMPTY_NODE_FILTER)
    expect('focusRootId' in cleared).toBe(false)
    expect(isNodeFilterActive(cleared)).toBe(false)

    const quickOn = toggleActiveNewQuickFilter(focused)
    expect(quickOn).toEqual({ ...ACTIVE_NEW_QUICK_FILTER, focusRootId: 'a' })
    expect(isActiveNewQuickFilter(quickOn)).toBe(true)
    expect(toggleActiveNewQuickFilter(quickOn)).toEqual(focused)
  })

  it('serializes, parses and persists the focus root per project', () => {
    const focused: NodeFilterState = {
      statuses: ['active'],
      kinds: ['task'],
      timeRange: 'all',
      focusRootId: 'a',
    }
    expect(parseNodeFilter(serializeNodeFilter(focused))).toEqual(focused)
    expect(serializeNodeFilter(EMPTY_NODE_FILTER)).toBe('off')
    expect(parseNodeFilter('off')).toEqual(EMPTY_NODE_FILTER)

    const focusOnly: NodeFilterState = { ...EMPTY_NODE_FILTER, focusRootId: 'b' }
    const stored = serializeNodeFiltersByProject({ session_a: focusOnly })
    expect(parseNodeFiltersByProject(stored)).toEqual({ session_a: focusOnly })

    let byProject = setNodeFilterForProject({}, 'session_a', focused)
    expect(byProject.session_a).toEqual(focused)
    byProject = setNodeFilterForProject(byProject, 'session_a', setFilterFocusRoot(focused, null))
    expect(byProject.session_a).toEqual({
      statuses: ['active'],
      kinds: ['task'],
      timeRange: 'all',
    })
    byProject = setNodeFilterForProject(byProject, 'session_a', EMPTY_NODE_FILTER)
    expect(byProject.session_a).toBeUndefined()
  })
})
