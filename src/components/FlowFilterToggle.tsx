import { toggleHideAgentNotes, type NodeFilterState } from '../lib/node-filter'
import '../quick-filter.css'

export function AgentNotesToggle({ filter, onChange }: {
  filter: NodeFilterState
  onChange: (next: NodeFilterState) => void
}) {
  const hidden = !!filter.hideAgentNotes
  return (
    <button type="button" className="flow-filter-toggle agent-notes-toggle"
      aria-label="Hide Agent Notes" aria-pressed={hidden}
      title={hidden ? 'Stop hiding Agent Notes' : 'Hide Agent Notes'}
      onClick={() => onChange(toggleHideAgentNotes(filter))}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M12 7V4M2 12v4m20-4v4" />
        <circle cx="12" cy="3" r="1.5" fill="currentColor" stroke="none" />
        <rect x="4" y="7" width="16" height="13" rx="4" />
        <path d="M9 12v2m6-2v2m-5 3h4" />
        {hidden && <path d="M3 3L21 21" strokeWidth="2.3" />}
      </svg>
    </button>
  )
}

interface FlowFilterToggleProps {
  active: boolean
  count: number
  onToggle: () => void
  className?: string
}

/**
 * Toggle for the filtered Flow view: keep only in-flight tasks and results
 * that still carry the NEW marker.
 */
export function FlowFilterToggle({
  active,
  count,
  onToggle,
  className,
}: FlowFilterToggleProps) {
  const label = 'Only show active and new nodes'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-label={`${label}, ${count} ${count === 1 ? 'node' : 'nodes'} shown`}
      title={label}
      className={`flow-filter-toggle${active ? ' is-active' : ''}${
        className ? ` ${className}` : ''
      }`}
      onClick={onToggle}
    >
      <span className="flow-filter-toggle__track" aria-hidden="true">
        <span className="flow-filter-toggle__thumb" />
      </span>
      <span key={count} className="flow-filter-toggle__count">
        {count}
      </span>
    </button>
  )
}
