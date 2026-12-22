import type { TaskNode } from '../../shared/types'
import {
  filterNodes,
  type NodeFilterOptions,
  type NodeFilterState,
} from './node-filter'
import { completedDurationMs, completionMs } from './timing'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** A Gantt chart never collapses below a minute, even for a single instant. */
export const GANTT_MIN_SPAN_MS = MINUTE

const GANTT_STEPS = [
  5 * SECOND,
  10 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  7 * DAY,
  14 * DAY,
  30 * DAY,
]

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

function toMs(value: string | null | undefined): number | null {
  if (!value) return null
  const valueMs = Date.parse(value)
  return Number.isNaN(valueMs) ? null : valueMs
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function clock(ms: number): string {
  const date = new Date(ms)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function formatGanttClock(ms: number): string {
  return clock(ms)
}

/** Human-readable summary of the visible Gantt range. */
export function formatGanttRange(startMs: number, endMs: number): string {
  const start = new Date(startMs)
  const end = new Date(endMs)
  const startDay = `${MONTH_NAMES[start.getMonth()]} ${start.getDate()}`
  const endDay = `${MONTH_NAMES[end.getMonth()]} ${end.getDate()}`
  if (start.toDateString() === end.toDateString()) {
    return `${startDay} · ${clock(startMs)}–${clock(endMs)}`
  }
  if (start.getFullYear() === end.getFullYear()) {
    return `${startDay} – ${endDay}`
  }
  return `${startDay}, ${start.getFullYear()} – ${endDay}, ${end.getFullYear()}`
}

/**
 * Notes, thoughts, and result tables are map artifacts rather than timed work,
 * so they stay out of the schedule.
 */
export function isGanttNode(node: TaskNode): boolean {
  const kind = node.kind ?? 'task'
  return kind !== 'thought' && kind !== 'artifact'
}

/** Which trees the schedule covers: the open tree, or every tree in the forest. */
export type GanttScope = 'tree' | 'all'

export interface GanttNodeSelection {
  selectedSessionId: string | null
  scope: GanttScope
  /** The map's node filter, applied by default so both views match. */
  filter?: NodeFilterState
  filterOptions?: NodeFilterOptions
  /** Set false to temporarily show every task despite an active map filter. */
  applyFilter?: boolean
}

/**
 * Pick the nodes shown in the schedule. Unless filtering is explicitly turned
 * off, the Gantt uses the exact same status / kind / time filter as the map so
 * opening it never reveals tasks the map is currently hiding.
 */
export function selectGanttNodes(
  nodes: readonly TaskNode[],
  selection: GanttNodeSelection,
): TaskNode[] {
  const scoped =
    selection.scope === 'tree' && selection.selectedSessionId
      ? nodes.filter((node) => node.sessionId === selection.selectedSessionId)
      : [...nodes]
  if (!selection.filter || selection.applyFilter === false) return scoped
  return filterNodes(scoped, selection.filter, selection.filterOptions)
}

export interface GanttSpan {
  node: TaskNode
  requestedMs: number
  startMs: number
  endMs: number
  waitStartMs: number | null
  waitEndMs: number | null
  durationMs: number
  openEnded: boolean
}

/**
 * The run interval for one node. Waiting before an actual run start is kept as
 * a separate segment; running and queued nodes stay open until `now`.
 */
export function ganttSpan(node: TaskNode, now = Date.now()): GanttSpan | null {
  if (!isGanttNode(node)) return null
  const started = toMs(node.startedAt)
  const created = toMs(node.createdAt)
  const requestedMs = created ?? started
  const startMs = started ?? requestedMs
  if (startMs === null) return null

  const openEnded = node.status === 'running' || node.status === 'queued'
  let endMs: number
  if (openEnded) {
    endMs = Math.max(now, startMs)
  } else {
    const fallback =
      node.durationMs !== null && Number.isFinite(node.durationMs)
        ? startMs + Math.max(0, node.durationMs)
        : startMs
    endMs = Math.max(startMs, completionMs(node) ?? fallback)
  }

  const hasWait =
    started !== null &&
    requestedMs !== null &&
    started > requestedMs &&
    (node.status === 'running' || node.status === 'done' || node.status === 'error' || node.status === 'cancelled')
  const durationMs = openEnded
    ? Math.max(0, endMs - startMs)
    : (completedDurationMs(node) ?? Math.max(0, endMs - startMs))

  return {
    node,
    requestedMs: requestedMs ?? startMs,
    startMs,
    endMs,
    waitStartMs: hasWait ? requestedMs : null,
    waitEndMs: hasWait ? started : null,
    durationMs,
    openEnded,
  }
}

export interface GanttRow extends GanttSpan {
  leftPct: number
  widthPct: number
  waitLeftPct: number | null
  waitWidthPct: number | null
}

export interface GanttTick {
  atMs: number
  /** 0-100 position along the timeline. */
  leftPct: number
  label: string
}

export interface GanttChart {
  rows: GanttRow[]
  startMs: number
  endMs: number
  stepMs: number
  /** Number of equal intervals between the first and last tick. */
  intervals: number
  ticks: GanttTick[]
  nowPct: number | null
  hasLive: boolean
}

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value))
}

function pctOf(ms: number, startMs: number, endMs: number): number {
  const span = endMs - startMs
  if (span <= 0) return 0
  return clampPct(((ms - startMs) / span) * 100)
}

function chooseStep(spanMs: number): number {
  const fit = GANTT_STEPS.find((step) => spanMs / step <= 8)
  return fit ?? GANTT_STEPS[GANTT_STEPS.length - 1]
}

function alignDown(ms: number, step: number): number {
  if (step >= DAY) {
    const date = new Date(ms)
    date.setHours(0, 0, 0, 0)
    if (step === DAY) return date.getTime()
  }
  return Math.floor(ms / step) * step
}

function alignUp(ms: number, step: number): number {
  if (step >= DAY) {
    const date = new Date(ms)
    date.setHours(0, 0, 0, 0)
    if (step === DAY) {
      if (date.getTime() < ms) date.setDate(date.getDate() + 1)
      return date.getTime()
    }
  }
  return Math.ceil(ms / step) * step
}

function tickLabel(ms: number, stepMs: number, spanMs: number): string {
  const date = new Date(ms)
  if (stepMs >= DAY) return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`
  if (stepMs < MINUTE) return `${clock(ms)}:${pad2(date.getSeconds())}`
  if (spanMs > DAY) {
    return `${date.getMonth() + 1}/${date.getDate()} ${clock(ms)}`
  }
  return clock(ms)
}

/**
 * Build the rows, time range, and evenly spaced ticks for the Gantt chart.
 * Pass a stable `now` while calling so tests and renders are deterministic.
 */
export interface GanttWindow { startMs: number; endMs: number }

export function buildGanttChart(nodes: TaskNode[], now = Date.now(), range?: GanttWindow): GanttChart {
  const spans = nodes
    .map((node) => ganttSpan(node, now))
    .filter((span): span is GanttSpan => span !== null)
    .filter(span => {
      if (!range) return true
      const from = span.waitStartMs ?? span.startMs
      return from < range.endMs && (span.endMs > range.startMs || from >= range.startMs)
    })

  if (!range && spans.length === 0) {
    const stepMs = 30 * SECOND
    return {
      rows: [],
      startMs: now,
      endMs: now + GANTT_MIN_SPAN_MS,
      stepMs,
      intervals: 2,
      ticks: [0, 1, 2].map((index) => ({
        atMs: now + index * stepMs,
        leftPct: index * 50,
        label: tickLabel(now + index * stepMs, stepMs, GANTT_MIN_SPAN_MS),
      })),
      nowPct: 0,
      hasLive: false,
    }
  }

  const minMs = Math.min(
    ...spans.map((span) =>
      span.waitStartMs !== null ? Math.min(span.waitStartMs, span.startMs) : span.startMs,
    ),
  )
  const maxMs = Math.max(...spans.map((span) => span.endMs))
  const rawSpan = range ? range.endMs - range.startMs : Math.max(0, maxMs - minMs)
  const autoStep = chooseStep(Math.max(rawSpan, GANTT_MIN_SPAN_MS))
  const startMs = range?.startMs ?? alignDown(minMs, autoStep)
  const endMs = range?.endMs ?? Math.max(alignUp(maxMs, autoStep), startMs + autoStep * 2)
  const spanMs = endMs - startMs
  const intervals = range ? 4 : Math.max(1, Math.round(spanMs / autoStep))
  const stepMs = range ? spanMs / intervals : autoStep

  const ticks: GanttTick[] = []
  for (let index = 0; index <= intervals; index += 1) {
    const atMs = startMs + index * stepMs
    ticks.push({
      atMs,
      leftPct: index === 0 ? 0 : (index / intervals) * 100,
      label: range && spanMs > 365 * DAY ? new Date(atMs).toLocaleDateString() : tickLabel(atMs, stepMs, spanMs),
    })
  }

  const rows: GanttRow[] = spans.map((span) => {
    const leftPct = pctOf(span.startMs, startMs, endMs)
    const rightPct = pctOf(span.endMs, startMs, endMs)
    const waitLeftPct =
      span.waitStartMs !== null ? pctOf(span.waitStartMs, startMs, endMs) : null
    const waitRightPct =
      span.waitEndMs !== null ? pctOf(span.waitEndMs, startMs, endMs) : null
    return {
      ...span,
      leftPct,
      widthPct: Math.max(0, rightPct - leftPct),
      waitLeftPct,
      waitWidthPct:
        waitLeftPct !== null && waitRightPct !== null
          ? Math.max(0, waitRightPct - waitLeftPct)
          : null,
    }
  })

  const nowPct =
    now >= startMs && now <= endMs ? pctOf(now, startMs, endMs) : null

  return {
    rows,
    startMs,
    endMs,
    stepMs,
    intervals,
    ticks,
    nowPct,
    hasLive: spans.some((span) => span.openEnded),
  }
}
