import { describe, expect, it } from 'vitest'
import type { TaskNode } from '../shared/types'
import {
  buildGanttChart,
  formatGanttRange,
  ganttSpan,
  isGanttNode,
} from '../src/lib/gantt'

let sequence = 0

function localIso(
  hour: number,
  minute: number,
  second = 0,
  day = 20,
  month = 11,
  year = 2026,
): string {
  return new Date(year, month, day, hour, minute, second).toISOString()
}

function node(overrides: Partial<TaskNode> = {}): TaskNode {
  sequence += 1
  return {
    id: `gantt_${sequence}`,
    sessionId: 'session_1',
    parentId: null,
    title: `Task ${sequence}`,
    prompt: `Do task ${sequence}`,
    status: 'done',
    result: '',
    error: null,
    createdAt: localIso(10, 0),
    updatedAt: localIso(10, 2),
    startedAt: localIso(10, 1),
    completedAt: localIso(10, 2),
    dshMessageId: null,
    finishReason: 'completed',
    durationMs: 60_000,
    todos: [],
    activity: [],
    ...overrides,
  }
}

describe('gantt node selection and spans', () => {
  it('excludes thoughts and result tables but keeps tasks and notes', () => {
    expect(isGanttNode(node())).toBe(true)
    expect(isGanttNode(node({ kind: 'note' }))).toBe(true)
    expect(isGanttNode(node({ kind: 'thought' }))).toBe(false)
    expect(isGanttNode(node({ kind: 'artifact' }))).toBe(false)
  })

  it('keeps waiting time before the run separate from the working bar', () => {
    const span = ganttSpan(
      node({
        status: 'done',
        startedAt: localIso(10, 1),
        completedAt: localIso(10, 2, 30),
        durationMs: 90_000,
      }),
    )
    expect(span).not.toBeNull()
    expect(span?.startMs).toBe(Date.parse(localIso(10, 1)))
    expect(span?.endMs).toBe(Date.parse(localIso(10, 2, 30)))
    expect(span?.durationMs).toBe(90_000)
    expect(span?.waitStartMs).toBe(Date.parse(localIso(10, 0)))
    expect(span?.waitEndMs).toBe(Date.parse(localIso(10, 1)))
    expect(span?.openEnded).toBe(false)
  })

  it('extends running and queued tasks to now', () => {
    const now = Date.parse(localIso(10, 8))
    const running = ganttSpan(
      node({
        status: 'running',
        startedAt: localIso(10, 1),
        completedAt: null,
        durationMs: null,
      }),
      now,
    )
    expect(running?.openEnded).toBe(true)
    expect(running?.endMs).toBe(now)
    expect(running?.durationMs).toBe(7 * 60_000)

    const queued = ganttSpan(
      node({
        status: 'queued',
        startedAt: null,
        completedAt: null,
        durationMs: null,
      }),
      now,
    )
    expect(queued?.openEnded).toBe(true)
    expect(queued?.startMs).toBe(Date.parse(localIso(10, 0)))
    expect(queued?.endMs).toBe(now)
    expect(queued?.durationMs).toBe(8 * 60_000)
    expect(queued?.waitStartMs).toBeNull()
  })

  it('falls back to updatedAt and stored duration when completion is missing', () => {
    const span = ganttSpan(
      node({
        status: 'error',
        startedAt: null,
        completedAt: null,
        updatedAt: localIso(10, 3),
        durationMs: 120_000,
      }),
    )
    expect(span?.startMs).toBe(Date.parse(localIso(10, 0)))
    expect(span?.endMs).toBe(Date.parse(localIso(10, 3)))
    expect(span?.durationMs).toBe(120_000)
    expect(span?.waitStartMs).toBeNull()
  })

  it('skips nodes without any valid timestamp', () => {
    expect(
      ganttSpan(
        node({
          createdAt: 'not-a-date',
          updatedAt: 'not-a-date',
          startedAt: null,
          completedAt: null,
        }),
      ),
    ).toBeNull()
  })
})

describe('selected Gantt window', () => {
  const startMs = Date.parse(localIso(10, 0))
  const endMs = startMs + 600000
  const range = { startMs, endMs }
  const task = (a: number, b: number) => node({
    createdAt: localIso(10, a), startedAt: localIso(10, a), completedAt: localIso(10, b),
  })

  it('clips both sides and preserves the original run times', () => {
    const chart = buildGanttChart([task(-5, 5), task(8, 15)], endMs + 1, range)
    expect(chart.rows[0]).toMatchObject({ startMs: startMs - 300000, leftPct: 0, widthPct: 50 })
    expect(chart.rows[1]).toMatchObject({ leftPct: 80, widthPct: 20 })
    expect(chart.ticks.at(-1)?.atMs).toBe(endMs)
    expect(chart.nowPct).toBeNull()
  })

  it('includes instants at the start but excludes touching intervals and the end', () => {
    const chart = buildGanttChart([task(-1, 0), task(0, 0), task(10, 11)], endMs, range)
    expect(chart.rows).toHaveLength(1)
    expect(chart.rows[0].startMs).toBe(startMs)
    expect(buildGanttChart([], endMs, range)).toMatchObject({ ...range, rows: [] })
  })

  it('keeps waiting and live work that began before the selection', () => {
    const wait = { ...task(12, 14), createdAt: localIso(9, 55) }
    const live = node({ status: 'running', startedAt: localIso(9, 57), completedAt: null })
    const chart = buildGanttChart([wait, live], startMs + 300000, range)
    expect(chart.rows[0]).toMatchObject({ waitWidthPct: 100, widthPct: 0 })
    expect(chart.rows[1].widthPct).toBe(50)
    expect(chart.nowPct).toBe(50)
  })
})

describe('gantt chart geometry', () => {
  it('returns a usable empty chart when there are no tasks', () => {
    const now = Date.parse(localIso(12, 0))
    const chart = buildGanttChart([], now)
    expect(chart.rows).toEqual([])
    expect(chart.ticks).toHaveLength(3)
    expect(chart.intervals).toBe(2)
    expect(chart.endMs).toBeGreaterThan(chart.startMs)
    expect(chart.hasLive).toBe(false)
  })

  it('maps task spans and waiting segments into timeline percentages', () => {
    const now = Date.parse(localIso(12, 0))
    const running = node({
      id: 'running',
      status: 'running',
      createdAt: localIso(10, 0),
      startedAt: localIso(10, 30),
      completedAt: null,
      durationMs: null,
    })
    const done = node({
      id: 'done',
      createdAt: localIso(10, 0),
      startedAt: localIso(10, 38),
      completedAt: localIso(10, 40),
      durationMs: 120_000,
    })
    const chart = buildGanttChart([running, done], now)
    expect(chart.rows).toHaveLength(2)
    expect(chart.hasLive).toBe(true)
    expect(chart.nowPct).not.toBeNull()
    expect(chart.ticks[0].leftPct).toBe(0)
    expect(chart.ticks.at(-1)?.leftPct).toBe(100)
    expect(chart.intervals).toBe(chart.ticks.length - 1)
    expect(chart.endMs).toBeGreaterThanOrEqual(now)

    const runningRow = chart.rows.find((row) => row.node.id === 'running')
    expect(runningRow).toBeDefined()
    expect(runningRow!.leftPct).toBeGreaterThan(0)
    expect(runningRow!.leftPct + runningRow!.widthPct).toBeCloseTo(100, 5)
    expect(runningRow!.waitLeftPct).toBe(0)
    expect(runningRow!.waitWidthPct).toBeGreaterThan(0)

    const doneRow = chart.rows.find((row) => row.node.id === 'done')
    expect(doneRow).toBeDefined()
    expect(doneRow!.widthPct).toBeGreaterThan(0)
    expect(doneRow!.leftPct + doneRow!.widthPct).toBeLessThanOrEqual(100)
  })

  it('leaves the now marker off historical-only charts', () => {
    const now = Date.parse(localIso(18, 0))
    const chart = buildGanttChart([node()], now)
    expect(chart.hasLive).toBe(false)
    expect(chart.nowPct).toBeNull()
    expect(chart.endMs).toBeLessThan(now)
  })

  it('expands a single-instant task to at least two timeline intervals', () => {
    const instant = localIso(10, 0)
    const chart = buildGanttChart(
      [
        node({
          createdAt: instant,
          updatedAt: instant,
          startedAt: null,
          completedAt: null,
          durationMs: 0,
        }),
      ],
      Date.parse(localIso(12, 0)),
    )
    expect(chart.intervals).toBeGreaterThanOrEqual(2)
    expect(chart.endMs).toBeGreaterThan(chart.startMs)
    expect(chart.rows[0].widthPct).toBe(0)
  })
})

describe('gantt formatting', () => {
  it('formats same-day and multi-day ranges', () => {
    const start = Date.parse(localIso(10, 22))
    const end = Date.parse(localIso(11, 47))
    expect(formatGanttRange(start, end)).toBe('Dec 20 · 10:22–11:47')
    const multi = formatGanttRange(
      Date.parse(localIso(10, 0, 0, 18)),
      Date.parse(localIso(12, 0, 0, 20)),
    )
    expect(multi).toBe('Dec 18 – Dec 20')
  })
})
