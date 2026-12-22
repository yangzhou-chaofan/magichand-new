import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BROWSER_TIME_ZONE, browserTimeZone, listFilterTimeZones } from '../lib/node-filter'
import '../models.css'

function label(zone: string) {
  return zone === BROWSER_TIME_ZONE ? `Browser default (${browserTimeZone()})` : zone
}

function normalize(text: string) {
  return text.toLowerCase().replace(/[_/\s]+/g, ' ').trim()
}

interface Props {
  value: string
  resolved: string
  onChange: (zone: string) => void
}

export function TimeZonePicker({ value, resolved, onChange }: Props) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [placement, setPlacement] = useState({ up: false, height: 300 })
  const zones = useMemo(() => {
    const supported = listFilterTimeZones()
    const extra = value !== BROWSER_TIME_ZONE && !supported.includes(value) ? [value] : []
    return [BROWSER_TIME_ZONE, ...extra, ...supported]
  }, [value])
  const matches = useMemo(() => {
    const term = normalize(query)
    return term ? zones.filter(zone => normalize(label(zone)).includes(term)) : zones
  }, [zones, query])

  function show() {
    setQuery('')
    setIndex(zones.indexOf(value))
    setOpen(true)
  }

  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  function pick(zone: string) {
    close()
    if (zone !== value) onChange(zone)
  }

  useLayoutEffect(() => {
    const button = trigger.current
    if (!open || !button) return
    const card = button.closest('.runtime-card')
    const viewport = window.visualViewport
    function position() {
      const bounds = card?.getBoundingClientRect()
      const rect = button!.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      const above = rect.top - Math.max(top, bounds?.top ?? 0)
      const bottom = top + (viewport?.height ?? window.innerHeight)
      const below = Math.min(bottom, bounds?.bottom ?? bottom) - rect.bottom
      setPlacement({ up: above > below, height: Math.max(0, Math.max(above, below) - 12) })
    }
    position()
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    card?.addEventListener('scroll', position)
    return () => {
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
      card?.removeEventListener('scroll', position)
    }
  }, [open])

  useLayoutEffect(() => {
    if (open) document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: 'nearest' })
  }, [id, index, open, query, placement.height])

  return (
    <div className={`model-picker${open ? ' is-open' : ''}`}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (open && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          const count = matches.length
          if (!open) show()
          else if (count) setIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count)
        }
      }}>
      <button type="button" ref={trigger} aria-haspopup="listbox" aria-expanded={open}
        aria-controls={open ? id : undefined} aria-label={`Time zone for time filters: ${label(value)}`}
        className={`model-picker__trigger${open ? ' is-open' : ''}`}
        onClick={() => open ? close() : show()}>
        <span className="model-picker__value">
          <span className="model-picker__value-name">{resolved}</span>
          {value === BROWSER_TIME_ZONE && <span className="model-picker__value-meta">Browser default</span>}
        </span>
        <span className="model-picker__chevron" aria-hidden="true">⌄</span>
      </button>
      {open && (
        <div className={`model-picker__menu${placement.up ? ' is-up' : ''}`} style={{ maxHeight: placement.height }}>
          <input autoFocus role="combobox" aria-label="Search time zones" aria-expanded="true"
            aria-controls={id} aria-autocomplete="list" autoComplete="off" spellCheck={false}
            aria-activedescendant={matches.length ? `${id}-${index}` : undefined}
            placeholder="Search city or region…" value={query}
            onChange={event => { setQuery(event.target.value); setIndex(0) }}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (matches[index]) pick(matches[index])
              }
            }} />
          <div className="model-picker__list" id={id} role="listbox" aria-label="Time zones">
            {matches.map((zone, i) => (
              <div key={zone} id={`${id}-${i}`} role="option" aria-selected={zone === value}
                data-highlighted={i === index}
                className={`model-picker__option${zone === value ? ' is-active' : ''}`}
                onMouseDown={event => event.preventDefault()} onClick={() => pick(zone)}>
                <span className="model-picker__option-name">{label(zone)}</span>
                {zone === value && <span aria-hidden="true">✓</span>}
              </div>
            ))}
          </div>
          {!matches.length && <div className="model-picker__menu-foot" role="status">No matching time zones</div>}
        </div>
      )}
    </div>
  )
}
