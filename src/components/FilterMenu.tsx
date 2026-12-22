import { useEffect, useId, useRef, useState } from 'react'
import {
  KIND_PRESETS,
  matchesKindPreset,
  toggleKindPreset,
  NODE_FILTER_KIND_OPTIONS,
  NODE_FILTER_STATUS_OPTIONS,
  NODE_FILTER_TIME_OPTIONS,
  activeNodeFilterRuleCount,
  isNodeFilterActive,
  toggleNodeFilterKind,
  toggleNodeFilterStatus,
  toggleNodeTimeRange,
  type NodeFilterCounts,
  type NodeFilterState,
} from '../lib/node-filter'
import { CheckIcon, FilterIcon } from './Icons'
import '../filter-menu.css'

interface FilterMenuProps {
  filter: NodeFilterState
  counts: NodeFilterCounts
  visibleCount: number
  totalCount: number
  onChange: (next: NodeFilterState) => void
  onClear: () => void
  className?: string
}

/**
 * Consolidated node filter dropdown: status, node-type and time rules.
 * Rules are OR-ed inside status/type and AND-ed across groups; time is a single
 * preset whose Today boundary uses the configured (or browser) time zone.
 * Lives in the top-right of the desktop top bar and in the mobile tree header.
 */
export function FilterMenu({
  filter,
  counts,
  visibleCount,
  totalCount,
  onChange,
  onClear,
  className,
}: FilterMenuProps) {
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [closing, setClosing] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const active = isNodeFilterActive(filter)
  const ruleCount = activeNodeFilterRuleCount(filter)
  const summary = `${visibleCount} of ${totalCount} ${totalCount === 1 ? 'node' : 'nodes'} shown`

  useEffect(() => {
    if (open) {
      setMounted(true)
      setClosing(false)
      return
    }
    if (!mounted) return
    setClosing(true)
    const reduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => {
      setMounted(false)
      setClosing(false)
    }, reduced ? 0 : 140)
    return () => window.clearTimeout(timer)
  }, [open, mounted])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div className={`filter-menu${className ? ` ${className}` : ''}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`filter-menu__trigger${active ? ' is-active' : ''}${
          open ? ' is-open' : ''
        }`}
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={
          active
            ? `Filter nodes, ${ruleCount} ${ruleCount === 1 ? 'rule' : 'rules'} active, ${summary}`
            : `Filter nodes, ${summary}`
        }
        title="Filter nodes"
      >
        <FilterIcon size={13} />
        <span className="filter-menu__trigger-label">Filter</span>
        {active && (
          <span key={ruleCount} className="filter-menu__trigger-badge">
            {ruleCount}
          </span>
        )}
        <svg
          className="filter-menu__chevron"
          width="10"
          height="10"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m5 7.5 5 5 5-5" />
        </svg>
      </button>

      {mounted && (
        <div
          className={`filter-menu__menu${closing ? ' is-closing' : ''}`}
          id={menuId}
          role="dialog"
          aria-label="Filter nodes"
          aria-hidden={closing || undefined}
        >
          <header className="filter-menu__head">
            <div>
              <div className="filter-menu__title">Filter nodes</div>
              <div className="filter-menu__summary">
                <span key={summary} className="filter-menu__summary-text">
                  {summary}
                </span>
              </div>
            </div>
            <button
              type="button"
              className="filter-menu__clear"
              onClick={onClear}
              disabled={!active}
            >
              Clear
            </button>
          </header>

          <section className="filter-menu__section" aria-label="Status">
            <div className="filter-menu__section-head">
              <span className="filter-menu__section-label">Status</span>
              <span className="filter-menu__section-hint">Any selected</span>
            </div>
            <div className="filter-menu__chips">
              {NODE_FILTER_STATUS_OPTIONS.map((option) => {
                const selected = filter.statuses.includes(option.id)
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`filter-chip filter-chip--${option.id}${
                      selected ? ' is-selected' : ''
                    }`}
                    aria-pressed={selected}
                    onClick={() => onChange(toggleNodeFilterStatus(filter, option.id))}
                  >
                    <span className="filter-chip__mark" aria-hidden="true">
                      {selected && <CheckIcon size={10} />}
                    </span>
                    <span className="filter-chip__label">{option.label}</span>
                    <span className="filter-chip__count">{counts.statuses[option.id]}</span>
                  </button>
                )
              })}
            </div>
          </section>

          <section className="filter-menu__section" aria-label="Node type">
            <div className="filter-menu__section-head">
              <span className="filter-menu__section-label">Type</span>
              <div className="filter-menu__chips">
                {KIND_PRESETS.map(({ label, kinds }) => {
                  const selected = matchesKindPreset(filter, kinds)
                  return (
                    <button key={label} type="button" aria-pressed={selected}
                      className={`filter-chip${selected ? ' is-selected' : ''}`}
                      onClick={() => onChange(toggleKindPreset(filter, kinds))}>
                      {selected && <CheckIcon size={10} />}
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="filter-menu__chips">
              {NODE_FILTER_KIND_OPTIONS.map((option) => {
                const selected = filter.kinds.includes(option.id)
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`filter-chip filter-chip--kind-${option.id}${
                      selected ? ' is-selected' : ''
                    }`}
                    aria-pressed={selected}
                    onClick={() => onChange(toggleNodeFilterKind(filter, option.id))}
                  >
                    <span className="filter-chip__mark" aria-hidden="true">
                      {selected && <CheckIcon size={10} />}
                    </span>
                    <span className="filter-chip__label">{option.label}</span>
                    <span className="filter-chip__count">{counts.kinds[option.id]}</span>
                  </button>
                )
              })}
            </div>
          </section>

          <section className="filter-menu__section" aria-label="Time">
            <div className="filter-menu__section-head">
              <span className="filter-menu__section-label">Time</span>
              <span className="filter-menu__section-hint">By last update</span>
            </div>
            <div className="filter-menu__chips">
              {NODE_FILTER_TIME_OPTIONS.map((option) => {
                const selected = filter.timeRange === option.id
                return (
                  <button
                    key={option.id}
                    type="button"
                    className={`filter-chip filter-chip--time-${option.id}${
                      selected ? ' is-selected' : ''
                    }`}
                    aria-pressed={selected}
                    onClick={() => onChange(toggleNodeTimeRange(filter, option.id))}
                  >
                    <span className="filter-chip__mark" aria-hidden="true">
                      {selected && <CheckIcon size={10} />}
                    </span>
                    <span className="filter-chip__label">{option.label}</span>
                    <span className="filter-chip__count">{counts.time[option.id]}</span>
                  </button>
                )
              })}
            </div>
          </section>

        </div>
      )}
    </div>
  )
}
