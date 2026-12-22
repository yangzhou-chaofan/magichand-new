import { describe, expect, it } from 'vitest'
import type { TaskNode } from '../shared/types'
import { selectGanttNodes } from '../src/lib/gantt'
import { ACTIVE_NEW_QUICK_FILTER, EMPTY_NODE_FILTER, type NodeFilterState } from '../src/lib/node-filter'

let sequence = 0

function node(overrides: Partial<TaskNode> = {}): TaskNode {
  sequence += 1
  const at = new Date(Date.UTC(2026, 11, 20, 10, 0, sequence)).toISOString()
  return {
    id: `gantt_filter_${sequence}`,
    sessionId: 'session_1',
    parentId: null,
    title: `Task ${sequence}`,
    prompt: `Do task ${sequence}`,
    status: 'done',
    result: '',
    error: null,
    createdAt: at,
    updatedAt: at,
    startedAt: at,
    completedAt: at,
    dshMessageId: null,
    finishReason: 'completed',
    durationMs: 1_000,
    todos: [],
    activity: [],
    ...overrides,
  }
}

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)

describe('gantt node selection', () => {
  const treeNode = node({ sessionId: 'session_1', status: 'done' })
  const runningNode = node({
    sessionId: 'session_1',
    status: 'running',
    completedAt: null,
    resultReadAt: null,
  })
  const otherTreeNode = node({ sessionId: 'session_2', status: 'done' })

  it('scopes to the open tree or the whole forest', () => {
    expect(
      selectGanttNodes([treeNode, runningNode, otherTreeNode], {
        selectedSessionId: 'session_1',
        scope: 'tree',
      }).map((item) => item.id),
    ).toEqual([treeNode.id, runningNode.id])
    expect(
      selectGanttNodes([treeNode, runningNode, otherTreeNode], {
        selectedSessionId: 'session_1',
        scope: 'all',
      }).map((item) => item.id),
    ).toEqual([treeNode.id, runningNode.id, otherTreeNode.id])
  })

  it('uses the same map filter by default', () => {
    const activeFilter: NodeFilterState = {
      statuses: ['active'],
      kinds: [],
      timeRange: 'all',
    }
    expect(
      selectGanttNodes([treeNode, runningNode, otherTreeNode], {
        selectedSessionId: 'session_1',
        scope: 'tree',
        filter: activeFilter,
      }).map((item) => item.id),
    ).toEqual([runningNode.id])
    // All trees still share the same rules instead of ignoring the map filter.
    expect(
      selectGanttNodes([treeNode, runningNode, otherTreeNode], {
        selectedSessionId: 'session_1',
        scope: 'all',
        filter: activeFilter,
      }).map((item) => item.id),
    ).toEqual([runningNode.id])
  })

  it('applies the quick Active & new toggle and kind filters', () => {
    const freshDone = node({
      sessionId: 'session_1',
      status: 'done',
      result: 'Finished',
      resultReadAt: null,
    })
    const readDone = node({ sessionId: 'session_1', status: 'done', resultReadAt: new Date().toISOString() })
    const note = node({ sessionId: 'session_1', kind: 'note', status: 'done' })
    expect(
      selectGanttNodes([freshDone, readDone, note, runningNode], {
        selectedSessionId: 'session_1',
        scope: 'tree',
        filter: ACTIVE_NEW_QUICK_FILTER,
      }).map((item) => item.id),
    ).toEqual([freshDone.id, runningNode.id])
    expect(
      selectGanttNodes([freshDone, readDone, note], {
        selectedSessionId: 'session_1',
        scope: 'tree',
        filter: { statuses: [], kinds: ['human-note'], timeRange: 'all' },
      }).map((item) => item.id),
    ).toEqual([note.id])
  })

  it('applies time ranges with the provided clock and time zone', () => {
    const recent = node({
      sessionId: 'session_1',
      updatedAt: new Date(NOW - 30 * 60_000).toISOString(),
    })
    const old = node({
      sessionId: 'session_1',
      updatedAt: new Date(NOW - 3 * 60 * 60_000).toISOString(),
    })
    const timeFilter: NodeFilterState = {
      statuses: [],
      kinds: [],
      timeRange: '1h',
    }
    expect(
      selectGanttNodes([recent, old], {
        selectedSessionId: 'session_1',
        scope: 'tree',
        filter: timeFilter,
        filterOptions: { now: NOW, timeZone: 'UTC' },
      }).map((item) => item.id),
    ).toEqual([recent.id])
  })

  it('can temporarily bypass the map filter and treats an empty filter as unfiltered', () => {
    const activeFilter: NodeFilterState = {
      statuses: ['active'],
      kinds: [],
      timeRange: 'all',
    }
    expect(
      selectGanttNodes([treeNode, runningNode], {
        selectedSessionId: 'session_1',
        scope: 'tree',
        filter: activeFilter,
        applyFilter: false,
      }).map((item) => item.id),
    ).toEqual([treeNode.id, runningNode.id])
    expect(
      selectGanttNodes([treeNode, runningNode], {
        selectedSessionId: 'session_1',
        scope: 'tree',
        filter: EMPTY_NODE_FILTER,
      }).map((item) => item.id),
    ).toEqual([treeNode.id, runningNode.id])
  })
})
