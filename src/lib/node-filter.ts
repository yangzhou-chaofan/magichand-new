import { isPrintedNote } from '../../shared/node-kind'
import type { TaskNode } from '../../shared/types'
import { hasUnreadResult } from './read-state'

export const NODE_FILTER_STORAGE_KEY = 'magichand:node-filter'
export const NODE_FILTERS_BY_PROJECT_STORAGE_KEY = 'magichand:node-filters-by-project'
export const FILTER_TIME_ZONE_STORAGE_KEY = 'magichand:filter-time-zone'
export const ROOT_FILTER_SCOPE = 'root'
export const LEGACY_FLOW_FILTER_STORAGE_KEY = 'magichand:flow-filter'
export const NODE_FILTER_OFF_VALUE = 'off'
export const NODE_FILTER_LEGACY_ACTIVE_NEW_VALUE = 'active-new'
export const BROWSER_TIME_ZONE = 'auto'

export type NodeFilterStatus = 'active' | 'new' | 'done' | 'failed' | 'stopped'
export type NodeFilterKind = 'task' | 'human-note' | 'agent-note' | 'thought' | 'result'
export type NodeTimeRange = 'all' | 'today' | '1h' | '3h' | '12h' | '24h' | '7d' | '30d'

export interface NodeFilterState {
  statuses: NodeFilterStatus[]
  kinds: NodeFilterKind[]
  hideAgentNotes?: boolean
  timeRange: NodeTimeRange
  /**
   * Optional subtree root: only this node and its descendants remain in scope,
   * so viewing a branch behaves like focusing that node as a new tree root.
   */
  focusRootId?: string | null
}

export interface NodeFilterOptions {
  /** Injectable clock for deterministic filtering and tests. */
  now?: number
  /** Resolved IANA time zone used for calendar-day boundaries such as Today. */
  timeZone?: string
}

/** Saved filters keyed by project (tree session id), plus the root forest. */
export type NodeFilterByProject = Record<string, NodeFilterState>

export interface NodeFilterOption<T extends string> {
  id: T
  label: string
}

export const NODE_FILTER_STATUS_OPTIONS: Array<NodeFilterOption<NodeFilterStatus>> = [
  { id: 'active', label: 'Active' },
  { id: 'new', label: 'New' },
  { id: 'done', label: 'Done' },
  { id: 'failed', label: 'Failed' },
  { id: 'stopped', label: 'Stopped' },
]

export const NODE_FILTER_KIND_OPTIONS: Array<NodeFilterOption<NodeFilterKind>> = [
  { id: 'task', label: 'Tasks' },
  { id: 'human-note', label: 'Human Notes' },
  { id: 'agent-note', label: 'Agent Notes' },
  { id: 'thought', label: 'Thoughts' },
  { id: 'result', label: 'Results' },
]

export const NODE_FILTER_TIME_OPTIONS: Array<NodeFilterOption<NodeTimeRange>> = [
  { id: 'all', label: 'Any time' },
  { id: 'today', label: 'Today' },
  { id: '1h', label: 'Past 1h' },
  { id: '3h', label: 'Past 3h' },
  { id: '12h', label: 'Past 12h' },
  { id: '24h', label: 'Past 24h' },
  { id: '7d', label: 'Past 7d' },
  { id: '30d', label: 'Past 30d' },
]

export const EMPTY_NODE_FILTER: NodeFilterState = {
  statuses: [],
  kinds: [],
  timeRange: 'all',
}

/** Preset behind the one-click Active & new quick toggle. */
export const ACTIVE_NEW_QUICK_FILTER: NodeFilterState = {
  statuses: ['active', 'new'],
  kinds: [],
  timeRange: 'all',
}

export interface NodeFilterCounts {
  statuses: Record<NodeFilterStatus, number>
  kinds: Record<NodeFilterKind, number>
  time: Record<NodeTimeRange, number>
}

export function isNodeTimeFilterActive(filter: NodeFilterState): boolean {
  return filter.timeRange !== 'all'
}

export function isNodeFilterActive(filter: NodeFilterState): boolean {
  return (
    filter.hideAgentNotes === true ||
    filter.statuses.length > 0 ||
    filter.kinds.length > 0 ||
    isNodeTimeFilterActive(filter) ||
    Boolean(filter.focusRootId)
  )
}

/** Number of selected rules, shown in the trigger badge. */
export function activeNodeFilterRuleCount(filter: NodeFilterState): number {
  return (
    (filter.hideAgentNotes ? 1 : 0) +
    filter.statuses.length +
    filter.kinds.length +
    (isNodeTimeFilterActive(filter) ? 1 : 0) +
    (filter.focusRootId ? 1 : 0)
  )
}

/** Return a copy of the filter with its subtree root set or cleared. */
export function setFilterFocusRoot(
  filter: NodeFilterState,
  rootId: string | null | undefined,
): NodeFilterState {
  const next = { ...filter }
  if (rootId) next.focusRootId = rootId
  else delete next.focusRootId
  return next
}

/**
 * Ids of the focused node and all of its descendants. Returns null when no
 * root is set or the root no longer exists in the given node list, so callers
 * can fall back to the full tree instead of rendering an empty view.
 */
export function subtreeIdsForRoot(
  nodes: readonly Pick<TaskNode, 'id' | 'parentId'>[],
  rootId: string | null | undefined,
): Set<string> | null {
  if (!rootId) return null
  if (!nodes.some((node) => node.id === rootId)) return null
  const ids = new Set<string>([rootId])
  let grew = true
  while (grew) {
    grew = false
    for (const node of nodes) {
      if (node.parentId && ids.has(node.parentId) && !ids.has(node.id)) {
        ids.add(node.id)
        grew = true
      }
    }
  }
  return ids
}

/** True when the node stays visible under the filter's current subtree root. */
export function nodeInFocusSubtree(
  nodes: readonly Pick<TaskNode, 'id' | 'parentId'>[],
  filter: NodeFilterState,
  nodeId: string,
): boolean {
  const ids = subtreeIdsForRoot(nodes, filter.focusRootId)
  return ids === null || ids.has(nodeId)
}

/**
 * True when the current filter is exactly the Active & new quick preset, so
 * the quick toggle reflects dropdown changes instead of drifting out of sync.
 */
export function isActiveNewQuickFilter(filter: NodeFilterState): boolean {
  return (
    filter.kinds.length === 0 &&
    filter.timeRange === 'all' &&
    filter.statuses.length === ACTIVE_NEW_QUICK_FILTER.statuses.length &&
    ACTIVE_NEW_QUICK_FILTER.statuses.every((status) => filter.statuses.includes(status))
  )
}

/** Flip between the Active & new preset and the unfiltered view. */
export function toggleActiveNewQuickFilter(filter: NodeFilterState): NodeFilterState {
  const next = isActiveNewQuickFilter(filter) ? EMPTY_NODE_FILTER : ACTIVE_NEW_QUICK_FILTER
  const scoped = filter.focusRootId ? { ...next, focusRootId: filter.focusRootId } : next
  return filter.hideAgentNotes ? { ...scoped, hideAgentNotes: true } : scoped
}

export function toggleHideAgentNotes(filter: NodeFilterState): NodeFilterState {
  const { hideAgentNotes, ...rules } = filter
  return hideAgentNotes ? rules : { ...rules, hideAgentNotes: true }
}

export function nodeFilterKind(node: TaskNode): NodeFilterKind {
  if (node.kind === 'artifact') return 'result'
  if (node.kind === 'note') return isPrintedNote(node) ? 'agent-note' : 'human-note'
  if (node.kind === 'thought') return 'thought'
  return 'task'
}

export function nodeMatchesStatus(node: TaskNode, status: NodeFilterStatus): boolean {
  switch (status) {
    case 'active':
      return node.status === 'running' || node.status === 'queued'
    case 'new':
      return hasUnreadResult(node)
    case 'done':
      return node.status === 'done'
    case 'failed':
      return node.status === 'error'
    case 'stopped':
      return node.status === 'cancelled'
  }
}

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const NODE_TIME_RANGE_MS: Record<Exclude<NodeTimeRange, 'all' | 'today'>, number> = {
  '1h': HOUR_MS,
  '3h': 3 * HOUR_MS,
  '12h': 12 * HOUR_MS,
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
}

const FALLBACK_TIME_ZONES = [
  'UTC',
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Europe/London',
  'Europe/Paris',
  'America/New_York',
  'America/Los_Angeles',
  'Australia/Sydney',
]

interface ZonedDateTimeParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

let browserTimeZoneCache: string | null = null
let supportedTimeZonesCache: string[] | null = null
const zonedFormatterCache = new Map<string, Intl.DateTimeFormat>()

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0)
    return true
  } catch {
    return false
  }
}

/** The browser's IANA time zone, used whenever the time zone is left on auto. */
export function browserTimeZone(): string {
  if (browserTimeZoneCache) return browserTimeZoneCache
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (zone && isValidTimeZone(zone)) {
      browserTimeZoneCache = zone
      return zone
    }
  } catch {
    // Fall through to UTC in constrained environments.
  }
  browserTimeZoneCache = 'UTC'
  return browserTimeZoneCache
}

export function resolveFilterTimeZone(preference: string | null | undefined): string {
  if (!preference || preference === BROWSER_TIME_ZONE) return browserTimeZone()
  return isValidTimeZone(preference) ? preference : browserTimeZone()
}

export function parseFilterTimeZonePreference(
  value: string | null | undefined,
): string {
  if (!value || value === BROWSER_TIME_ZONE) return BROWSER_TIME_ZONE
  return isValidTimeZone(value) ? value : BROWSER_TIME_ZONE
}

export function readStoredFilterTimeZone(
  read: (key: string) => string | null,
): string {
  return parseFilterTimeZonePreference(read(FILTER_TIME_ZONE_STORAGE_KEY))
}

/** IANA zones offered by the picker, with UTC and the browser zone included. */
export function listFilterTimeZones(): string[] {
  if (supportedTimeZonesCache) return supportedTimeZonesCache
  let zones: string[] = []
  try {
    const intl = Intl as typeof Intl & {
      supportedValuesOf?: (key: string) => string[]
    }
    zones = intl.supportedValuesOf?.('timeZone') ?? []
  } catch {
    zones = []
  }
  if (zones.length === 0) zones = [...FALLBACK_TIME_ZONES]
  const unique = new Set<string>(['UTC', ...zones, browserTimeZone()])
  supportedTimeZonesCache = [...unique].sort((left, right) =>
    left.localeCompare(right),
  )
  return supportedTimeZonesCache
}

function zonedDateTimeParts(
  milliseconds: number,
  timeZone: string,
): ZonedDateTimeParts {
  let formatter = zonedFormatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
    zonedFormatterCache.set(timeZone, formatter)
  }
  const parts = formatter.formatToParts(new Date(milliseconds))
  const valueOf = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0)
  const hour = valueOf('hour')
  return {
    year: valueOf('year'),
    month: valueOf('month'),
    day: valueOf('day'),
    hour: hour === 24 ? 0 : hour,
    minute: valueOf('minute'),
    second: valueOf('second'),
  }
}

function zonedDateKey(parts: ZonedDateTimeParts): string {
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(
    2,
    '0',
  )}-${String(parts.day).padStart(2, '0')}`
}

function timeZoneOffsetMs(milliseconds: number, timeZone: string): number {
  const parts = zonedDateTimeParts(milliseconds, timeZone)
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  )
  return asUtc - Math.floor(milliseconds / 1000) * 1000
}

/**
 * UTC millisecond timestamp of local midnight for the given time zone. Handles
 * DST offsets by testing the offsets around the local midnight boundary and
 * picking the earliest instant that actually falls on the target local date.
 */
export function startOfZonedDay(milliseconds: number, timeZone: string): number {
  const zone = resolveFilterTimeZone(timeZone)
  const parts = zonedDateTimeParts(milliseconds, zone)
  const targetKey = zonedDateKey(parts)
  const utcMidnight = Date.UTC(parts.year, parts.month - 1, parts.day)
  const baseGuess =
    utcMidnight - timeZoneOffsetMs(utcMidnight, zone)
  const offsets = new Set<number>()
  for (const deltaHours of [-12, -6, -3, -1, 0, 1, 3, 6, 12]) {
    offsets.add(
      timeZoneOffsetMs(baseGuess + deltaHours * HOUR_MS, zone),
    )
  }
  const candidates = [...offsets]
    .map((offset) => utcMidnight - offset)
    .filter(
      (candidate) =>
        zonedDateKey(zonedDateTimeParts(candidate, zone)) === targetKey,
    )
    .sort((left, right) => left - right)
  return candidates[0] ?? baseGuess
}

/** Timestamp used by time filters: the node's latest update, then creation. */
export function nodeTimeFilterTimestamp(node: TaskNode): number | null {
  for (const raw of [node.updatedAt, node.createdAt]) {
    if (!raw) continue
    const parsed = Date.parse(raw)
    if (!Number.isNaN(parsed)) return parsed
  }
  return null
}

export function nodeTimeRangeStart(
  range: NodeTimeRange,
  options: NodeFilterOptions = {},
): number | null {
  if (range === 'all') return null
  const now = options.now ?? Date.now()
  if (range === 'today') {
    return startOfZonedDay(now, resolveFilterTimeZone(options.timeZone))
  }
  return now - NODE_TIME_RANGE_MS[range]
}

interface NodeTimeWindow {
  start: number
}

function effectiveFilterOptions(options: NodeFilterOptions): Required<NodeFilterOptions> {
  return {
    now: options.now ?? Date.now(),
    timeZone: resolveFilterTimeZone(options.timeZone),
  }
}

function nodeTimeWindow(
  range: NodeTimeRange,
  options: Required<NodeFilterOptions>,
): NodeTimeWindow | null {
  if (range === 'all') return null
  const start = nodeTimeRangeStart(range, options)
  if (start === null) return null
  return { start }
}

function nodeWithinTimeWindow(node: TaskNode, window: NodeTimeWindow | null): boolean {
  if (!window) return true
  const timestamp = nodeTimeFilterTimestamp(node)
  if (timestamp === null) return false
  // Only the lower boundary matters. `now` is refreshed on a 30-second tick
  // (and client/server clocks can drift), so a node updated after the last tick
  // can legitimately be newer than `now`. Treating that as "future" made fresh
  // running and just-finished nodes vanish as soon as they updated.
  return timestamp >= window.start
}

function nodeMatchesStatusAndKind(node: TaskNode, filter: NodeFilterState): boolean {
  if (
    filter.statuses.length > 0 &&
    !filter.statuses.some((status) => nodeMatchesStatus(node, status))
  ) {
    return false
  }
  if (filter.hideAgentNotes && nodeFilterKind(node) === 'agent-note') return false
  if (filter.kinds.length > 0 && !filter.kinds.includes(nodeFilterKind(node))) {
    return false
  }
  return true
}

export function nodeMatchesTimeRange(
  node: TaskNode,
  range: NodeTimeRange,
  options: NodeFilterOptions = {},
): boolean {
  if (range === 'all') return true
  const effective = effectiveFilterOptions(options)
  return nodeWithinTimeWindow(node, nodeTimeWindow(range, effective))
}

/**
 * Status rules are OR-ed together, type rules are OR-ed together, and time
 * range is a single rule. Every active group must match (AND between groups).
 * An empty group / "all" time range means "no restriction".
 */
export function matchesNodeFilter(
  node: TaskNode,
  filter: NodeFilterState,
  options: NodeFilterOptions = {},
): boolean {
  if (!nodeMatchesStatusAndKind(node, filter)) return false
  const effective = effectiveFilterOptions(options)
  return nodeWithinTimeWindow(node, nodeTimeWindow(filter.timeRange, effective))
}

export function filterNodes<T extends TaskNode>(
  nodes: readonly T[],
  filter: NodeFilterState,
  options: NodeFilterOptions = {},
): T[] {
  if (!isNodeFilterActive(filter)) return [...nodes]
  const effective = effectiveFilterOptions(options)
  const window = nodeTimeWindow(filter.timeRange, effective)
  const subtreeIds = subtreeIdsForRoot(nodes, filter.focusRootId)
  return nodes.filter(
    (node) =>
      (!subtreeIds || subtreeIds.has(node.id)) &&
      nodeMatchesStatusAndKind(node, filter) &&
      nodeWithinTimeWindow(node, window),
  )
}

export function leavesFilterAfterRead(
  node: TaskNode,
  filter: NodeFilterState,
  options: NodeFilterOptions = {},
): boolean {
  if (!isNodeFilterActive(filter) || !matchesNodeFilter(node, filter, options)) {
    return false
  }
  if (!hasUnreadResult(node)) return false
  return !matchesNodeFilter(
    { ...node, resultReadAt: new Date().toISOString() },
    filter,
    options,
  )
}

export function countNodeFilters(
  nodes: readonly TaskNode[],
  options: NodeFilterOptions = {},
): NodeFilterCounts {
  const statuses: Record<NodeFilterStatus, number> = {
    active: 0,
    new: 0,
    done: 0,
    failed: 0,
    stopped: 0,
  }
  const kinds: Record<NodeFilterKind, number> = {
    task: 0,
    'human-note': 0,
    'agent-note': 0,
    thought: 0,
    result: 0,
  }
  const effective = effectiveFilterOptions(options)
  const windows = new Map<NodeTimeRange, NodeTimeWindow | null>()
  for (const option of NODE_FILTER_TIME_OPTIONS) {
    windows.set(option.id, nodeTimeWindow(option.id, effective))
  }
  const timeCounts = Object.fromEntries(
    NODE_FILTER_TIME_OPTIONS.map((option) => [option.id, 0]),
  ) as Record<NodeTimeRange, number>
  for (const node of nodes) {
    for (const option of NODE_FILTER_STATUS_OPTIONS) {
      if (nodeMatchesStatus(node, option.id)) statuses[option.id] += 1
    }
    kinds[nodeFilterKind(node)] += 1
    for (const option of NODE_FILTER_TIME_OPTIONS) {
      if (
        option.id === 'all' ||
        nodeWithinTimeWindow(node, windows.get(option.id) ?? null)
      ) {
        timeCounts[option.id] += 1
      }
    }
  }
  return { statuses, kinds, time: timeCounts }
}

function orderedSelection<T extends string>(
  selected: ReadonlySet<string>,
  options: Array<NodeFilterOption<T>>,
): T[] {
  return options.map((option) => option.id).filter((id) => selected.has(id))
}

function toggleSelection<T extends string>(
  current: readonly T[],
  id: T,
  options: Array<NodeFilterOption<T>>,
): T[] {
  const next = new Set<string>(current)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return orderedSelection(next, options)
}

export function toggleNodeFilterStatus(
  filter: NodeFilterState,
  status: NodeFilterStatus,
): NodeFilterState {
  return {
    ...filter,
    statuses: toggleSelection(filter.statuses, status, NODE_FILTER_STATUS_OPTIONS),
  }
}

const HIDE_RESULTS: NodeFilterKind[] = ['task', 'human-note', 'thought']

export const KIND_PRESETS: { label: string; kinds: NodeFilterKind[] }[] = [
  { label: 'Hide results', kinds: HIDE_RESULTS },
  { label: 'Todos only', kinds: ['task'] },
]

export function matchesKindPreset(filter: NodeFilterState, kinds: NodeFilterKind[]): boolean {
  return filter.kinds.length === kinds.length && kinds.every(kind => filter.kinds.includes(kind))
}

export function toggleKindPreset(filter: NodeFilterState, kinds: NodeFilterKind[]): NodeFilterState {
  return { ...filter, kinds: matchesKindPreset(filter, kinds) ? [] : [...kinds] }
}

export function toggleNodeFilterKind(
  filter: NodeFilterState,
  kind: NodeFilterKind,
): NodeFilterState {
  return {
    ...(kind === 'agent-note' && filter.hideAgentNotes ? toggleHideAgentNotes(filter) : filter),
    kinds: toggleSelection(filter.kinds, kind, NODE_FILTER_KIND_OPTIONS),
  }
}

/** Time ranges are mutually exclusive; clicking the active one returns to all. */
export function toggleNodeTimeRange(
  filter: NodeFilterState,
  range: NodeTimeRange,
): NodeFilterState {
  const next = range === filter.timeRange && range !== 'all' ? 'all' : range
  return { ...filter, timeRange: next }
}

function parseSelection<T extends string>(
  value: unknown,
  options: Array<NodeFilterOption<T>>,
): T[] {
  if (!Array.isArray(value)) return []
  const selected = new Set(
    value.filter((entry): entry is string => typeof entry === 'string'),
  )
  return orderedSelection(selected, options)
}

/**
 * Reads both the current JSON filter value and the legacy `active-new` / `off`
 * toggle value, so an existing saved Flow filter carries over on first load.
 */
export function parseNodeFilter(value: string | null): NodeFilterState {
  if (!value) return EMPTY_NODE_FILTER
  if (value === NODE_FILTER_OFF_VALUE) return EMPTY_NODE_FILTER
  if (value === NODE_FILTER_LEGACY_ACTIVE_NEW_VALUE) {
    return { statuses: ['active', 'new'], kinds: [], timeRange: 'all' }
  }
  try {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== 'object') return EMPTY_NODE_FILTER
    const record = parsed as Record<string, unknown>
    const timeRange = NODE_FILTER_TIME_OPTIONS.some(
      (option) => option.id === record.timeRange,
    )
      ? (record.timeRange as NodeTimeRange)
      : 'all'
    // The former Notes selection included both authors, including in Hide results.
    const kinds = Array.isArray(record.kinds)
      ? record.kinds.flatMap(kind => kind === 'note' ? ['human-note', 'agent-note'] : [kind])
      : []
    const selected = parseSelection(kinds, NODE_FILTER_KIND_OPTIONS)
    // Old presets were saved as a plain set of kinds. Only migrate that exact set.
    const oldHideResults = !record.kindVersion && selected.length === HIDE_RESULTS.length + 1 &&
      selected.includes('agent-note') && HIDE_RESULTS.every(kind => selected.includes(kind))
    const focusRootId =
      typeof record.focusRootId === 'string' && record.focusRootId.trim()
        ? record.focusRootId
        : undefined
    return {
      statuses: parseSelection(record.statuses, NODE_FILTER_STATUS_OPTIONS),
      ...(record.hideAgentNotes === true ? { hideAgentNotes: true } : {}),
      kinds: oldHideResults ? [...HIDE_RESULTS] : selected,
      timeRange,
      ...(focusRootId ? { focusRootId } : {}),
    }
  } catch {
    return EMPTY_NODE_FILTER
  }
}

export function serializeNodeFilter(filter: NodeFilterState): string {
  if (!isNodeFilterActive(filter)) return NODE_FILTER_OFF_VALUE
  return JSON.stringify({
    kindVersion: 2,
    hideAgentNotes: filter.hideAgentNotes,
    statuses: filter.statuses,
    kinds: filter.kinds,
    timeRange: filter.timeRange,
    ...(filter.focusRootId ? { focusRootId: filter.focusRootId } : {}),
  })
}

/** Prefer the new key, falling back to the legacy Flow filter value. */
export function readStoredNodeFilter(
  read: (key: string) => string | null,
): NodeFilterState {
  const current = read(NODE_FILTER_STORAGE_KEY)
  if (current !== null) return parseNodeFilter(current)
  return parseNodeFilter(read(LEGACY_FLOW_FILTER_STORAGE_KEY))
}

/** A project is a tree session; the forest index has its own root scope. */
export function nodeFilterScope(sessionId: string | null | undefined): string {
  return sessionId ? sessionId : ROOT_FILTER_SCOPE
}

export function nodeFilterForProject(
  filters: NodeFilterByProject,
  sessionId: string | null | undefined,
): NodeFilterState {
  return filters[nodeFilterScope(sessionId)] ?? EMPTY_NODE_FILTER
}

/** Return a new map with only the given project's filter changed. */
export function setNodeFilterForProject(
  filters: NodeFilterByProject,
  sessionId: string | null | undefined,
  filter: NodeFilterState,
): NodeFilterByProject {
  const scope = nodeFilterScope(sessionId)
  const next = { ...filters }
  if (isNodeFilterActive(filter)) {
    next[scope] = {
      statuses: [...filter.statuses],
      ...(filter.hideAgentNotes ? { hideAgentNotes: true } : {}),
      kinds: [...filter.kinds],
      timeRange: filter.timeRange,
      ...(filter.focusRootId ? { focusRootId: filter.focusRootId } : {}),
    }
  } else {
    delete next[scope]
  }
  return next
}

export function serializeNodeFiltersByProject(filters: NodeFilterByProject): string {
  const stored: Record<string, string> = {}
  for (const [scope, filter] of Object.entries(filters)) {
    if (!scope || !isNodeFilterActive(filter)) continue
    stored[scope] = serializeNodeFilter(filter)
  }
  return JSON.stringify(stored)
}

export function parseNodeFiltersByProject(value: string | null): NodeFilterByProject {
  if (!value) return {}
  try {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const result: NodeFilterByProject = {}
    for (const [scope, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (!scope || typeof raw !== 'string') continue
      const filter = parseNodeFilter(raw)
      if (isNodeFilterActive(filter)) result[scope] = filter
    }
    return result
  } catch {
    return {}
  }
}

/**
 * Reads the per-project filter map. On first load, an older single global
 * filter is moved onto the project that was last open instead of leaking onto
 * every project.
 */
export function readStoredNodeFiltersByProject(
  read: (key: string) => string | null,
  legacySessionId: string | null | undefined = null,
): NodeFilterByProject {
  const current = read(NODE_FILTERS_BY_PROJECT_STORAGE_KEY)
  if (current !== null) return parseNodeFiltersByProject(current)
  const legacy = readStoredNodeFilter(read)
  if (!isNodeFilterActive(legacy)) return {}
  return { [nodeFilterScope(legacySessionId)]: legacy }
}
