import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type {
  ExternalChatList,
  ExternalChatSummary,
  ImportSessionResponse,
  SessionRecord,
} from '../../shared/types'
import { useModalDismiss } from '../hooks/useModalDismiss'
import { parseCohubChatRef } from '../lib/cohub'
import { CloseIcon } from './Icons'
import '../cohub-import.css'

interface ImportChatDialogProps {
  onClose: () => void
  onImported: (session: SessionRecord) => void
  /** Prefilled Cohub link or chat id when opened by pasting into the composer. */
  initialQuery?: string
}

function formatWhen(value?: string | null): string {
  if (!value) return ''
  const time = new Date(value)
  if (Number.isNaN(time.getTime())) return ''
  return time.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * One-click import: pick a recent Cohub chat (or paste its link) and create a
 * new Magic Hand tree whose main chat is a safe fork of that conversation.
 */
export function ImportChatDialog({ onClose, onImported, initialQuery = '' }: ImportChatDialogProps) {
  const [sessions, setSessions] = useState<ExternalChatSummary[] | null>(null)
  const [supported, setSupported] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [query, setQuery] = useState(initialQuery)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const { closing, requestClose } = useModalDismiss(onClose)

  useEffect(() => {
    inputRef.current?.focus()
    // A pasted link already names the chat; the recent-chat list is optional
    // and should not block or fail a direct import.
    if (parseCohubChatRef(initialQuery)) {
      setSessions([])
      return
    }
    const controller = new AbortController()
    fetch('/api/cohub/sessions', { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not list chats (HTTP ${response.status}).`)
        return (await response.json()) as ExternalChatList
      })
      .then((list) => {
        if (controller.signal.aborted) return
        setSupported(list.supported)
        setSessions(list.sessions)
      })
      .catch((error) => {
        if (controller.signal.aborted) return
        setLoadError(error instanceof Error ? error.message : String(error))
        setSessions([])
      })
    return () => controller.abort()
  }, [initialQuery])

  const pastedRef = parseCohubChatRef(query)
  const trimmedQuery = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    const list = sessions ?? []
    if (!trimmedQuery || pastedRef) return list
    return list.filter(
      (chat) =>
        chat.title.toLowerCase().includes(trimmedQuery) || chat.id.toLowerCase().includes(trimmedQuery),
    )
  }, [pastedRef, sessions, trimmedQuery])

  const target = pastedRef || selectedId || ''
  const canSubmit = supported && Boolean(target) && !submitting

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const response = await fetch('/api/sessions/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat: target }),
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null
        throw new Error(body?.error ?? `Import failed (HTTP ${response.status}).`)
      }
      const reply = (await response.json()) as ImportSessionResponse
      onImported(reply.session)
      requestClose()
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : String(error))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className={`import-layer${closing ? ' is-closing' : ''}`}>
      <button
        type="button"
        className="import-catcher"
        aria-label="Close import dialog"
        onClick={() => {
          if (!submitting) requestClose()
        }}
      />
      <form
        className="import-card"
        role="dialog"
        aria-modal="true"
        aria-label="Create a tree from a Cohub chat"
        onSubmit={submit}
      >
        <header className="import-card__head">
          <div>
            <div className="eyebrow">FROM COHUB CHAT</div>
            <div className="import-card__title">Fork a chat into a new tree</div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={() => {
              if (!submitting) requestClose()
            }}
            aria-label="Close"
            disabled={submitting}
          >
            <CloseIcon size={16} />
          </button>
        </header>

        <p className="import-card__hint">
          The chat is forked from its latest completed turn into a new Cohub chat. The original
          chat is never modified.
        </p>

        <input
          ref={inputRef}
          className="import-card__input"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setSelectedId(null)
            setSubmitError(null)
          }}
          placeholder="Search chats or paste a Cohub session link (cohub.live/sessions/…)"
          aria-label="Search chats or paste a chat link"
          spellCheck={false}
          autoComplete="off"
        />

        {!supported ? (
          <div className="import-card__notice">
            Importing chats needs the live Cohub bridge. Start Magic Hand with the Cohub shim to
            enable it.
          </div>
        ) : loadError ? (
          <div className="import-card__error">{loadError}</div>
        ) : sessions === null ? (
          <div className="import-card__notice">Loading recent chats…</div>
        ) : pastedRef ? (
          <div className="import-card__notice">
            Chat id <code>{pastedRef}</code> will be forked into a new tree.
          </div>
        ) : filtered.length === 0 ? (
          <div className="import-card__notice">No matching Cohub chats in this Space.</div>
        ) : (
          <div className="import-card__list" role="listbox" aria-label="Recent Cohub chats">
            {filtered.map((chat) => {
              const active = chat.id === selectedId
              return (
                <button
                  key={chat.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={`import-chat${active ? ' is-active' : ''}`}
                  onClick={() => {
                    setSelectedId(chat.id)
                    setQuery(chat.title)
                    setSubmitError(null)
                  }}
                >
                  <span className="import-chat__title">{chat.title}</span>
                  <span className="import-chat__meta">
                    {chat.active && <span className="import-chat__live">active turn</span>}
                    {formatWhen(chat.updatedAt)}
                  </span>
                </button>
              )
            })}
          </div>
        )}

        {submitError && <div className="import-card__error">{submitError}</div>}

        <footer className="import-card__actions">
          <button
            type="button"
            className="import-button"
            onClick={() => {
              if (!submitting) requestClose()
            }}
            disabled={submitting}
          >
            Cancel
          </button>
          <button type="submit" className="import-button import-button--primary" disabled={!canSubmit}>
            {submitting ? 'Forking…' : 'Fork & create tree'}
          </button>
        </footer>
      </form>
    </div>
  )
}
