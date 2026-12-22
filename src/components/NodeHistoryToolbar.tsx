import { useRef, useState, type ReactNode, type PointerEvent } from 'react'

const key = 'magichand:node-history-position'
type Position = { x: number; y: number }

function loadPosition(): Position | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? 'null')
    return [p?.x, p?.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1) ? p : null
  } catch { return null }
}

// Fractions of available travel keep the entire toolbar reachable after resize.
function fraction(offset: number, travel: number) {
  return Math.max(0, Math.min(1, offset / Math.max(1, travel)))
}

export function NodeHistoryToolbar({ children }: { children: ReactNode }) {
  const [position, setPosition] = useState(loadPosition)
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null)
  const bar = useRef<HTMLElement>(null)

  function move(event: PointerEvent) {
    const start = drag.current
    const el = bar.current
    if (!start || start.id !== event.pointerId || !el?.parentElement) return
    const area = el.parentElement.getBoundingClientRect()
    const next = {
      x: fraction(event.clientX - start.dx - area.left, area.width - el.offsetWidth),
      y: fraction(event.clientY - start.dy - area.top, area.height - el.offsetHeight),
    }
    setPosition(next)
    return next
  }

  function save(next: Position | null) {
    setPosition(next)
    try {
      if (next) localStorage.setItem(key, JSON.stringify(next))
      else localStorage.removeItem(key)
    } catch { /* Dragging still works without browser storage. */ }
  }

  return (
    <div className="node-history-area">
      <nav ref={bar} className="node-history" aria-label="Node history" style={position ? {
        left: `${position.x * 100}%`, top: `${position.y * 100}%`, right: 'auto',
        transform: `translate(${-position.x * 100}%, ${-position.y * 100}%)`,
      } : undefined}>
        <div className="node-history-grip" title="Drag to move · Double-click to reset"
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || !bar.current) return
            event.stopPropagation()
            const rect = bar.current.getBoundingClientRect()
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { id: event.pointerId, dx: event.clientX - rect.left, dy: event.clientY - rect.top }
          }}
          onPointerMove={move}
          onPointerUp={event => {
            const next = move(event)
            if (next) save(next)
          }}
          onLostPointerCapture={event => {
            if (drag.current?.id === event.pointerId) drag.current = null
          }}
          onDoubleClick={() => save(null)}
        />
        {children}
      </nav>
    </div>
  )
}
