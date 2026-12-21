import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import type { SessionRecord, TaskNode } from '../../shared/types'
import { isActiveStatus } from '../lib/format'
import { parseCohubChatLink } from '../lib/cohub'
import { useKeyboardInset } from '../hooks/useKeyboardViewport'
import { ArrowUpIcon, PlusIcon } from './Icons'

type PromptMode = 'inherit' | 'new'
type Mode = PromptMode | 'note'

interface ComposerProps {
  activeSession: SessionRecord | undefined
  activeNodes: TaskNode[]
  onCreate: (prompt: string, mode: PromptMode) => Promise<boolean>
  onCreateNote: (content: string) => Promise<boolean>
  onImportChat: (link: string) => void
}

/**
 * The visual grammar stays quiet until you engage it: a compact prompt pill
 * expands into context controls only while the composer has focus.
 */
export function Composer({ activeSession, activeNodes, onCreate, onCreateNote, onImportChat }: ComposerProps) {
  const [value, setValue] = useState('')
  const [mode, setMode] = useState<Mode>(activeSession ? 'inherit' : 'new')
  const [focused, setFocused] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const skipBlurRef = useRef(false)
  const keyboardInset = useKeyboardInset()

  const busy = activeNodes.some((node) => isActiveStatus(node.status))
  // Imported trees start empty but already own a forked chat, so their first
  // task can continue in that chat right away.
  const canInherit = Boolean(activeSession)
  const expanded = focused || value.trim().length > 0
  const effectiveMode: Mode =
    mode === 'note' && !activeSession
      ? 'new'
      : mode === 'inherit' && !activeSession
        ? 'new'
        : mode
  const canSubmit =
    value.trim().length > 0 &&
    !submitting &&
    (effectiveMode === 'note'
      ? Boolean(activeSession)
      : !(effectiveMode === 'inherit' && !canInherit))

  useEffect(() => {
    setMode(activeSession ? 'inherit' : 'new')
  }, [activeSession?.id])

  useEffect(() => {
    const node = textareaRef.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 148)}px`
  }, [value, expanded])

  const placeholder = (() => {
    if (effectiveMode === 'note') {
      if (busy)
        return `Add a note — runs in a parallel inherited session if needed…`
      return `Add a note for the agent to read in “${activeSession?.title ?? 'this tree'}”…`
    }
    if (effectiveMode === 'inherit' && busy && activeSession)
      return `Continue “${activeSession.title}” — inherits context in a parallel session…`
    if (effectiveMode === 'inherit' && activeSession)
      return `Continue in “${activeSession.title}”…`
    return 'Give Magic Hand a new task…'
  })()

  const submit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    const ok =
      effectiveMode === 'note'
        ? await onCreateNote(value)
        : await onCreate(value, effectiveMode)
    setSubmitting(false)
    if (!ok) return
    skipBlurRef.current = true
    setValue('')
    setFocused(false)
    const form = textareaRef.current?.closest('form')
    const active = document.activeElement
    if (form && active instanceof HTMLElement && form.contains(active)) active.blur()
    window.setTimeout(() => {
      skipBlurRef.current = false
    }, 0)
    if (effectiveMode !== 'inherit') setMode('inherit')
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submit()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
    }
  }

  // Pasting a Cohub chat URL into the composer opens the prefilled import
  // confirmation instead of adding the URL as task text.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const text = event.clipboardData.getData('text/plain')
    if (!text || !/cohub\.live\//i.test(text)) return
    const match = text.match(/(?:https?:\/\/)?(?:www\.)?cohub\.live\/\S+/i)
    const candidate = (match?.[0] ?? text.trim()).replace(/[)\].,;]+$/, '')
    if (!parseCohubChatLink(candidate)) return
    event.preventDefault()
    onImportChat(candidate)
  }

  const focusInput = () => {
    textareaRef.current?.focus()
  }

  const switchToNewTree = () => {
    setMode('new')
    focusInput()
  }

  const toggleCompactMode = () => {
    if (!activeSession) return
    if (mode === 'note') {
      setMode(canInherit ? 'inherit' : 'new')
    } else if (mode === 'inherit') {
      setMode('new')
    } else if (canInherit) {
      setMode('inherit')
    }
    focusInput()
  }

  return (
    <div
      className="composer-wrap"
      style={{ '--keyboard-inset': `${keyboardInset}px` } as CSSProperties}
    >
      <form
        className={`composer ${expanded ? 'is-expanded' : ''}`}
        onSubmit={onSubmit}
        onFocusCapture={() => setFocused(true)}
        onBlurCapture={(event) => {
          if (skipBlurRef.current) {
            skipBlurRef.current = false
            setFocused(false)
            return
          }
          const next = event.relatedTarget as Node | null
          if (!next || !event.currentTarget.contains(next)) {
            setFocused(Boolean(value.trim()))
          }
        }}
      >
        <div className="composer__row">
          <button
            type="button"
            className="composer__plus"
            onClick={switchToNewTree}
            aria-label="Start a new tree"
            title="Start a new tree"
          >
            <PlusIcon size={17} />
          </button>
          <textarea
            ref={textareaRef}
            id="composer-input"
            className="composer__input"
            rows={1}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            placeholder={placeholder}
            aria-label={effectiveMode === 'note' ? 'Note' : 'Prompt'}
            spellCheck={false}
            maxLength={24000}
          />
          <button
            type="button"
            className={`mode-chip ${
              effectiveMode === 'inherit' && !canInherit ? 'is-unavailable' : ''
            }`}
            onClick={toggleCompactMode}
            aria-label={
              effectiveMode === 'note'
                ? canInherit
                  ? `Note for the agent; switch to continuing ${activeSession?.title ?? 'the current tree'}`
                  : 'Note for the agent; switch to a new tree'
                : effectiveMode === 'inherit'
                  ? `Continue in ${activeSession?.title ?? 'current tree'}; switch to a new tree`
                  : canInherit
                    ? `New tree; switch to continuing ${activeSession?.title ?? 'the current tree'}`
                    : 'New tree'
            }
            title={
              effectiveMode === 'note'
                ? canInherit
                  ? 'Adds a human note; click to continue the current tree'
                  : 'Adds a human note; click to start a new tree'
                : effectiveMode === 'inherit'
                  ? 'Click to switch to a new tree'
                  : canInherit
                    ? 'Click to continue the current tree'
                    : 'Creates a new DSH session'
            }
          >
            {effectiveMode === 'note' ? (
              <>
                <span className="mode-chip__mark" aria-hidden="true">✎</span>
                <span className="mode-chip__label">Note</span>
              </>
            ) : effectiveMode === 'inherit' && activeSession ? (
              <>
                <span className="mode-chip__arrow">↳</span>
                <span className="mode-chip__label">{activeSession.title}</span>
              </>
            ) : (
              <>
                <span className="mode-chip__mark" aria-hidden="true">✳</span>
                <span className="mode-chip__label">New tree</span>
              </>
            )}
          </button>
          <button
            type="submit"
            className={`composer__send ${submitting ? 'is-loading' : ''}`}
            disabled={!canSubmit}
            aria-label={effectiveMode === 'note' ? 'Send note to agent' : 'Send task'}
          >
            <ArrowUpIcon size={17} />
          </button>
        </div>

        <div className="composer__controls-wrap">
          <div className="composer__controls">
            <div className="mode-tabs" role="group" aria-label="Task context">
              <button
                type="button"
                className={`mode-tab ${effectiveMode === 'inherit' ? 'is-active' : ''}`}
                aria-pressed={effectiveMode === 'inherit'}
                disabled={!canInherit}
                onClick={() => {
                  setMode('inherit')
                  focusInput()
                }}
                title={
                  canInherit
                    ? busy
                      ? `Inherit ${activeSession?.title ?? 'this tree'}; the agent may run it in a parallel inherited session`
                      : `Inherit ${activeSession?.title ?? 'this tree'}`
                    : 'Start a tree first'
                }
              >
                <span className="mode-tab__title">Continue</span>
                <span className="mode-tab__sub">
                  {activeSession ? activeSession.title : 'No tree'}
                </span>
              </button>
              <button
                type="button"
                className={`mode-tab ${effectiveMode === 'new' ? 'is-active' : ''}`}
                aria-pressed={effectiveMode === 'new'}
                onClick={() => {
                  setMode('new')
                  focusInput()
                }}
              >
                <span className="mode-tab__title">New tree</span>
                <span className="mode-tab__sub">Fresh context</span>
              </button>
              <button
                type="button"
                className={`mode-tab ${effectiveMode === 'note' ? 'is-active' : ''}`}
                aria-pressed={effectiveMode === 'note'}
                disabled={!activeSession}
                onClick={() => {
                  setMode('note')
                  focusInput()
                }}
                title={
                  activeSession
                    ? 'Insert a human node; the agent reads it and may respond'
                    : 'Select a tree first'
                }
              >
                <span className="mode-tab__title">Note</span>
                <span className="mode-tab__sub">Agent reads it</span>
              </button>
            </div>
            <div className="composer__hint">
              {effectiveMode === 'note' ? (
                busy ? (
                  'The agent reads this note in an inherited parallel session'
                ) : (
                  'The agent will read this node and decide whether to act'
                )
              ) : effectiveMode === 'inherit' && activeSession ? (
                busy ? (
                  'Tree is busy — runs in an inherited session when needed · ⇧↵ newline'
                ) : (
                  <>Inherits the DSH session from “{activeSession.title}”</>
                )
              ) : (
                'Starts an independent DSH session at the forest root'
              )}
            </div>
            <div className="composer__keys" aria-hidden="true">
              <span>↵</span> send
            </div>
          </div>
        </div>
      </form>
    </div>
  )
}
