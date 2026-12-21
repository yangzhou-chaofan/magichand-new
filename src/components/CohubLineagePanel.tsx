import { useEffect, useMemo, useState } from 'react'
import type { SessionRecord, TaskNode, TaskStatus } from '../../shared/types'
import { stripMarkdown } from '../../shared/title'
import { statusDotClass, statusLabel } from '../lib/format'
import {
  COHUB_BRIDGE_LABELS,
  buildTreeLineage,
  cohubBridgeDot,
  fetchCohubIdentity,
  shortId,
  type CohubIdentity,
  type TreeLineageChat,
} from '../lib/cohub'
import { CopyIcon } from './Icons'
import '../cohub.css'

interface CohubLineageSectionProps {
  session: SessionRecord
  nodes: TaskNode[]
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return ''
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return iso
  return new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  try {
    document.execCommand('copy')
  } finally {
    area.remove()
  }
  return Promise.resolve()
}

function summarizeChatNodes(nodes: TaskNode[]): string {
  if (nodes.length === 0) return 'No nodes yet'
  const counts = new Map<TaskStatus, number>()
  for (const node of nodes) counts.set(node.status, (counts.get(node.status) ?? 0) + 1)
  const order: TaskStatus[] = ['running', 'queued', 'done', 'error', 'cancelled']
  return order
    .filter((status) => (counts.get(status) ?? 0) > 0)
    .map((status) => {
      const count = counts.get(status) ?? 0
      if (status === 'done') return count === nodes.length ? 'Done' : `${count} done`
      if (status === 'running') return `${count} working`
      if (status === 'queued') return `${count} queued`
      if (status === 'error') return `${count} failed`
      return `${count} stopped`
    })
    .join(' · ')
}

function chatStatus(chat: TreeLineageChat): TaskStatus | null {
  const active = chat.nodes.find((node) => node.status === 'running')
  if (active) return 'running'
  if (chat.nodes.some((node) => node.status === 'queued')) return 'queued'
  if (chat.nodes.some((node) => node.status === 'error')) return 'error'
  if (chat.nodes.length > 0) return 'done'
  return null
}

/**
 * Collapsible Cohub chat lineage for the selected tree, embedded in the
 * Runtime popover so the main canvas and top bar stay uncluttered.
 */
export function CohubLineageSection({ session, nodes }: CohubLineageSectionProps) {
  const [identity, setIdentity] = useState<CohubIdentity | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const treeSignature = useMemo(() => {
    const sessionNodes = nodes.filter((node) => node.sessionId === session.id)
    return `${session.dshSessionId}|${sessionNodes
      .map((node) => `${node.id}:${node.execDshSessionId ?? ''}:${node.status}`)
      .join(',')}`
  }, [nodes, session.id, session.dshSessionId])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    setLoading(true)
    fetchCohubIdentity(controller.signal)
      .then((next) => {
        if (cancelled) return
        setIdentity(next)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (cancelled || (cause instanceof Error && cause.name === 'AbortError')) return
        setError(cause instanceof Error ? cause.message : 'Cohub lineage is unavailable.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [refresh, treeSignature])

  const lineage = useMemo(
    () => (identity ? buildTreeLineage(session, nodes, identity) : null),
    [identity, nodes, session],
  )

  const copy = async (key: string, value: string) => {
    try {
      await copyToClipboard(value)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 1600)
    } catch {
      setCopiedKey(null)
    }
  }

  const idRow = (
    chatKey: string,
    label: string,
    value: string | null | undefined,
    fallback: string,
  ) => (
    <div className="cohub-id-row">
      <span className="cohub-id-row__label">{label}</span>
      {value ? (
        <span className="cohub-id-row__value">
          <code title={value}>{shortId(value)}</code>
          <button
            type="button"
            className="cohub-copy"
            onClick={() => void copy(`${chatKey}:${label}`, value)}
            aria-label={`Copy ${label}`}
            title={value}
          >
            <CopyIcon size={11} />
            <span>{copiedKey === `${chatKey}:${label}` ? 'Copied' : 'Copy'}</span>
          </button>
        </span>
      ) : (
        <span className="cohub-id-row__missing">{fallback}</span>
      )}
    </div>
  )

  const renderChat = (chat: TreeLineageChat) => {
    const isMain = chat.role === 'main'
    const status = chatStatus(chat)
    const entry = chat.entry
    const originLabel = entry?.forkedFrom
      ? chat.origin === 'main'
        ? 'main chat'
        : chat.origin === 'fork'
          ? 'branch chat'
          : 'unrecorded parent'
      : null
    return (
      <article key={chat.dshSessionId} className={`cohub-chat ${isMain ? 'is-main' : 'is-fork'}`}>
        <div className="cohub-chat__head">
          <div className="cohub-chat__title">
            <span className={`cohub-role ${isMain ? 'is-main' : 'is-fork'}`}>
              {isMain ? 'MAIN' : 'FORK'}
            </span>
            <strong title={chat.displayTitle}>{stripMarkdown(chat.displayTitle)}</strong>
          </div>
          <span className="cohub-chat__status">
            {status && <span className={`status-dot ${statusDotClass(status)}`} aria-hidden="true" />}
            {summarizeChatNodes(chat.nodes)}
          </span>
        </div>

        <div className="cohub-chat__ids">
          {idRow(chat.dshSessionId, 'DSH session', chat.dshSessionId, 'No session')}
          {idRow(
            chat.dshSessionId,
            'Cohub chat',
            entry?.cohubId,
            identity?.bridge === 'connected' ? 'Not mapped yet' : 'Bridge not active',
          )}
          {entry?.forkedFrom && (
            <div className="cohub-id-row">
              <span className="cohub-id-row__label">Forked from</span>
              <span className="cohub-id-row__value">
                <span className="cohub-origin">{originLabel}</span>
                <code title={entry.forkedFrom.cohubId}>{shortId(entry.forkedFrom.cohubId)}</code>
                {entry.forkedFrom.turnId && (
                  <code title={entry.forkedFrom.turnId}>
                    turn {shortId(entry.forkedFrom.turnId)}
                  </code>
                )}
              </span>
            </div>
          )}
          {idRow(chat.dshSessionId, 'Latest turn', entry?.turnId, '—')}
          {entry?.lastTurnAt && (
            <p className="cohub-chat__time">Last turn · {formatWhen(entry.lastTurnAt)}</p>
          )}
        </div>

        {chat.nodes.length > 0 && (
          <ul className="cohub-chat__nodes" aria-label="Nodes in this chat">
            {chat.nodes.map((node) => (
              <li key={node.id} className="cohub-node">
                <span className={`status-dot ${statusDotClass(node.status)}`} aria-hidden="true" />
                <span className="cohub-node__title" title={node.title}>
                  {stripMarkdown(node.title || node.prompt || node.id)}
                </span>
                <span className="cohub-node__state">{statusLabel(node.status)}</span>
              </li>
            ))}
          </ul>
        )}
      </article>
    )
  }

  return (
    <details className="runtime-cohub-lineage">
      <summary className="runtime-cohub-lineage__summary">
        <span className="runtime-cohub-lineage__label">Cohub chats</span>
        <span className="runtime-cohub-lineage__tree" title={stripMarkdown(session.title)}>
          {stripMarkdown(session.title)}
        </span>
        <span className="runtime-cohub-lineage__meta">
          {identity && (
            <span
              className={`status-dot ${cohubBridgeDot(identity.bridge)}`}
              aria-hidden="true"
            />
          )}
          {lineage
            ? `${1 + lineage.forks.length} ${1 + lineage.forks.length === 1 ? 'chat' : 'chats'}`
            : '…'}
        </span>
      </summary>

      <div className="runtime-cohub-lineage__body">
        <div className="runtime-cohub-lineage__toolbar">
          <span className="runtime-cohub-lineage__bridge">
            {identity ? `Cohub ${COHUB_BRIDGE_LABELS[identity.bridge]}` : 'Reading Cohub chats…'}
          </span>
          <button
            type="button"
            className="runtime-cohub-lineage__refresh"
            onClick={() => setRefresh((value) => value + 1)}
            disabled={loading}
          >
            {loading ? '…' : 'Refresh'}
          </button>
        </div>

        {identity && lineage ? (
          <>
            <div className="cohub-panel__summary">
              {identity.spaceId && (
                <span className="cohub-summary__item">
                  Space{' '}
                  <code title={identity.spaceId}>{shortId(identity.spaceId)}</code>
                </span>
              )}
            </div>

            <section className="cohub-panel__section">
              <div className="cohub-section__head">
                <span>Main chat</span>
                <span className="cohub-section__count">Tree root</span>
              </div>
              {renderChat(lineage.main)}
            </section>

            <section className="cohub-panel__section">
              <div className="cohub-section__head">
                <span>Fork chats</span>
                <span className="cohub-section__count">{lineage.forks.length}</span>
              </div>
              {lineage.forks.length === 0 ? (
                <p className="cohub-empty">
                  No fork chats yet. When this tree is busy, new tasks start in a forked chat
                  that inherits the conversation and shows up here.
                </p>
              ) : (
                <div className="cohub-fork-list">{lineage.forks.map(renderChat)}</div>
              )}
            </section>

            <p className="cohub-panel__note">
              {identity.updatedAt
                ? `From ${identity.mapFile} · updated ${formatWhen(identity.updatedAt)}`
                : `From ${identity.mapFile} · no chats mapped yet`}
            </p>
          </>
        ) : (
          !error && <p className="cohub-empty">Reading tree chats…</p>
        )}
        {error && <p className="cohub-panel__error">{error}</p>}
      </div>
    </details>
  )
}
