import type { ForestState, TaskNode } from '../../shared/types'

export type AnalyticsRange = 'today' | 'yesterday' | '7d' | '30d' | 'all'

export interface AnalyticsDayBucket {
  date: string
  label: string
  count: number
}

export interface AnalyticsTreeRow {
  sessionId: string
  title: string
  count: number
  archived: boolean
}

export interface AnalyticsPromptRow {
  id: string
  title: string
  sessionId: string
  treeTitle: string
  kind: 'task' | 'note'
  status: TaskNode['status']
  createdAt: string
  date: string
  hour: number
  minute: number
  time: string
}

export interface AnalyticsData {
  range: AnalyticsRange
  total: number
  today: number
  /** Same-length period immediately before the selected range; null for all-time. */
  previousTotal: number | null
  previousLabel: string
  rangeDays: number
  averagePerDay: number
  activeDays: number
  peakHour: { hour: number; count: number } | null
  busiestDay: AnalyticsDayBucket | null
  hourly: number[]
  daily: AnalyticsDayBucket[]
  trees: AnalyticsTreeRow[]
  kinds: { task: number; note: number }
  /** Prompt rows in the selected range, newest first (for recent list + CSV export). */
  rows: AnalyticsPromptRow[]
  recent: AnalyticsPromptRow[]
}

export interface AnalyticsOptions {
  range?: AnalyticsRange
  timeZone?: string
  now?: number
  recentLimit?: number
}

interface LocalDateParts {
  date: string
  hour: number
  minute: number
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatterCache.set(timeZone, formatter)
  }
  return formatter
}

function localParts(iso: string, timeZone: string): LocalDateParts | null {
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return null
  const parts = formatterFor(timeZone).formatToParts(new Date(timestamp))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  const year = get('year')
  const month = get('month')
  const day = get('day')
  const hour = Number(get('hour'))
  const minute = Number(get('minute'))
  if (!year || !month || !day) return null
  return {
    date: `${year}-${month}-${day}`,
    hour: Number.isFinite(hour) ? Math.min(23, Math.max(0, hour)) : 0,
    minute: Number.isFinite(minute) ? Math.min(59, Math.max(0, minute)) : 0,
  }
}

function dateKeyToUtc(date: string): number {
  const [year, month, day] = date.split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

function shiftDateKey(date: string, offsetDays: number): string {
  return new Date(dateKeyToUtc(date) + offsetDays * 86_400_000).toISOString().slice(0, 10)
}

function dateLabel(date: string): string {
  const [, month, day] = date.split('-')
  return `${Number(month)}/${Number(day)}`
}

function recentDateKeys(today: string, days: number): string[] {
  const keys: string[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) keys.push(shiftDateKey(today, -offset))
  return keys
}

/**
 * Human-authored prompt nodes: tasks and notes. Free thoughts and agent
 * artifacts are map structure/results, not prompts.
 */
export function isPromptNode(node: TaskNode): boolean {
  const kind = node.kind ?? 'task'
  if (kind !== 'task' && kind !== 'note') return false
  return node.author !== 'agent'
}

function rangeDayCount(range: AnalyticsRange): number | null {
  if (range === 'today' || range === 'yesterday') return 1
  if (range === '7d') return 7
  if (range === '30d') return 30
  return null
}

function countDates(dateCounts: Map<string, number>, keys: Iterable<string>): number {
  let total = 0
  for (const key of keys) total += dateCounts.get(key) ?? 0
  return total
}

function previousPeriodInfo(
  range: AnalyticsRange,
  todayKey: string,
  dateCounts: Map<string, number>,
): { total: number | null; label: string } {
  if (range === 'all') return { total: null, label: '' }
  if (range === 'today') {
    return { total: dateCounts.get(shiftDateKey(todayKey, -1)) ?? 0, label: 'yesterday' }
  }
  if (range === 'yesterday') {
    return { total: dateCounts.get(shiftDateKey(todayKey, -2)) ?? 0, label: 'previous day' }
  }
  const days = range === '7d' ? 7 : 30
  const keys = new Set(
    Array.from({ length: days }, (_, index) => shiftDateKey(todayKey, -days - index)),
  )
  return {
    total: countDates(dateCounts, keys),
    label: `previous ${days} days`,
  }
}

function csvCell(value: string): string {
  const text = value.replace(/\r?\n/g, ' ')
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Export the selected range's human prompt rows as CSV. */
export function buildPromptsCsv(data: Pick<AnalyticsData, 'rows'>): string {
  const header = ['createdAt', 'date', 'time', 'tree', 'kind', 'status', 'title']
  const lines = [header.join(',')]
  for (const row of data.rows) {
    lines.push(
      [
        row.createdAt,
        row.date,
        row.time,
        row.treeTitle,
        row.kind,
        row.status,
        row.title,
      ]
        .map(csvCell)
        .join(','),
    )
  }
  return `${lines.join('\n')}\n`
}

export function buildAnalytics(
  state: Pick<ForestState, 'sessions' | 'nodes'>,
  options: AnalyticsOptions = {},
): AnalyticsData {
  const range = options.range ?? '7d'
  const timeZone = options.timeZone || 'UTC'
  const now = options.now ?? Date.now()
  const todayParts = localParts(new Date(now).toISOString(), timeZone)
  const todayKey = todayParts?.date ?? new Date(now).toISOString().slice(0, 10)

  const promptNodes = state.nodes.filter(isPromptNode)
  const sessionById = new Map(state.sessions.map((session) => [session.id, session]))
  const partsByNode = new Map<string, LocalDateParts>()
  const allDateCounts = new Map<string, number>()
  for (const node of promptNodes) {
    const parts = localParts(node.createdAt, timeZone)
    if (!parts) continue
    partsByNode.set(node.id, parts)
    allDateCounts.set(parts.date, (allDateCounts.get(parts.date) ?? 0) + 1)
  }

  const dayCount = rangeDayCount(range)
  let rangeKeys: Set<string> | null = null
  if (range === 'today') rangeKeys = new Set([todayKey])
  else if (range === 'yesterday') rangeKeys = new Set([shiftDateKey(todayKey, -1)])
  else if (dayCount !== null) rangeKeys = new Set(recentDateKeys(todayKey, dayCount))
  const filtered = promptNodes.filter((node) => {
    const parts = partsByNode.get(node.id)
    if (!parts) return false
    return rangeKeys === null || rangeKeys.has(parts.date)
  })

  const hourly = Array.from({ length: 24 }, () => 0)
  const dateCounts = new Map<string, number>()
  const kindCounts = { task: 0, note: 0 }
  const treeCounts = new Map<string, number>()
  let today = 0

  for (const node of promptNodes) {
    const parts = partsByNode.get(node.id)
    if (!parts) continue
    if (parts.date === todayKey) today += 1
  }

  for (const node of filtered) {
    const parts = partsByNode.get(node.id)
    if (!parts) continue
    hourly[parts.hour] += 1
    dateCounts.set(parts.date, (dateCounts.get(parts.date) ?? 0) + 1)
    const kind = node.kind ?? 'task'
    if (kind === 'note') kindCounts.note += 1
    else kindCounts.task += 1
    treeCounts.set(node.sessionId, (treeCounts.get(node.sessionId) ?? 0) + 1)
  }

  let peakHour: { hour: number; count: number } | null = null
  for (let hour = 0; hour < 24; hour += 1) {
    if (hourly[hour] > 0 && (!peakHour || hourly[hour] > peakHour.count)) {
      peakHour = { hour, count: hourly[hour] }
    }
  }

  const activeDays = new Set(
    filtered
      .map((node) => partsByNode.get(node.id)?.date)
      .filter((date): date is string => Boolean(date)),
  ).size

  let dailyKeys: string[]
  if (range === 'all') {
    const dates = [...dateCounts.keys()].sort()
    if (dates.length === 0) dailyKeys = [todayKey]
    else {
      const earliest = dates[0]
      const span = Math.min(60, Math.floor((dateKeyToUtc(todayKey) - dateKeyToUtc(earliest)) / 86_400_000) + 1)
      dailyKeys = recentDateKeys(todayKey, Math.max(1, span))
    }
  } else if (range === 'today') {
    dailyKeys = [todayKey]
  } else if (range === 'yesterday') {
    dailyKeys = [shiftDateKey(todayKey, -1)]
  } else {
    dailyKeys = recentDateKeys(todayKey, rangeDayCount(range) ?? 7)
  }

  const daily: AnalyticsDayBucket[] = dailyKeys.map((date) => ({
    date,
    label: dateLabel(date),
    count: dateCounts.get(date) ?? 0,
  }))

  const rows: AnalyticsPromptRow[] = filtered
    .map((node) => {
      const parts = partsByNode.get(node.id)!
      const kind = node.kind === 'note' ? 'note' : 'task'
      return {
        id: node.id,
        title: node.title || node.prompt,
        sessionId: node.sessionId,
        treeTitle: sessionById.get(node.sessionId)?.title ?? node.sessionId,
        kind,
        status: node.status,
        createdAt: node.createdAt,
        date: parts.date,
        hour: parts.hour,
        minute: parts.minute,
        time: `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`,
      } as AnalyticsPromptRow
    })
    .sort((left, right) => {
      const diff = Date.parse(right.createdAt) - Date.parse(left.createdAt)
      return diff !== 0 ? diff : left.id.localeCompare(right.id)
    })
  const recentLimit = Math.max(1, options.recentLimit ?? 8)
  const recent = rows.slice(0, recentLimit)

  let busiestDay: AnalyticsDayBucket | null = null
  for (const [date, count] of dateCounts) {
    if (count <= 0) continue
    if (!busiestDay || count > busiestDay.count) {
      busiestDay = { date, label: dateLabel(date), count }
    }
  }

  const previous = previousPeriodInfo(range, todayKey, allDateCounts)
  const allDates = [...dateCounts.keys()].sort()
  const allSpanDays =
    allDates.length === 0
      ? 1
      : Math.max(
          1,
          Math.floor((dateKeyToUtc(todayKey) - dateKeyToUtc(allDates[0])) / 86_400_000) + 1,
        )
  const rangeDays = range === 'today' || range === 'yesterday' ? 1 : dayCount ?? allSpanDays
  const averagePerDay = rangeDays > 0 ? filtered.length / rangeDays : 0

  const trees: AnalyticsTreeRow[] = [...treeCounts.entries()]
    .map(([sessionId, count]) => {
      const session = sessionById.get(sessionId)
      return {
        sessionId,
        title: session?.title ?? sessionId,
        count,
        archived: Boolean(session?.archivedAt),
      }
    })
    .sort((left, right) => right.count - left.count || left.title.localeCompare(right.title))

  return {
    range,
    total: filtered.length,
    today,
    previousTotal: previous.total,
    previousLabel: previous.label,
    rangeDays,
    averagePerDay,
    activeDays,
    peakHour,
    busiestDay,
    hourly,
    daily,
    trees,
    kinds: kindCounts,
    rows,
    recent,
  }
}
