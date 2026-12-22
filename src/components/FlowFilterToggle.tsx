import '../quick-filter.css'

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
