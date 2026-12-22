import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import type { ReferenceFile, SessionRecord, TaskNode } from '../../shared/types'
import { isActiveStatus } from '../lib/format'
import { parseCohubChatLink } from '../lib/cohub'
import { useKeyboardInset } from '../hooks/useKeyboardViewport'
import { ArrowUpIcon, CloseIcon, PaperclipIcon, PlusIcon } from './Icons'

type PromptMode = 'inherit' | 'new'
type Mode = PromptMode | 'note'

interface ComposerProps {
  activeSession: SessionRecord | undefined
  activeNodes: TaskNode[]
  onCreate: (prompt: string, mode: PromptMode, references?: ReferenceFile[]) => Promise<boolean>
  onCreateNote: (content: string, references?: ReferenceFile[]) => Promise<boolean>
  onCreateEmptyTree: () => Promise<boolean>
  onImportChat: (link: string) => void
  onUploadReference: (file: File) => Promise<ReferenceFile>
  onOpenReference: (reference: ReferenceFile) => void
}

/**
 * The visual grammar stays quiet until you engage it: a compact prompt pill
 * expands into context controls only while the composer has focus.
 */
export function Composer({
  activeSession,
  activeNodes,
  onCreate,
  onCreateNote,
  onCreateEmptyTree,
  onImportChat,
  onUploadReference,
  onOpenReference,
}: ComposerProps) {
  const [value, setValue] = useState('')
  const [mode, setMode] = useState<Mode>(activeSession ? 'inherit' : 'new')
  const [focused, setFocused] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [references, setReferences] = useState<ReferenceFile[]>([])
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [attachError, setAttachError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const skipBlurRef = useRef(false)
  const keyboardInset = useKeyboardInset()

  const busy = activeNodes.some((node) => isActiveStatus(node.status))
  // Imported trees start empty but already own a forked chat, so their first
  // task can continue in that chat right away.
  const canInherit = Boolean(activeSession)
  const expanded =
    focused || value.trim().length > 0 || references.length > 0 || uploading || dragging
  const effectiveMode: Mode =
    mode === 'note' && !activeSession
      ? 'new'
      : mode === 'inherit' && !activeSession
        ? 'new'
        : mode
  const canSubmit =
    value.trim().length > 0 &&
    !submitting &&
    !uploading &&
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
    if (effectiveMode === 'inherit' && activeSession && activeNodes.length === 0)
      return `Start “${activeSession.title}” with its first task…`
    if (effectiveMode === 'inherit' && busy && activeSession)
      return `Continue “${activeSession.title}” — inherits context in a parallel session…`
    if (effectiveMode === 'inherit' && activeSession)
      return `Continue in “${activeSession.title}”…`
    return 'Give Magic Hand a new task…'
  })()
  const placeholderKey = [
    effectiveMode,
    busy ? 'busy' : 'idle',
    activeNodes.length === 0 ? 'empty' : 'nodes',
    activeSession?.id ?? 'none',
    activeSession?.title ?? '',
  ].join(':')
  const hint: { key: string; content: ReactNode } = (() => {
    if (effectiveMode === 'note') {
      return busy
        ? { key: 'note-busy', content: 'The agent reads this note in an inherited parallel session' }
        : { key: 'note-idle', content: 'The agent will read this node and decide whether to act' }
    }
    if (effectiveMode === 'inherit' && activeSession) {
      if (activeNodes.length === 0) {
        return {
          key: `inherit-empty:${activeSession.id}:${activeSession.title}`,
          content: 'Empty tree — the first task becomes its root',
        }
      }
      if (busy) {
        return {
          key: `inherit-busy:${activeSession.id}`,
          content: 'Tree is busy — runs in an inherited session when needed · ⇧↵ newline',
        }
      }
      return {
        key: `inherit-idle:${activeSession.id}:${activeSession.title}`,
        content: <>Inherits the DSH session from “{activeSession.title}”</>,
      }
    }
    return { key: 'new-tree', content: 'Starts an independent DSH session at the forest root' }
  })()

  const submit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    const ok =
      effectiveMode === 'note'
        ? await onCreateNote(value, references)
        : await onCreate(value, effectiveMode, references)
    setSubmitting(false)
    if (!ok) return
    skipBlurRef.current = true
    setValue('')
    setFocused(false)
    setReferences([])
    setAttachError(null)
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

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return
    setAttachError(null)
    const remaining = Math.max(0, 10 - references.length)
    if (remaining === 0) {
      setAttachError('Up to 10 reference files per task.')
      return
    }
    if (files.length > remaining) {
      setAttachError(`Only ${remaining} more reference file${remaining === 1 ? '' : 's'} allowed.`)
    }
    setUploading(true)
    try {
      for (const file of files.slice(0, remaining)) {
        if (file.size === 0) {
          setAttachError(`${file.name || 'That file'} is empty.`)
          continue
        }
        if (file.size > 25 * 1024 * 1024) {
          setAttachError(`${file.name || 'That file'} is larger than 25 MB.`)
          continue
        }
        const uploaded = await onUploadReference(file)
        setReferences((current) =>
          current.length >= 10 || current.some((ref) => ref.path === uploaded.path)
            ? current
            : [...current, uploaded],
        )
      }
    } catch {
      // The upload wrapper already surfaces the error toast.
    } finally {
      setUploading(false)
    }
  }

  const removeReference = (id: string) => {
    setReferences((current) => current.filter((ref) => ref.id !== id))
  }

  // Pasting a Cohub chat URL into the composer opens the prefilled import
  // confirmation instead of adding the URL as task text. Pasted files become
  // reference attachments.
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files ?? [])
    if (files.length > 0) {
      event.preventDefault()
      void addFiles(files)
      return
    }
    const text = event.clipboardData.getData('text/plain')
    if (!text || !/cohub\.live\//i.test(text)) return
    const match = text.match(/(?:https?:\/\/)?(?:www\.)?cohub\.live\/\S+/i)
    const candidate = (match?.[0] ?? text.trim()).replace(/[)\].,;]+$/, '')
    if (!parseCohubChatLink(candidate)) return
    event.preventDefault()
    onImportChat(candidate)
  }

  const onDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (!Array.from(event.dataTransfer.types).includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    setDragging(true)
  }

  const onDragLeave = (event: DragEvent<HTMLFormElement>) => {
    const next = event.relatedTarget as Node | null
    if (!next || !event.currentTarget.contains(next)) setDragging(false)
  }

  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    const files = Array.from(event.dataTransfer.files ?? [])
    if (files.length === 0) return
    event.preventDefault()
    setDragging(false)
    void addFiles(files)
  }

  const focusInput = () => {
    textareaRef.current?.focus()
  }

  const startEmptyTree = async () => {
    const ok = await onCreateEmptyTree()
    if (ok) focusInput()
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
        className={`composer ${expanded ? 'is-expanded' : ''}${
          dragging ? ' is-dragging' : ''
        }`}
        onSubmit={onSubmit}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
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
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            void addFiles(files)
          }}
        />
        {(references.length > 0 || uploading || attachError) && (
          <div className="composer__refs" aria-label="Reference files">
            {references.map((ref) => (
              <span key={ref.id} className="composer-ref" title={ref.path}>
                <button
                  type="button"
                  className="composer-ref__open"
                  onClick={() => onOpenReference(ref)}
                >
                  <PaperclipIcon size={11} />
                  <span className="composer-ref__name">{ref.name}</span>
                </button>
                <button
                  type="button"
                  className="composer-ref__remove"
                  aria-label={`Remove reference ${ref.name}`}
                  title="Remove reference"
                  onClick={() => removeReference(ref.id)}
                >
                  <CloseIcon size={11} />
                </button>
              </span>
            ))}
            {uploading && <span className="composer-ref composer-ref--status">Uploading…</span>}
            {attachError && (
              <span className="composer__attach-error" role="alert">
                {attachError}
              </span>
            )}
          </div>
        )}
        <div className="composer__row">
          <button
            type="button"
            className="composer__plus"
            onClick={() => void startEmptyTree()}
            aria-label="Create an empty new tree"
            title="Create an empty new tree (no task runs)"
          >
            <PlusIcon size={17} />
          </button>
          <button
            type="button"
            className="composer__attach"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            aria-label="Upload reference files"
            title={
              dragging
                ? 'Drop reference files here'
                : 'Upload reference files (images, PDFs, HTML, docs…)'
            }
          >
            <PaperclipIcon size={16} />
          </button>
          <div className="composer__input-wrap">
            <textarea
              ref={textareaRef}
              id="composer-input"
              className="composer__input"
              rows={1}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              aria-label={effectiveMode === 'note' ? 'Note' : 'Prompt'}
              spellCheck={false}
              maxLength={24000}
            />
            <span
              key={placeholderKey}
              className={`composer__placeholder${value ? ' is-hidden' : ''}`}
              aria-hidden="true"
            >
              {placeholder}
            </span>
          </div>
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
              <span key={hint.key} className="composer__hint-text">
                {hint.content}
              </span>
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
