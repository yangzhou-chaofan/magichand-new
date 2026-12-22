import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import type { ForestState, TaskNode, TaskStatus } from '../../shared/types'
import { useModalDismiss } from '../hooks/useModalDismiss'
import { stripMarkdown } from '../../shared/title'
import {
  countTasks,
  statusDotClass,
  statusLabel,
  taskPreview,
} from '../lib/format'
import { CloseIcon, GanttIcon } from './Icons'
import { useLiveClock } from '../hooks/useLiveClock'
import {
  formatResponseAge,
  formatWorkingTime,
  latestResponseAgeMs,
  workingElapsedMs,
} from '../lib/timing'
import {
  activityLabel,
  activityTrail,
  describeActivity,
  forestOverview,
  overviewSegmentPercent,
  taskProgress,
} from '../lib/activity'
import { countUnreadByScope, hasUnreadResult } from '../lib/read-state'

interface ActivityPanelProps {
  state: ForestState
  /** Selected tree, used to align the New count with the Flow filter scope. */
  selectedSessionId: string | null
  onClose: () => void
  /** Opens the Gantt schedule, replacing this panel. */
  onOpenGantt: () => void
  onFocusNode: (node: TaskNode) => void
  /** Called only when a row is explicitly clicked; clears its NEW highlight. */
  onMarkRead: (node: TaskNode) => void
}

type ActivityTab = 'active' | 'done'
type DoneFilter = 'all' | 'done' | 'error' | 'cancelled'

const DONE_FILTERS: Array<{ value: DoneFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'done', label: 'Done' },
  { value: 'error', label: 'Failed' },
  { value: 'cancelled', label: 'Stopped' },
]

function startedAt(node: TaskNode): number {
  return Date.parse(node.startedAt ?? node.createdAt)
}

function finishedAt(node: TaskNode): number {
  return Date.parse(node.completedAt ?? node.updatedAt)
}

function isActive(node: TaskNode): boolean {
  return node.status === 'running' || node.status === 'queued'
}

/** Relative time that can be recomputed from a shared clock (so live rows tick). */
function formatAgo(iso: string, now: number): string {
  const timestamp = Date.parse(iso)
  if (Number.isNaN(timestamp)) return '—'
  const delta = now - timestamp
  if (delta < 45_000) return 'just now'
  if (delta < 3_600_000) return `${Math.round(delta / 60_000)}m ago`
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)}h ago`
  return `${Math.round(delta / 86_400_000)}d ago`
}

function ActivityRow({
  node,
  sessionTitle,
  now,
  onSelect,
}: {
  node: TaskNode
  sessionTitle: string
  now: number
  onSelect: () => void
}) {
  const preview = taskPreview(node)
  const active = isActive(node)
  const fresh = hasUnreadResult(node)
  const artifact = node.kind === 'artifact' ? node.artifact : undefined
  const displayPrompt =
    stripMarkdown(artifact?.title || node.prompt || node.title || '') || 'Untitled node'
  const ageIso = active ? (node.startedAt ?? node.createdAt) : (node.completedAt ?? node.updatedAt)
  const age = formatAgo(ageIso, now)
  const ageLabel = active
    ? node.status === 'running'
      ? `started ${age}`
      : `queued ${age}`
    : age
  const workingMs = node.status === 'running' ? workingElapsedMs(node, now) : null
  const responseAge = node.status === 'running' ? latestResponseAgeMs(node, now) : null
  const timingText =
    node.status === 'running'
      ? `, working ${formatWorkingTime(workingMs)}, last response ${formatResponseAge(responseAge)}`
      : ''
  const statusText = artifact
    ? artifact.kind === 'link'
      ? 'Link'
      : 'Table'
    : statusLabel(node.status)

  const progress = taskProgress(node)
  const lastActivity = node.activity.at(-1)
  const currentSummary =
    node.status === 'running'
      ? lastActivity
        ? describeActivity(lastActivity)
        : { action: 'Waiting for the first agent step' }
      : null
  const trail =
    node.status === 'running' && !progress.hasPlan
      ? activityTrail(node.activity, { limit: 3, excludeLatest: true })
      : []
  const currentReason = node.status === 'running' ? lastActivity?.reason : undefined
  const progressTag = active
    ? progress.hasPlan
      ? `${progress.completed}/${progress.total} steps`
      : node.activity.length > 0
        ? `${node.activity.length} steps`
        : ''
    : ''
  const donePct =
    progress.total > 0 ? `${(progress.completed / progress.total) * 100}%` : '0%'
  const activePct =
    progress.total > 0 ? `${(progress.inProgress / progress.total) * 100}%` : '0%'
  const footLabel = active
    ? node.resumeRequested
      ? 'RESUME'
      : node.status === 'running'
        ? 'LIVE'
        : 'QUEUE'
    : preview.label
  const activityAria = currentSummary
    ? `. ${activityLabel(currentSummary)}${currentReason ? `, why: ${currentReason}` : ''}`
    : ''

  return (
    <button
      type="button"
      className={`activity-row activity-row--${node.status}${fresh ? ' is-new' : ''}`}
      data-unread-result={fresh ? 'true' : undefined}
      onClick={() => onSelect()}
      aria-label={`${fresh ? 'New result. ' : ''}Focus ${statusText} node in ${sessionTitle}${timingText}${activityAria}. ${displayPrompt}`}
    >
      <span className="activity-row__top">
        <span className={`activity-row__status activity-row__status--${node.status}`}>
          <span className={`status-dot ${statusDotClass(node.status)}`} aria-hidden="true" />
          <span>{statusText}</span>
          {fresh && (
            <span className="activity-row__new" title="Result not read yet">
              New
            </span>
          )}
          {progressTag && <span className="activity-row__progress">{progressTag}</span>}
        </span>
        <span className="activity-row__session">{sessionTitle}</span>
      </span>
      <span className="activity-row__prompt">{displayPrompt}</span>

      {currentSummary && (
        <span className="activity-row__now">
          <span className="activity-row__now-label">Now</span>
          <span className="activity-row__now-body">
            <span className="activity-row__now-action">{currentSummary.action}</span>
            {currentSummary.target && (
              <span className="activity-row__now-target">{currentSummary.target}</span>
            )}
            {currentReason && (
              <span className="activity-row__now-why" title={currentReason}>
                <span className="activity-row__now-why-tag">why</span>
                {currentReason}
              </span>
            )}
          </span>
        </span>
      )}

      {node.status === 'queued' && (
        <span className="activity-row__now activity-row__now--queued">
          <span className="activity-row__now-label">Waiting</span>
          <span className="activity-row__now-body">
            <span className="activity-row__now-action">
              {node.resumeRequested
                ? 'Picking up from saved progress after a restart'
                : 'Waiting for a free agent slot'}
            </span>
          </span>
        </span>
      )}

      {active && progress.hasPlan && (
        <span className="activity-row__plan">
          <span className="activity-row__plan-head">
            <span>Plan</span>
            <span>
              {progress.completed}/{progress.total} · {progress.percent}%
            </span>
          </span>
          <span className="activity-row__plan-track" aria-hidden="true">
            <span className="is-done" style={{ width: donePct }} />
            <span className="is-active" style={{ width: activePct }} />
          </span>
          {progress.current && (
            <span className="activity-row__plan-current">
              <span
                className={`activity-row__plan-dot${
                  progress.currentStatus === 'in_progress' ? ' is-active' : ''
                }`}
                aria-hidden="true"
              />
              <span>{progress.current}</span>
            </span>
          )}
        </span>
      )}

      {trail.length > 0 && (
        <span className="activity-row__trail" aria-label="Recent steps">
          {trail.map((item) => (
            <span key={item.id} className="activity-row__trail-item">
              <span className="activity-row__trail-time">{formatAgo(item.at, now)}</span>
              <span className="activity-row__trail-text">
                {item.action}
                {item.target && <span className="activity-row__trail-target"> {item.target}</span>}
              </span>
            </span>
          ))}
        </span>
      )}

      {!active && (
        <span className={`activity-row__detail activity-row__detail--${preview.tone}`}>
          {preview.text}
        </span>
      )}

      <span className="activity-row__foot">
        <span>{footLabel}</span>
        {node.status === 'running' ? (
          <>
            <span className="activity-row__timing">working {formatWorkingTime(workingMs)}</span>
            <span className="activity-row__timing activity-row__timing--response">
              last response {formatResponseAge(responseAge)}
            </span>
          </>
        ) : (
          <span>{ageLabel}</span>
        )}
        <span className="activity-row__switch">focus node →</span>
      </span>
    </button>
  )
}

export function ActivityPanel({
  state,
  selectedSessionId,
  onClose,
  onOpenGantt,
  onFocusNode,
  onMarkRead,
}: ActivityPanelProps) {
  const cardRef = useRef<HTMLElement>(null)
  const activeTabRef = useRef<HTMLButtonElement>(null)
  const doneTabRef = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const { closing, requestClose } = useModalDismiss(onClose)

  const counts = countTasks(state.nodes)
  const overview = useMemo(() => forestOverview(state.nodes), [state.nodes])
  const unread = useMemo(
    () => countUnreadByScope(state.nodes, selectedSessionId),
    [state.nodes, selectedSessionId],
  )
  const unreadCount = unread.total
  const activeCount = counts.running + counts.queued
  const [tab, setTab] = useState<ActivityTab>(() => (activeCount > 0 ? 'active' : 'done'))
  const [doneFilter, setDoneFilter] = useState<DoneFilter>('all')
  const now = useLiveClock(true, activeCount > 0 ? 1000 : 30_000)

  const sessionTitles = useMemo(
    () => new Map(state.sessions.map((session) => [session.id, session.title])),
    [state.sessions],
  )

  const active = useMemo(
    () =>
      state.nodes
        .filter(isActive)
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === 'running' ? -1 : 1
          const started = startedAt(a) - startedAt(b)
          if (started !== 0) return started
          return a.id.localeCompare(b.id)
        }),
    [state.nodes],
  )

  const finished = useMemo(
    () =>
      state.nodes
        .filter((node) => !isActive(node))
        .sort((a, b) => {
          const doneDelta = finishedAt(b) - finishedAt(a)
          if (doneDelta !== 0) return doneDelta
          return a.id.localeCompare(b.id)
        }),
    [state.nodes],
  )

  const finishedCounts = useMemo(() => {
    const result: Record<DoneFilter, number> = {
      all: finished.length,
      done: 0,
      error: 0,
      cancelled: 0,
    }
    for (const node of finished) {
      result[node.status as Exclude<TaskStatus, 'running' | 'queued'>] += 1
    }
    return result
  }, [finished])

  const visibleDone = useMemo(
    () =>
      doneFilter === 'all'
        ? finished
        : finished.filter((node) => node.status === doneFilter),
    [doneFilter, finished],
  )

  // If the selected done filter empties out (e.g. an error was retried and the
  // list refreshed), fall back to All instead of showing a dead tab.
  useEffect(() => {
    if (doneFilter !== 'all' && finishedCounts[doneFilter] === 0) setDoneFilter('all')
  }, [doneFilter, finishedCounts])

  // Activity is a lightweight popover: Escape closes it, while Tab can still
  // reach the top bar instead of being trapped inside the panel.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      requestClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [requestClose])

  // Move focus into the panel, remember the trigger, and lock background scroll.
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

  // Keep the panel below the top bar and clear of the composer. Both heights
  // change with the text scale and viewport width. Only the tab body scrolls;
  // header and tabs stay put.
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    const topbar = document.querySelector<HTMLElement>('.topbar')
    const composer = document.querySelector<HTMLElement>('.composer-wrap')
    const updateBounds = () => {
      const topbarRect = topbar?.getBoundingClientRect()
      const topbarBottom = topbarRect && topbarRect.height > 0 ? topbarRect.bottom : 62
      const cardTop = Math.ceil(topbarBottom + 8)
      card.style.setProperty('--activity-top', `${cardTop}px`)
      const composerTop = composer?.getBoundingClientRect().top ?? window.innerHeight
      const bottomLimit = Math.min(composerTop, window.innerHeight) - 12
      card.style.setProperty(
        '--activity-max-height',
        `${Math.max(220, Math.floor(bottomLimit - cardTop))}px`,
      )
    }
    updateBounds()
    window.addEventListener('resize', updateBounds)
    window.visualViewport?.addEventListener('resize', updateBounds)
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateBounds) : null
    if (composer) observer?.observe(composer)
    if (topbar) observer?.observe(topbar)
    return () => {
      window.removeEventListener('resize', updateBounds)
      window.visualViewport?.removeEventListener('resize', updateBounds)
      observer?.disconnect()
    }
  }, [])

  const focusTab = useCallback((next: ActivityTab) => {
    setTab(next)
    if (next === 'active') activeTabRef.current?.focus()
    else doneTabRef.current?.focus()
  }, [])

  const onTabKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        focusTab(tab === 'active' ? 'done' : 'active')
      } else if (event.key === 'Home') {
        event.preventDefault()
        focusTab('active')
      } else if (event.key === 'End') {
        event.preventDefault()
        focusTab('done')
      }
    },
    [focusTab, tab],
  )

  const selectNode = useCallback(
    (node: TaskNode) => {
      onMarkRead(node)
      onFocusNode(node)
    },
    [onFocusNode, onMarkRead],
  )

  const overviewText = `${overview.done} of ${overview.total} nodes done (${overview.percent}%)`

  return (
    <div className={`activity-layer${closing ? ' is-closing' : ''}`}>
      <button
        type="button"
        className="activity-catcher"
        aria-label="Close forest activity"
        onClick={requestClose}
      />
      <aside
        ref={cardRef}
        className="activity-card"
        role="dialog"
        aria-modal="false"
        aria-labelledby="activity-dialog-title"
        tabIndex={-1}
      >
        <header className="activity-card__head">
          <div>
            <div className="eyebrow">FOREST ACTIVITY</div>
            <div className="activity-card__title" id="activity-dialog-title">
              <span
                className={`status-dot ${
                  counts.running > 0 ? 'is-live' : counts.queued > 0 ? 'is-warn' : 'is-done'
                }`}
                aria-hidden="true"
              />
              {activeCount > 0 ? `${activeCount} in flight` : 'Nothing in flight'}
            </div>
          </div>
          <div className="activity-card__actions">
            <button
              type="button"
              className="activity-gantt"
              onClick={onOpenGantt}
              aria-haspopup="dialog"
              aria-label="Open Gantt schedule"
              title="Gantt schedule"
            >
              <GanttIcon size={13} />
              <span>Gantt</span>
            </button>
            <button type="button" className="icon-button" onClick={requestClose} aria-label="Close">
              <CloseIcon size={16} />
            </button>
          </div>
        </header>

        <div className="activity-overview" aria-label="Overall forest progress">
          <div className="activity-overview__head">
            <span className="activity-overview__label">Overall progress</span>
            <span className="activity-overview__value">
              <strong>{overview.percent}%</strong>
              <span>
                {overview.done} of {overview.total} nodes done
              </span>
            </span>
          </div>
          <div
            className="activity-overview__track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={overview.total || 1}
            aria-valuenow={overview.done}
            aria-valuetext={overviewText}
          >
            {overview.done > 0 && (
              <span
                className="activity-overview__seg is-done"
                style={{ width: overviewSegmentPercent(overview, overview.done) }}
              />
            )}
            {overview.working > 0 && (
              <span
                className="activity-overview__seg is-working"
                style={{ width: overviewSegmentPercent(overview, overview.working) }}
              />
            )}
            {overview.queued > 0 && (
              <span
                className="activity-overview__seg is-queued"
                style={{ width: overviewSegmentPercent(overview, overview.queued) }}
              />
            )}
            {overview.failed > 0 && (
              <span
                className="activity-overview__seg is-error"
                style={{ width: overviewSegmentPercent(overview, overview.failed) }}
              />
            )}
            {overview.stopped > 0 && (
              <span
                className="activity-overview__seg is-stopped"
                style={{ width: overviewSegmentPercent(overview, overview.stopped) }}
              />
            )}
          </div>
        </div>

        <div className="activity-counts" aria-label="Forest node totals">
          <span>
            <span className="status-dot is-live" aria-hidden="true" /> {counts.running} working
          </span>
          <span>
            <span className="status-dot is-warn" aria-hidden="true" /> {counts.queued} queued
          </span>
          <span>{counts.done} done</span>
          {selectedSessionId === null ? (
            unreadCount > 0 && (
              <span className="is-new">
                <span className="activity-new-dot" aria-hidden="true" /> {unreadCount} new
              </span>
            )
          ) : (
            <>
              {(unread.scope > 0 || unread.other > 0) && (
                <span className={unread.scope > 0 ? 'is-new' : undefined}>
                  {unread.scope > 0 && <span className="activity-new-dot" aria-hidden="true" />}{' '}
                  {unread.scope} new in this tree
                </span>
              )}
              {unread.other > 0 && (
                <span className="activity-other-new" title="New results in other trees">
                  {unread.other} in other trees
                </span>
              )}
            </>
          )}
          {counts.error > 0 && <span className="is-error">{counts.error} failed</span>}
          {counts.cancelled > 0 && <span>{counts.cancelled} stopped</span>}
        </div>

        <div className="activity-tabs" role="tablist" aria-label="Activity sections">
          <button
            ref={activeTabRef}
            type="button"
            role="tab"
            id="activity-tab-active"
            aria-selected={tab === 'active'}
            aria-controls="activity-panel-active"
            tabIndex={tab === 'active' ? 0 : -1}
            className={`activity-tab${tab === 'active' ? ' is-selected' : ''}`}
            onClick={() => setTab('active')}
            onKeyDown={onTabKeyDown}
          >
            <span className="status-dot is-live" aria-hidden="true" />
            In flight
            <span className="activity-tab__count">{active.length}</span>
          </button>
          <button
            ref={doneTabRef}
            type="button"
            role="tab"
            id="activity-tab-done"
            aria-selected={tab === 'done'}
            aria-controls="activity-panel-done"
            aria-label={`Done, ${finished.length}${
              selectedSessionId === null
                ? unreadCount > 0
                  ? `, ${unreadCount} new`
                  : ''
                : unread.scope > 0 || unread.other > 0
                  ? `, ${unread.scope} new in this tree${
                      unread.other > 0 ? `, ${unread.other} in other trees` : ''
                    }`
                  : ''
            }`}
            tabIndex={tab === 'done' ? 0 : -1}
            className={`activity-tab${tab === 'done' ? ' is-selected' : ''}`}
            onClick={() => setTab('done')}
            onKeyDown={onTabKeyDown}
          >
            <span className="status-dot is-done" aria-hidden="true" />
            Done
            <span className={`activity-tab__count${unreadCount > 0 ? ' is-new' : ''}`}>
              {finished.length}
            </span>
          </button>
        </div>

        <div className="activity-body">
          {tab === 'active' && (
            <div
              role="tabpanel"
              id="activity-panel-active"
              aria-labelledby="activity-tab-active"
              className="activity-panel"
            >
              {active.length === 0 ? (
                <p className="activity-empty">
                  Nothing is running right now. Start a task below, or open{' '}
                  <button
                    type="button"
                    className="activity-inline-link"
                    onClick={() => setTab('done')}
                  >
                    Done
                  </button>{' '}
                  to review finished trees.
                </p>
              ) : (
                <div className="activity-list">
                  {active.map((node) => (
                    <ActivityRow
                      key={node.id}
                      node={node}
                      sessionTitle={sessionTitles.get(node.sessionId) ?? 'Unassigned session'}
                      now={now}
                      onSelect={() => selectNode(node)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'done' && (
            <div
              role="tabpanel"
              id="activity-panel-done"
              aria-labelledby="activity-tab-done"
              className="activity-panel"
            >
              <div className="activity-filters" role="group" aria-label="Filter finished tasks">
                {DONE_FILTERS.filter(
                  (filter) => filter.value === 'all' || finishedCounts[filter.value] > 0,
                ).map((filter) => (
                  <button
                    key={filter.value}
                    type="button"
                    className="activity-filter"
                    aria-pressed={doneFilter === filter.value}
                    onClick={() => setDoneFilter(filter.value)}
                  >
                    {filter.label}
                    <span className="activity-filter__count">{finishedCounts[filter.value]}</span>
                  </button>
                ))}
              </div>
              {visibleDone.length === 0 ? (
                <p className="activity-empty">
                  {finished.length === 0
                    ? 'Finished tasks will show up here as tasks complete.'
                    : `No ${DONE_FILTERS.find((filter) => filter.value === doneFilter)?.label.toLowerCase() ?? ''} tasks yet.`}
                </p>
              ) : (
                <div className="activity-list">
                  {visibleDone.map((node) => (
                    <ActivityRow
                      key={node.id}
                      node={node}
                      sessionTitle={sessionTitles.get(node.sessionId) ?? 'Unassigned session'}
                      now={now}
                      onSelect={() => selectNode(node)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
