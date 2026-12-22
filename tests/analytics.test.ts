import { describe, expect, it } from 'vitest'
import type { ForestState, SessionRecord, TaskNode } from '../shared/types'
import { buildAnalytics, buildPromptsCsv, isPromptNode } from '../src/lib/analytics'

const now = Date.parse('2026-01-10T12:00:00Z')

function session(id: string, title: string, archived = false): SessionRecord {
  return {
    id,
    dshSessionId: `dsh-${id}`,
    title,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...(archived ? { archivedAt: '2026-01-02T00:00:00.000Z' } : {}),
  }
}

function node(
  id: string,
  overrides: Partial<TaskNode> & { createdAt: string },
): TaskNode {
  return {
    id,
    sessionId: 'sess_a',
    parentId: null,
    title: id,
    prompt: id,
    status: 'done',
    result: '',
    error: null,
    updatedAt: overrides.createdAt,
    startedAt: null,
    completedAt: overrides.createdAt,
    dshMessageId: null,
    finishReason: null,
    durationMs: null,
    todos: [],
    activity: [],
    kind: 'task',
    author: 'human',
    ...overrides,
  }
}

const state: Pick<ForestState, 'sessions' | 'nodes'> = {
  sessions: [session('sess_a', 'Magichand'), session('sess_b', 'Old tree', true)],
  nodes: [
    node('today_task', { createdAt: '2026-01-10T09:15:00Z' }),
    node('today_note', { createdAt: '2026-01-10T09:45:00Z', kind: 'note' }),
    node('yesterday_task', { createdAt: '2026-01-09T14:00:00Z', sessionId: 'sess_b' }),
    node('week_old_task', { createdAt: '2026-01-03T22:00:00Z' }),
    node('older_task', { createdAt: '2025-11-20T10:00:00Z' }),
    node('idea', { createdAt: '2026-01-10T10:00:00Z', kind: 'thought' }),
    node('agent_node', { createdAt: '2026-01-10T10:05:00Z', author: 'agent' }),
    node('agent_result', {
      createdAt: '2026-01-10T10:10:00Z',
      kind: 'artifact',
      author: 'agent',
    }),
  ],
}

describe('usage analytics', () => {
  it('counts human tasks and notes as prompts only', () => {
    expect(isPromptNode(node('t', { createdAt: '2026-01-10T10:00:00Z' }))).toBe(true)
    expect(isPromptNode(node('n', { createdAt: '2026-01-10T10:00:00Z', kind: 'note' }))).toBe(true)
    expect(isPromptNode(node('th', { createdAt: '2026-01-10T10:00:00Z', kind: 'thought' }))).toBe(false)
    expect(isPromptNode(node('ag', { createdAt: '2026-01-10T10:00:00Z', author: 'agent' }))).toBe(false)
    expect(
      isPromptNode(node('ar', { createdAt: '2026-01-10T10:00:00Z', kind: 'artifact' })),
    ).toBe(false)
  })

  it('builds hourly, daily, tree and type stats for a 7-day range', () => {
    const data = buildAnalytics(state, { range: '7d', timeZone: 'UTC', now })
    expect(data.total).toBe(3)
    expect(data.today).toBe(2)
    expect(data.activeDays).toBe(2)
    expect(data.peakHour).toEqual({ hour: 9, count: 2 })
    expect(data.hourly[9]).toBe(2)
    expect(data.hourly[14]).toBe(1)
    expect(data.hourly.reduce((sum, count) => sum + count, 0)).toBe(3)
    expect(data.daily).toHaveLength(7)
    expect(data.daily.at(-1)).toMatchObject({ date: '2026-01-10', count: 2 })
    expect(data.daily.at(-2)).toMatchObject({ date: '2026-01-09', count: 1 })
    expect(data.kinds).toEqual({ task: 2, note: 1 })
    expect(data.trees[0]).toMatchObject({ sessionId: 'sess_a', title: 'Magichand', count: 2 })
    expect(data.trees[1]).toMatchObject({
      sessionId: 'sess_b',
      title: 'Old tree',
      count: 1,
      archived: true,
    })
  })

  it('applies today, 30-day and all ranges correctly', () => {
    const today = buildAnalytics(state, { range: 'today', timeZone: 'UTC', now })
    expect(today.total).toBe(2)
    expect(today.hourly[9]).toBe(2)
    expect(today.daily).toHaveLength(1)
    expect(today.daily[0]).toMatchObject({ date: '2026-01-10', count: 2 })

    const month = buildAnalytics(state, { range: '30d', timeZone: 'UTC', now })
    expect(month.total).toBe(4)
    expect(month.hourly[22]).toBe(1)

    const yesterday = buildAnalytics(state, { range: 'yesterday', timeZone: 'UTC', now })
    expect(yesterday.total).toBe(1)
    expect(yesterday.today).toBe(2)
    expect(yesterday.hourly[14]).toBe(1)
    expect(yesterday.daily).toEqual([
      { date: '2026-01-09', label: '1/9', count: 1 },
    ])

    const all = buildAnalytics(state, { range: 'all', timeZone: 'UTC', now })
    expect(all.total).toBe(5)
    expect(all.hourly[10]).toBe(1)
  })

  it('buckets timestamps in the selected time zone', () => {
    const shanghai = buildAnalytics(
      {
        sessions: [session('sess_a', 'Magichand')],
        nodes: [node('late', { createdAt: '2026-01-09T17:00:00Z' })],
      },
      { range: 'today', timeZone: 'Asia/Shanghai', now },
    )
    expect(shanghai.total).toBe(1)
    expect(shanghai.hourly[1]).toBe(1)
  })
})

describe('analytics extensions', () => {
  it('computes comparison totals, average, busiest day and recent rows', () => {
    const week = buildAnalytics(state, { range: '7d', timeZone: 'UTC', now, recentLimit: 2 })
    expect(week.total).toBe(3)
    expect(week.previousTotal).toBe(1)
    expect(week.previousLabel).toBe('previous 7 days')
    expect(week.rangeDays).toBe(7)
    expect(week.averagePerDay).toBeCloseTo(3 / 7, 6)
    expect(week.busiestDay).toEqual({ date: '2026-01-10', label: '1/10', count: 2 })
    expect(week.recent).toHaveLength(2)
    expect(week.recent.map((row) => row.id)).toEqual(['today_note', 'today_task'])
    expect(week.recent[0]).toMatchObject({
      treeTitle: 'Magichand',
      kind: 'note',
      date: '2026-01-10',
      time: '09:45',
    })

    const today = buildAnalytics(state, { range: 'today', timeZone: 'UTC', now })
    expect(today.previousTotal).toBe(1)
    expect(today.previousLabel).toBe('yesterday')
    const month = buildAnalytics(state, { range: '30d', timeZone: 'UTC', now })
    expect(month.previousTotal).toBe(1)
    const all = buildAnalytics(state, { range: 'all', timeZone: 'UTC', now })
    expect(all.previousTotal).toBeNull()
  })

  it('keeps all rows in the selected range for recent list and CSV export', () => {
    const data = buildAnalytics(state, { range: '30d', timeZone: 'UTC', now })
    expect(data.rows.map((row) => row.id)).toEqual([
      'today_note',
      'today_task',
      'yesterday_task',
      'week_old_task',
    ])
    const withSpecial = {
      rows: [
        {
          id: 'x',
          title: 'Title, with "quotes"',
          sessionId: 'sess_a',
          treeTitle: 'Tree',
          kind: 'task' as const,
          status: 'done' as const,
          createdAt: '2026-01-10T09:15:00Z',
          date: '2026-01-10',
          hour: 9,
          minute: 15,
          time: '09:15',
        },
      ],
    }
    const csv = buildPromptsCsv(withSpecial)
    expect(csv).toContain('createdAt,date,time,tree,kind,status,title')
    expect(csv).toContain('2026-01-10T09:15:00Z,2026-01-10,09:15,Tree,task,done,"Title, with ""quotes"""')
  })
})
