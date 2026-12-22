import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type {
  ExternalModelSummary,
  ModelSelectionResponse,
  ModelSettingsResponse,
} from '../../shared/types'
import { CheckIcon } from './Icons'
import '../models.css'

interface ModelSectionProps {
  provider: string
  model: string
}

function mergeModelOptions(
  settings: ModelSettingsResponse,
  activeModel: string,
  activeProvider: string,
): ExternalModelSummary[] {
  const options: ExternalModelSummary[] = [...(settings.models ?? [])]
  for (const preset of settings.presets ?? []) {
    if (!options.some((item) => item.id === preset.model)) {
      options.push({ id: preset.model, provider: preset.provider, name: preset.model })
    }
  }
  if (activeModel && !options.some((item) => item.id === activeModel)) {
    options.push({ id: activeModel, provider: activeProvider, name: activeModel })
  }
  return options
}

function formatContextWindow(tokens?: number): string {
  if (!tokens || tokens <= 0) return ''
  if (tokens >= 1_000_000) {
    return `${Number((tokens / 1_000_000).toFixed(1))}M`
  }
  return `${Math.round(tokens / 1000)}k`
}

function optionKey(option: ExternalModelSummary): string {
  return `${option.provider}:${option.id}`
}

/**
 * Cohub model switcher inside the Runtime popover: one-click Daily / Fast
 * presets plus a custom paper-styled model index for every model reported by
 * the bridge.
 */
export function ModelSection({ provider, model }: ModelSectionProps) {
  const [settings, setSettings] = useState<ModelSettingsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPlacement, setMenuPlacement] = useState<'up' | 'down'>('down')
  const [highlightIndex, setHighlightIndex] = useState(-1)
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])

  const load = useCallback(() => {
    const controller = new AbortController()
    setLoading(true)
    fetch('/api/models', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not load models (HTTP ${response.status}).`)
        return (await response.json()) as ModelSettingsResponse
      })
      .then((payload) => {
        setSettings(payload)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (cause instanceof Error && cause.name === 'AbortError') return
        setError(cause instanceof Error ? cause.message : 'Could not load models.')
      })
      .finally(() => setLoading(false))
    return () => controller.abort()
  }, [])

  useEffect(() => load(), [load])

  // Keep local state in sync with runtime updates from SSE/POST responses.
  useEffect(() => {
    setSettings((previous) =>
      previous && (previous.provider !== provider || previous.model !== model)
        ? { ...previous, provider, model }
        : previous,
    )
  }, [provider, model])

  const choose = useCallback(
    async (payload: { preset?: string; model?: string; provider?: string }, key: string) => {
      if (saving) return
      setSaving(key)
      setError(null)
      try {
        const response = await fetch('/api/models', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null
          throw new Error(body?.error ?? `Could not switch model (HTTP ${response.status}).`)
        }
        const body = (await response.json()) as ModelSelectionResponse
        setSettings((previous) =>
          previous ? { ...previous, provider: body.provider, model: body.model } : previous,
        )
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not switch model.')
      } finally {
        setSaving(null)
      }
    },
    [saving],
  )

  const activeProvider = settings?.provider ?? provider
  const activeModel = settings?.model ?? model
  const supported = settings?.supported ?? false
  const options = useMemo(
    () => (settings ? mergeModelOptions(settings, activeModel, activeProvider) : []),
    [activeModel, activeProvider, settings],
  )
  const currentOption =
    options.find(
      (option) => option.id === activeModel && option.provider === activeProvider,
    ) ?? options.find((option) => option.id === activeModel)

  const openMenu = useCallback(() => {
    const selected = options.findIndex(
      (option) => option.id === activeModel && option.provider === activeProvider,
    )
    const fallback = options.findIndex((option) => option.id === activeModel)
    setHighlightIndex(Math.max(0, selected >= 0 ? selected : fallback))
    // Open toward whichever side of the Runtime card has room for the index.
    const trigger = triggerRef.current
    if (trigger) {
      const rect = trigger.getBoundingClientRect()
      const card = trigger.closest('.runtime-card')?.getBoundingClientRect()
      const down = (card?.bottom ?? window.innerHeight) - rect.bottom
      const up = rect.top - (card?.top ?? 0)
      setMenuPlacement(down < 300 && up > down ? 'up' : 'down')
    }
    setMenuOpen(true)
  }, [activeModel, activeProvider, options])

  const closeMenu = useCallback((restoreFocus = false) => {
    setMenuOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }, [])

  // Close the dropdown on any pointer press outside its root.
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [menuOpen])

  // A resize can make an anchored dropdown overflow the popover; close it.
  useEffect(() => {
    if (!menuOpen) return
    const onResize = () => setMenuOpen(false)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [menuOpen])

  // Focus the highlighted option as keyboard navigation moves through the index.
  useEffect(() => {
    if (!menuOpen || highlightIndex < 0) return
    const option = optionRefs.current[highlightIndex]
    if (option) option.focus()
  }, [highlightIndex, menuOpen])

  const pickOption = useCallback(
    (option: ExternalModelSummary, index: number) => {
      setHighlightIndex(index)
      closeMenu(true)
      if (option.id === activeModel && option.provider === activeProvider) return
      void choose({ model: option.id, provider: option.provider }, optionKey(option))
    },
    [activeModel, activeProvider, choose, closeMenu],
  )

  const moveHighlight = useCallback(
    (delta: number) => {
      if (options.length === 0) return
      setHighlightIndex((previous) => {
        const next = previous < 0 ? 0 : previous + delta
        return (next + options.length) % options.length
      })
    },
    [options.length],
  )

  const contextLabel = formatContextWindow(currentOption?.contextWindow)

  return (
    <section className="runtime-models" aria-label="Model selection">
      <div className="runtime-models__head">
        <div>
          <div className="eyebrow">MODEL</div>
          <p className="runtime-models__hint">Applies from the next task</p>
        </div>
        <button
          type="button"
          className="runtime-models__refresh"
          onClick={() => void load()}
          disabled={loading || Boolean(saving)}
        >
          {loading ? '…' : 'Refresh'}
        </button>
      </div>

      {settings && !supported ? (
        <p className="runtime-models__unsupported">
          Model switching is available with the live Cohub bridge.
        </p>
      ) : loading && !settings ? (
        <p className="runtime-models__status">Reading models…</p>
      ) : settings ? (
        <>
          <div className="model-presets" role="group" aria-label="Quick model presets">
            {settings.presets.map((preset) => {
              const active = activeModel === preset.model
              const busy = saving === preset.id
              return (
                <button
                  key={preset.id}
                  type="button"
                  className={`model-preset${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  disabled={Boolean(saving)}
                  onClick={() => void choose({ preset: preset.id }, preset.id)}
                  title={active ? `${preset.label} is active` : `Switch to ${preset.label} · ${preset.model}`}
                >
                  <span className="model-preset__top">
                    <span className="model-preset__label">{preset.label}</span>
                    {busy ? (
                      <span className="model-preset__state">Switching…</span>
                    ) : active ? (
                      <span className="model-preset__state">Active</span>
                    ) : null}
                  </span>
                  <span className="model-preset__model">{preset.model}</span>
                  <span className="model-preset__hint">{preset.hint}</span>
                </button>
              )
            })}
          </div>

          <div className={`model-picker${menuOpen ? ' is-open' : ''}`} ref={rootRef}>
            <div className="model-picker__caption">
              <span className="model-picker__label">All models</span>
              <span className="model-picker__count">{options.length} available</span>
            </div>
            <button
              ref={triggerRef}
              type="button"
              className={`model-picker__trigger${menuOpen ? ' is-open' : ''}${
                saving ? ' is-busy' : ''
              }`}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
              aria-controls={menuOpen ? listId : undefined}
              disabled={Boolean(saving)}
              onClick={() => {
                if (menuOpen) {
                  closeMenu()
                } else {
                  openMenu()
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  if (!menuOpen) openMenu()
                  else moveHighlight(event.key === 'ArrowDown' ? 1 : -1)
                }
              }}
            >
              <span className="model-picker__glyph-wrap" aria-hidden="true">
                <svg
                  className="model-picker__glyph"
                  width="15"
                  height="15"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M8 1.9 13.4 5 8 8.1 2.6 5 8 1.9Z" />
                  <path d="M2.6 8.1 8 11.2l5.4-3.1" />
                  <path d="M2.6 11.1 8 14.2l5.4-3.1" />
                </svg>
              </span>
              <span className="model-picker__value">
                <span className="model-picker__value-name">{activeModel || '—'}</span>
                <span className="model-picker__value-meta">
                  {saving
                    ? 'Switching model…'
                    : [activeProvider, contextLabel ? `${contextLabel} context` : '']
                        .filter(Boolean)
                        .join(' · ')}
                </span>
              </span>
              <span className="model-picker__chevron" aria-hidden="true">
                <svg
                  width="11"
                  height="11"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="m5 7.5 5 5 5-5" />
                </svg>
              </span>
            </button>

            {menuOpen && (
              <div
                className={`model-picker__menu${menuPlacement === 'up' ? ' is-up' : ''}`}
                id={listId}
                role="listbox"
                aria-label="Choose a model"
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    closeMenu(true)
                  }
                }}
              >
                <div className="model-picker__menu-head" aria-hidden="true">
                  <span>Model index</span>
                  <span>{String(options.length).padStart(2, '0')}</span>
                </div>
                <div className="model-picker__list">
                  {options.map((option, index) => {
                    const isActive =
                      option.id === activeModel && option.provider === activeProvider
                    const context = formatContextWindow(option.contextWindow)
                    return (
                      <button
                        key={optionKey(option)}
                        ref={(node) => {
                          optionRefs.current[index] = node
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        tabIndex={highlightIndex === index ? 0 : -1}
                        className={`model-picker__option${isActive ? ' is-active' : ''}`}
                        onClick={() => pickOption(option, index)}
                        onKeyDown={(event) => {
                          if (event.key === 'ArrowDown') {
                            event.preventDefault()
                            moveHighlight(1)
                          } else if (event.key === 'ArrowUp') {
                            event.preventDefault()
                            moveHighlight(-1)
                          } else if (event.key === 'Home') {
                            event.preventDefault()
                            setHighlightIndex(0)
                          } else if (event.key === 'End') {
                            event.preventDefault()
                            setHighlightIndex(options.length - 1)
                          } else if (event.key === 'Tab') {
                            closeMenu()
                          }
                        }}
                      >
                        <span className="model-picker__index" aria-hidden="true">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <span className="model-picker__option-main">
                          <span className="model-picker__option-name">{option.id}</span>
                          <span className="model-picker__option-meta">
                            <span>{option.provider}</span>
                            {context && (
                              <>
                                <span className="model-picker__dot" aria-hidden="true">
                                  ·
                                </span>
                                <span>{context} context</span>
                              </>
                            )}
                          </span>
                        </span>
                        {isActive && (
                          <span className="model-picker__check" aria-hidden="true">
                            <CheckIcon size={11} />
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
                <div className="model-picker__menu-foot">
                  <span className="model-picker__foot-mark" aria-hidden="true" />
                  Applies from the next task
                </div>
              </div>
            )}
          </div>
        </>
      ) : null}

      {error && <p className="runtime-models__error">{error}</p>}
    </section>
  )
}
