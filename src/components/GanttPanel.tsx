import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import type { ForestState, TaskNode, TaskStatus } from '../../shared/types'
import { useLiveClock } from '../hooks/useLiveClock'
import { useModalDismiss } from '../hooks/useModalDismiss'
import {
  buildGanttChart,
  formatGanttClock,
  formatGanttRange,
  isGanttNode,
  selectGanttNodes,
  type GanttRow,
  type GanttScope,
} from '../lib/gantt'
import {
  isNodeFilterActive,
  isNodeTimeFilterActive,
  type NodeFilterState,
} from '../lib/node-filter'
import { cardTitle, countTasks, statusDotClass, statusLabel } from '../lib/format'
import { formatWorkingTime } from '../lib/timing'
import { CloseIcon, CollapseIcon, ExpandIcon, FilterIcon } from './Icons'
import '../gantt.css'

interface GanttPanelProps {
  state: ForestState
  selectedSessionId: string | null
  /** The same filter state shown on the map; applied by default. */
  filter: NodeFilterState
  filterTimeZone: string
  onClose: () => void
  /** Move the camera to a task and close the schedule, like Activity focus. */
  onFocusNode: (node: TaskNode) => void
}

const LEGEND_STATUSES: TaskStatus[] = ['running', 'queued', 'done', 'error', 'cancelled']

function rowTiming(row: GanttRow): string {
  const duration = formatWorkingTime(row.durationMs)
  const start = formatGanttClock(row.startMs)
  if (row.openEnded) {
    return `${statusLabel(row.node.status)} · ${duration} · since ${start}`
  }
  const end = formatGanttClock(row.endMs)
  return `${statusLabel(row.node.status)} · ${duration} · ${start}–${end}`
}

function rowTooltip(row: GanttRow, sessionTitle: string): string {
  const lines = [
    cardTitle(row.node),
    `${sessionTitle} · ${statusLabel(row.node.status)}`,
    `${formatGanttClock(row.startMs)} – ${
      row.openEnded ? 'now' : formatGanttClock(row.endMs)
    } · ${formatWorkingTime(row.durationMs)}`,
  ]
  if (row.waitStartMs !== null && row.waitEndMs !== null) {
    lines.push(
      `Waited ${formatWorkingTime(row.waitEndMs - row.waitStartMs)} before starting`,
    )
  }
  return lines.join('\n')
}

function localMinute(ms: number) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

const periods = ['All time', '1h', '24h', '7d', 'Custom'] as const

export function GanttPanel({
  state,
  selectedSessionId,
  filter,
  filterTimeZone,
  onClose,
  onFocusNode,
}: GanttPanelProps) {
  const { closing, requestClose } = useModalDismiss(onClose)
  const cardRef = useRef<HTMLElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const followBottomRef = useRef(true)
  const initialScrollRef = useRef(false)
  const previousFocus = useRef<HTMLElement | null>(null)
  /** Captured panel rect before a fullscreen toggle, animated back via FLIP. */
  const flipFrom = useRef<{ rect: DOMRect; radius: string } | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  const selectedSession = selectedSessionId
    ? state.sessions.find((session) => session.id === selectedSessionId)
    : undefined
  const [scope, setScope] = useState<GanttScope>(selectedSessionId ? 'tree' : 'all')
  const effectiveScope: GanttScope =
    selectedSession && scope === 'tree' ? 'tree' : 'all'
  // The map filter is on by default; the toolbar toggle lets the schedule show
  // every task without having to clear the map filter itself.
  const [filterEnabled, setFilterEnabled] = useState(true)
  const mapFilterActive = isNodeFilterActive(filter)
  const filtering = mapFilterActive && filterEnabled

  const anyActive = useMemo(
    () =>
      state.nodes.some(
        (node) =>
          (effectiveScope === 'all' || node.sessionId === selectedSession?.id) &&
          (node.status === 'running' || node.status === 'queued'),
      ),
    [effectiveScope, selectedSession?.id, state.nodes],
  )
  const [period, setPeriod] = useState<typeof periods[number]>('All time')
  const [from, setFrom] = useState(() => localMinute(Date.now() - 86400000))
  const [to, setTo] = useState(() => localMinute(Date.now() + 60000))
  const rolling = period !== 'Custom' && period !== 'All time'
  const clockRunning =
    rolling || anyActive || (filtering && isNodeTimeFilterActive(filter))
  const now = useLiveClock(clockRunning, anyActive ? 1_000 : 30_000)
  const scopedNodes = useMemo(
    () =>
      selectGanttNodes(state.nodes, {
        selectedSessionId,
        scope: effectiveScope,
        filter,
        filterOptions: { now, timeZone: filterTimeZone },
        applyFilter: filterEnabled,
      }),
    [
      effectiveScope,
      filter,
      filterEnabled,
      filterTimeZone,
      now,
      selectedSessionId,
      state.nodes,
    ],
  )
  const scopedTotal = useMemo(
    () =>
      selectGanttNodes(state.nodes, {
        selectedSessionId,
        scope: effectiveScope,
      }).filter(isGanttNode).length,
    [effectiveScope, selectedSessionId, state.nodes],
  )
  const range = useMemo(() => {
    if (period === 'All time') return undefined
    if (period === 'Custom') {
      const startMs = Date.parse(from)
      const endMs = Date.parse(to)
      return startMs < endMs ? { startMs, endMs } : undefined
    }
    const hours = { '1h': 1, '24h': 24, '7d': 168 }[period]
    return { startMs: now - hours * 3600000, endMs: now }
  }, [period, from, to, now])
  const invalidRange = period === 'Custom' && !range
  const chart = useMemo(() => buildGanttChart(invalidRange ? [] : scopedNodes, now, range),
    [scopedNodes, now, range, invalidRange])

  const groups = useMemo(() => {
    if (chart.rows.length === 0) return []
    const rowsBySession = new Map<string, GanttRow[]>()
    for (const row of chart.rows) {
      const list = rowsBySession.get(row.node.sessionId)
      if (list) list.push(row)
      else rowsBySession.set(row.node.sessionId, [row])
    }
    const orderedIds = [
      ...state.sessions.map((session) => session.id).filter((id) => rowsBySession.has(id)),
      ...[...rowsBySession.keys()].filter(
        (id) => !state.sessions.some((session) => session.id === id),
      ),
    ]
    return orderedIds.map((sessionId) => {
      const rows = (rowsBySession.get(sessionId) ?? []).slice().sort(
        (left, right) =>
          left.requestedMs - right.requestedMs ||
          left.startMs - right.startMs ||
          left.node.createdAt.localeCompare(right.node.createdAt),
      )
      const session = state.sessions.find((item) => item.id === sessionId)
      return {
        id: sessionId,
        title: session?.title ?? 'Untitled tree',
        rows,
      }
    })
  }, [chart.rows, state.sessions])

  const counts = useMemo(
    () => countTasks(chart.rows.map((row) => row.node)),
    [chart.rows],
  )
  const scopeTitle =
    effectiveScope === 'tree' && selectedSession ? selectedSession.title : 'All trees'

  // Escape closes; Tab cycles through the panel's controls and rows.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (fullscreen) setFullscreen(false)
        else requestClose()
        return
      }
      if (event.key !== 'Tab') return
      const card = cardRef.current
      if (!card) return
      const focusables = Array.from(
        card.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0)
      if (focusables.length === 0) {
        event.preventDefault()
        card.focus()
        return
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const current = document.activeElement
      if (event.shiftKey && (current === first || current === card || !card.contains(current))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (current === last || !card.contains(current))) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [fullscreen, requestClose])

  // Move focus into the schedule, remember the trigger, and restore it later.
  useEffect(() => {
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const { body } = document
    const previousOverflow = body.style.overflow
    body.style.overflow = 'hidden'
    cardRef.current?.focus({ preventScroll: true })
    return () => {
      body.style.overflow = previousOverflow
      const target = previousFocus.current
      if (target && document.contains(target)) target.focus({ preventScroll: true })
    }
  }, [])

  // Keep the panel clear of the composer, matching Activity and Done panels.
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    if (fullscreen) {
      card.style.removeProperty('--gantt-max-height')
      return
    }
    const composer = document.querySelector<HTMLElement>('.composer-wrap')
    const updateBounds = () => {
      const cardTop = card.getBoundingClientRect().top
      const composerTop = composer?.getBoundingClientRect().top ?? window.innerHeight
      const bottomLimit = Math.min(composerTop, window.innerHeight) - 12
      card.style.setProperty(
        '--gantt-max-height',
        `${Math.max(220, Math.floor(bottomLimit - cardTop))}px`,
      )
    }
    updateBounds()
    window.addEventListener('resize', updateBounds)
    window.visualViewport?.addEventListener('resize', updateBounds)
    const observer =
      composer && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(updateBounds)
        : null
    if (composer) observer?.observe(composer)
    return () => {
      window.removeEventListener('resize', updateBounds)
      window.visualViewport?.removeEventListener('resize', updateBounds)
      observer?.disconnect()
    }
  }, [fullscreen])

  // The schedule opens at the latest row (bottom) so active or recently
  // finished work is visible first. While the user stays at the bottom, new
  // rows and fullscreen resizes keep following it; scrolling up releases it.
  useLayoutEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    if (chart.rows.length === 0) {
      initialScrollRef.current = false
      return
    }
    if (!initialScrollRef.current) {
      initialScrollRef.current = true
      followBottomRef.current = true
      scroll.scrollTop = scroll.scrollHeight
      return
    }
    if (followBottomRef.current) scroll.scrollTop = scroll.scrollHeight
  }, [chart.rows.length, fullscreen])

  const handleScroll = useCallback(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    const distance = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight
    followBottomRef.current = distance <= 24
  }, [])

  const focusNode = useCallback(
    (node: TaskNode) => {
      onFocusNode(node)
    },
    [onFocusNode],
  )

  const toggleFullscreen = useCallback(() => {
    const element = cardRef.current
    if (element) {
      const style = window.getComputedStyle(element)
      flipFrom.current = {
        rect: element.getBoundingClientRect(),
        radius: style.borderRadius,
      }
    }
    setFullscreen((value) => !value)
  }, [])

  // Animate the panel between its compact and fullscreen rectangles so
  // enlarging and restoring read as one continuous zoom instead of a jump.
  useLayoutEffect(() => {
    const element = cardRef.current
    const from = flipFrom.current
    flipFrom.current = null
    if (!element || !from) return
    if (
      typeof element.animate !== 'function' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return
    }
    const to = element.getBoundingClientRect()
    if (!to.width || !to.height || !from.rect.width || !from.rect.height) return
    const scaleX = from.rect.width / to.width
    const scaleY = from.rect.height / to.height
    const dx = from.rect.left - to.left
    const dy = from.rect.top - to.top
    if (
      Math.abs(dx) < 0.5 &&
      Math.abs(dy) < 0.5 &&
      Math.abs(scaleX - 1) < 0.001 &&
      Math.abs(scaleY - 1) < 0.001
    ) {
      return
    }
    const toRadius = window.getComputedStyle(element).borderRadius
    element.animate(
      [
        {
          transformOrigin: '0 0',
          transform: `translate(${dx}px, ${dy}px) scale(${scaleX}, ${scaleY})`,
          borderRadius: from.radius,
        },
        {
          transformOrigin: '0 0',
          transform: 'translate(0, 0) scale(1, 1)',
          borderRadius: toRadius,
        },
      ],
      { duration: 440, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    )
  }, [fullscreen])

  const nowFlagClass =
    chart.nowPct === null
      ? ''
      : chart.nowPct > 88
        ? ' is-right'
        : chart.nowPct < 12
          ? ' is-left'
          : ''

  return (
    <div
      className={`gantt-layer${fullscreen ? ' is-fullscreen' : ''}${
        closing ? ' is-closing' : ''
      }`}
    >
      <button
        type="button"
        className="gantt-catcher"
        aria-label="Close Gantt schedule"
        onClick={requestClose}
      />
      <aside
        ref={cardRef}
        className={`gantt-panel${fullscreen ? ' is-fullscreen' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="gantt-dialog-title"
        tabIndex={-1}
      >
        <header className="gantt-panel__head">
          <div className="gantt-panel__heading">
            <div className="eyebrow">GANTT · SCHEDULE</div>
            <h2 className="gantt-panel__title" id="gantt-dialog-title">
              {scopeTitle}
            </h2>
            <div className="gantt-panel__meta">
              {chart.rows.length} {chart.rows.length === 1 ? 'task' : 'tasks'}
              {(filtering || range) && scopedTotal > chart.rows.length
                ? ` of ${scopedTotal} (filtered)`
                : ''}
              {effectiveScope === 'all' && groups.length > 0
                ? ` · ${groups.length} ${groups.length === 1 ? 'tree' : 'trees'}`
                : ''}
              {chart.rows.length > 0
                ? ` · ${formatGanttRange(chart.startMs, chart.endMs)}`
                : ''}
            </div>
          </div>
          <div className="gantt-panel__actions">
            <button
              type="button"
              className="icon-button"
              onClick={toggleFullscreen}
              aria-label={fullscreen ? 'Exit fullscreen Gantt' : 'Fullscreen Gantt'}
              aria-pressed={fullscreen}
              title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {fullscreen ? <CollapseIcon size={16} /> : <ExpandIcon size={16} />}
            </button>
            <button
              type="button"
              className="icon-button"
              onClick={requestClose}
              aria-label="Close Gantt schedule"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </header>

        <div className="gantt-toolbar">
          <div className="gantt-toolbar__controls">
            {selectedSession && (
              <div className="gantt-scope" role="group" aria-label="Gantt scope">
                <button
                  type="button"
                  className="gantt-scope__btn"
                  aria-pressed={effectiveScope === 'tree'}
                  onClick={() => setScope('tree')}
                >
                  This tree
                </button>
                <button
                  type="button"
                  className="gantt-scope__btn"
                  aria-pressed={effectiveScope === 'all'}
                  onClick={() => setScope('all')}
                >
                  All trees
                </button>
              </div>
            )}
            <div className="gantt-scope gantt-period" role="group" aria-label="Time range">
              {periods.map(value => (
                <button type="button" key={value} className="gantt-scope__btn"
                  aria-pressed={period === value} onClick={() => setPeriod(value)}>
                  {value}
                </button>
              ))}
            </div>
            {mapFilterActive && (
              <button
                type="button"
                className="gantt-filter-toggle"
                aria-pressed={filterEnabled}
                onClick={() => setFilterEnabled((enabled) => !enabled)}
                title="Use the same filter as the map"
                aria-label={`Map filter, ${
                  filterEnabled ? 'on' : 'off'
                }, showing ${chart.rows.length} of ${scopedTotal} tasks`}
              >
                <FilterIcon size={12} />
                <span>Map filter</span>
                <span className="gantt-filter-toggle__count">
                  {chart.rows.length}/{scopedTotal}
                </span>
              </button>
            )}
          </div>
          {chart.rows.length > 0 && (
            <div className="gantt-legend" aria-label="Task status totals">
              {LEGEND_STATUSES.filter(
                (status) => status === 'running' || status === 'queued' || counts[status] > 0,
              ).map((status) => (
                <span
                  key={status}
                  className={`gantt-legend__item${
                    status === 'error' ? ' is-error' : ''
                  }`}
                >
                  <span
                    className={`status-dot ${statusDotClass(status)}`}
                    aria-hidden="true"
                  />
                  {counts[status]} {statusLabel(status).toLowerCase()}
                </span>
              ))}
            </div>
          )}
          {period === 'Custom' && (
            <div className="gantt-dates">
              <label>From <input type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} /></label>
              <label>To <input type="datetime-local" value={to} onChange={e => setTo(e.target.value)} /></label>
              <span>Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
            </div>
          )}
        </div>

        <div className="gantt-body">
          {chart.rows.length === 0 ? (
            <div className="gantt-empty" role="status">
              {invalidRange ? (
                <strong>Choose a start and a later end time.</strong>
              ) : range ? (
                <>
                  <strong>No matching tasks in this time range</strong>
                  {filtering && <span>Map filter is also applied.</span>}
                  <button type="button" className="gantt-empty__btn" onClick={() => setPeriod('All time')}>Reset time range</button>
                </>
              ) : filtering && scopedTotal > 0 ? (
                <>
                  <strong>No tasks match the map filter</strong>
                  <span>
                    Show every task in this schedule, or change the filter on the
                    map.
                  </span>
                  <button
                    type="button"
                    className="gantt-empty__btn"
                    onClick={() => setFilterEnabled(false)}
                  >
                    Show all tasks
                  </button>
                </>
              ) : (
                <>
                  <strong>No timed tasks yet</strong>
                  <span>
                    Tasks and notes appear here with their run time once they are
                    created or started.
                  </span>
                </>
              )}
            </div>
          ) : (
            <div
              ref={scrollRef}
              className="gantt-scroll"
              role="region"
              aria-label="Gantt timeline"
              tabIndex={0}
              onScroll={handleScroll}
            >
              <div
                className="gantt-grid"
                style={{ '--gantt-intervals': chart.intervals } as CSSProperties}
              >
                <div className="gantt-head gantt-head--axis">
                  {chart.ticks.map((tick, index) => (
                    <span
                      key={tick.atMs}
                      className={`gantt-tick${
                        index === 0
                          ? ' is-first'
                          : index === chart.ticks.length - 1
                            ? ' is-last'
                            : ''
                      }`}
                      style={{ left: `${tick.leftPct}%` }}
                    >
                      {tick.label}
                    </span>
                  ))}
                  {chart.nowPct !== null && (
                    <span
                      className={`gantt-now-flag${nowFlagClass}`}
                      style={{ left: `${chart.nowPct}%` }}
                    >
                      Now
                    </span>
                  )}
                </div>

                {groups.map((group) => (
                  <Fragment key={group.id}>
                    <div className="gantt-group">
                      <span className="gantt-group__inner">
                        <span className="gantt-group__dot" aria-hidden="true" />
                        <span className="gantt-group__title" title={group.title}>
                          {group.title}
                        </span>
                        <span className="gantt-group__count">{group.rows.length}</span>
                      </span>
                    </div>
                    {group.rows.map((row) => {
                      const title = cardTitle(row.node)
                      const ariaLabel = `Focus ${statusLabel(row.node.status).toLowerCase()} task ${title} in ${group.title}. ${rowTiming(row)}.`
                      return (
                        <div
                          key={row.node.id}
                          className="gantt-track"
                          style={
                            {
                              '--gantt-bar-left': `${row.leftPct}%`,
                            } as CSSProperties
                          }
                        >
                          {row.waitLeftPct !== null && !!row.waitWidthPct && (
                            <span
                              className="gantt-wait"
                              style={{
                                left: `${row.waitLeftPct}%`,
                                width: `${row.waitWidthPct}%`,
                              }}
                              title={`Waited ${formatWorkingTime(
                                (row.waitEndMs ?? row.startMs) -
                                  (row.waitStartMs ?? row.startMs),
                              )} before starting`}
                            />
                          )}
                          {chart.nowPct !== null && (
                            <span
                              className="gantt-now-line"
                              style={{ left: `${chart.nowPct}%` }}
                              aria-hidden="true"
                            />
                          )}
                          <button
                            type="button"
                            className="gantt-label"
                            onClick={() => focusNode(row.node)}
                            title={`Focus on the map\n${rowTooltip(row, group.title)}`}
                            aria-label={ariaLabel}
                          >
                            <span
                              className={`status-dot ${statusDotClass(row.node.status)}`}
                              aria-hidden="true"
                            />
                            <span className="gantt-label__title">{title}</span>
                            <span className="gantt-label__duration">
                              {formatWorkingTime(row.durationMs)}
                            </span>
                          </button>
                          {row.startMs < chart.endMs && <button
                            type="button"
                            className={`gantt-bar gantt-bar--${row.node.status}${
                              row.openEnded ? ' is-open' : ''
                            }`}
                            style={{
                              left: `${row.leftPct}%`,
                              width: `${row.widthPct}%`,
                            }}
                            onClick={() => focusNode(row.node)}
                            title={rowTooltip(row, group.title)}
                            aria-label={ariaLabel}
                            tabIndex={-1}
                          />}
                        </div>
                      )
                    })}
                  </Fragment>
                ))}
              </div>
            </div>
          )}
        </div>

        {chart.rows.length > 0 && (
          <div className="gantt-foot">
            Each bar shows active run time, with the task name and duration above it; pale
            leads show waiting before a run started. Click a label or bar to focus it on the
            map.
          </div>
        )}
      </aside>
    </div>
  )
}
