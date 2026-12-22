import { useEffect, useMemo, useRef, useState } from 'react'
import type { ForestState } from '../../shared/types'
import { useModalDismiss } from '../hooks/useModalDismiss'
import { buildAnalytics, buildPromptsCsv, type AnalyticsRange } from '../lib/analytics'
import { CloseIcon } from './Icons'
import '../analytics.css'

interface AnalyticsPanelProps {
  state: ForestState
  timeZone: string
  onClose: () => void
  onOpenNode?: (nodeId: string) => void
}

const RANGES: { id: AnalyticsRange; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: 'all', label: 'All' },
]

function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

export function AnalyticsPanel({ state, timeZone, onClose, onOpenNode }: AnalyticsPanelProps) {
  const [range, setRange] = useState<AnalyticsRange>('7d')
  const [activeHour, setActiveHour] = useState<number | null>(null)
  const [activeDay, setActiveDay] = useState<string | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const { closing, requestClose } = useModalDismiss(onClose)

  const data = useMemo(
    () => buildAnalytics(state, { range, timeZone }),
    [range, state, timeZone],
  )

  useEffect(() => {
    cardRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      requestClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [requestClose])

  const hourMax = Math.max(1, ...data.hourly)
  const dayMax = Math.max(1, ...data.daily.map((day) => day.count))
  const treeMax = Math.max(1, ...data.trees.map((tree) => tree.count))
  const kindMax = Math.max(1, data.kinds.task, data.kinds.note)
  const peakLabel = data.peakHour
    ? `${hourLabel(data.peakHour.hour)}–${hourLabel((data.peakHour.hour + 1) % 24)}`
    : '—'
  const peakShare =
    data.peakHour && data.total > 0
      ? Math.round((data.peakHour.count / data.total) * 100)
      : null
  const delta =
    data.previousTotal === null ? null : data.total - data.previousTotal
  const deltaPercent =
    data.previousTotal && data.previousTotal > 0 && delta !== null
      ? Math.round((delta / data.previousTotal) * 100)
      : null
  const averageLabel = Number.isInteger(data.averagePerDay)
    ? String(data.averagePerDay)
    : data.averagePerDay.toFixed(1)
  const hourlyHint =
    activeHour !== null
      ? `${hourLabel(activeHour)}–${hourLabel((activeHour + 1) % 24)} · ${data.hourly[activeHour]} prompt${data.hourly[activeHour] === 1 ? '' : 's'}`
      : data.peakHour
        ? `Peak ${peakLabel} · ${data.peakHour.count} prompt${data.peakHour.count === 1 ? '' : 's'}`
        : 'Hourly · selected range'
  const activeDayBucket = activeDay
    ? data.daily.find((day) => day.date === activeDay)
    : undefined
  const dailyHint = activeDayBucket
    ? `${activeDayBucket.date} · ${activeDayBucket.count} prompt${activeDayBucket.count === 1 ? '' : 's'}`
    : data.busiestDay
      ? `Peak ${data.busiestDay.label} · ${data.busiestDay.count} prompt${data.busiestDay.count === 1 ? '' : 's'}`
      : 'No prompts'
  const exportCsv = () => {
    const csv = buildPromptsCsv(data)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `magic-hand-prompts-${range}-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className={`analytics-layer${closing ? ' is-closing' : ''}`}>
      <button
        type="button"
        className="analytics-catcher"
        aria-label="Close analytics"
        onClick={requestClose}
      />
      <div
        ref={cardRef}
        className="analytics-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="analytics-title"
        tabIndex={-1}
      >
        <header className="analytics-card__head">
          <div>
            <div className="eyebrow">ANALYTICS</div>
            <h2 className="analytics-card__title" id="analytics-title">
              Prompt usage
            </h2>
            <div className="analytics-card__sub">
              Human prompts across all trees · time zone {timeZone}
            </div>
          </div>
          <div className="analytics-card__head-actions">
            <button
              type="button"
              className="analytics-export"
              onClick={exportCsv}
              disabled={data.rows.length === 0}
              title="Download the prompts in this range as CSV"
            >
              Export CSV
            </button>
            <div className="analytics-ranges" role="group" aria-label="Analytics range">
              {RANGES.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  className={`analytics-range${range === option.id ? ' is-active' : ''}`}
                  aria-pressed={range === option.id}
                  onClick={() => setRange(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={requestClose}
              aria-label="Close analytics"
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </header>

        <div className="analytics-card__body">
          <div className="analytics-summary">
            <div className="analytics-stat">
              <span className="analytics-stat__label">Prompts</span>
              <strong className="analytics-stat__value">{data.total}</strong>
              <span className="analytics-stat__sub analytics-stat__sub--trend">
                {data.previousTotal === null ? (
                  'All time'
                ) : delta === 0 ? (
                  `Same as ${data.previousLabel}`
                ) : (
                  <span
                    className={`analytics-delta ${
                      delta !== null && delta > 0
                        ? 'is-up'
                        : delta !== null && delta < 0
                          ? 'is-down'
                          : ''
                    }`}
                    title={`${data.previousTotal} prompt${data.previousTotal === 1 ? '' : 's'} in ${data.previousLabel}`}
                  >
                    <span aria-hidden="true">{delta !== null && delta > 0 ? '▲' : '▼'}</span>{' '}
                    {deltaPercent !== null
                      ? `${Math.abs(deltaPercent)}%`
                      : 'All new'}{' '}
                    vs {data.previousLabel}
                  </span>
                )}
              </span>
            </div>
            <div className="analytics-stat">
              <span className="analytics-stat__label">Today</span>
              <strong className="analytics-stat__value">{data.today}</strong>
              <span className="analytics-stat__sub">Prompts created today</span>
            </div>
            <div className="analytics-stat">
              <span className="analytics-stat__label">Active days</span>
              <strong className="analytics-stat__value">{data.activeDays}</strong>
              <span className="analytics-stat__sub">
                {averageLabel} avg / day · {data.rangeDays} day{data.rangeDays === 1 ? '' : 's'}
              </span>
            </div>
            <div className="analytics-stat">
              <span className="analytics-stat__label">Peak hour</span>
              <strong className="analytics-stat__value analytics-stat__value--time">{peakLabel}</strong>
              <span className="analytics-stat__sub">
                {data.peakHour
                  ? `${data.peakHour.count} prompt${data.peakHour.count === 1 ? '' : 's'}${peakShare !== null ? ` · ${peakShare}% of range` : ''}`
                  : 'No prompts'}
              </span>
            </div>
          </div>

          {data.total === 0 && (
            <p className="analytics-empty">No human prompts in this range yet.</p>
          )}

          <section className="analytics-section">
            <div className="analytics-section__head">
              <span>Prompts by time of day</span>
              <span className="analytics-section__hint">{hourlyHint}</span>
            </div>
            <div className="analytics-hours" aria-label="Prompts by hour of day">
              {data.hourly.map((count, hour) => (
                <div
                  key={hour}
                  className={`analytics-hour${data.peakHour?.hour === hour ? ' is-peak' : ''}${
                    activeHour === hour ? ' is-active' : ''
                  }`}
                  title={`${hourLabel(hour)}–${hourLabel((hour + 1) % 24)} · ${count} prompt${count === 1 ? '' : 's'}`}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== 'touch') setActiveHour(hour)
                  }}
                  onPointerLeave={() => setActiveHour((value) => (value === hour ? null : value))}
                >
                  <span className="analytics-hour__value">{count > 0 ? count : ''}</span>
                  <span className="analytics-hour__track">
                    <span
                      className="analytics-hour__bar"
                      style={{
                        height: count > 0 ? `${Math.max(5, (count / hourMax) * 100)}%` : '0%',
                      }}
                    />
                  </span>
                  <span className="analytics-hour__label">
                    {hour % 3 === 0 ? String(hour).padStart(2, '0') : ''}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {data.daily.length > 1 && (
            <section className="analytics-section">
              <div className="analytics-section__head">
                <span>Daily prompts</span>
                <span className="analytics-section__hint">{dailyHint}</span>
              </div>
              <div className="analytics-days" aria-label="Prompts by day">
                {data.daily.map((day, index) => {
                  const showLabel =
                    data.daily.length <= 7 ||
                    index === 0 ||
                    index === data.daily.length - 1 ||
                    index % Math.ceil(data.daily.length / 6) === 0
                  return (
                    <div
                      key={day.date}
                      className={`analytics-day${
                        data.busiestDay?.date === day.date && day.count > 0 ? ' is-peak' : ''
                      }${activeDay === day.date ? ' is-active' : ''}`}
                      title={`${day.date} · ${day.count} prompt${day.count === 1 ? '' : 's'}`}
                      onPointerEnter={(event) => {
                        if (event.pointerType !== 'touch') setActiveDay(day.date)
                      }}
                      onPointerLeave={() =>
                        setActiveDay((value) => (value === day.date ? null : value))
                      }
                    >
                      <span className="analytics-day__track">
                        <span
                          className="analytics-day__bar"
                          style={{
                            height:
                              day.count > 0 ? `${Math.max(5, (day.count / dayMax) * 100)}%` : '0%',
                          }}
                        />
                      </span>
                      <span className="analytics-day__label">{showLabel ? day.label : ''}</span>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          <div className="analytics-breakdown">
            <section className="analytics-section analytics-section--trees">
              <div className="analytics-section__head">
                <span>By tree</span>
                <span className="analytics-section__hint">{data.trees.length} with prompts</span>
              </div>
              {data.trees.length === 0 ? (
                <p className="analytics-empty analytics-empty--small">No tree prompts yet.</p>
              ) : (
                <div className="analytics-trees">
                  {data.trees.map((tree) => (
                    <div key={tree.sessionId} className="analytics-tree">
                      <div className="analytics-tree__head">
                        <span className="analytics-tree__title" title={tree.title}>
                          {tree.title}
                          {tree.archived && <span className="analytics-tree__tag">archived</span>}
                        </span>
                        <span className="analytics-tree__count">{tree.count}</span>
                      </div>
                      <span className="analytics-tree__track" aria-hidden="true">
                        <span
                          className="analytics-tree__bar"
                          style={{ width: `${Math.max(3, (tree.count / treeMax) * 100)}%` }}
                        />
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="analytics-section analytics-section--kinds">
              <div className="analytics-section__head">
                <span>By type</span>
                <span className="analytics-section__hint">Thoughts excluded</span>
              </div>
              <div className="analytics-kinds">
                {[
                  { label: 'Tasks', count: data.kinds.task },
                  { label: 'Notes', count: data.kinds.note },
                ].map((kind) => (
                  <div key={kind.label} className="analytics-kind">
                    <div className="analytics-kind__head">
                      <span>{kind.label}</span>
                      <strong>{kind.count}</strong>
                    </div>
                    <span className="analytics-kind__track" aria-hidden="true">
                      <span
                        className="analytics-kind__bar"
                        style={{
                          width:
                            kind.count > 0
                              ? `${Math.max(3, (kind.count / kindMax) * 100)}%`
                              : '0%',
                        }}
                      />
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {data.recent.length > 0 && (
            <section className="analytics-section analytics-section--recent">
              <div className="analytics-section__head">
                <span>Recent prompts</span>
                <span className="analytics-section__hint">
                  Latest {data.recent.length} in range
                </span>
              </div>
              <div className="analytics-recent">
                {data.recent.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    className="analytics-recent__row"
                    onClick={() => onOpenNode?.(row.id)}
                    title={`${row.treeTitle} · ${row.date} ${row.time} · open on map`}
                  >
                    <span className={`analytics-recent__kind analytics-recent__kind--${row.kind}`}>
                      {row.kind === 'note' ? 'Note' : 'Task'}
                    </span>
                    <span className="analytics-recent__title">{row.title}</span>
                    <span className="analytics-recent__tree">{row.treeTitle}</span>
                    <time className="analytics-recent__time" dateTime={row.createdAt}>
                      {row.date.slice(5).replace('-', '/')} {row.time}
                    </time>
                  </button>
                ))}
              </div>
            </section>
          )}

          <p className="analytics-note">
            Counts human-created tasks and notes by their local creation time. Click a recent
            prompt to locate it on the map.
          </p>
        </div>
      </div>
    </div>
  )
}
