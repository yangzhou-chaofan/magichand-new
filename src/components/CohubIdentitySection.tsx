import { useEffect, useState } from 'react'
import { CopyIcon } from './Icons'
import {
  COHUB_BRIDGE_LABELS,
  cohubBridgeDot,
  fetchCohubIdentity,
  shortId,
  type CohubIdentity,
} from '../lib/cohub'
import '../cohub.css'

function formatWhen(iso: string | null): string {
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

/** Compact Cohub identity block inside the Runtime popover. */
export function CohubIdentitySection({ mode }: { mode: 'live' | 'demo' }) {
  const [identity, setIdentity] = useState<CohubIdentity | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const [copied, setCopied] = useState(false)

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
        setError(cause instanceof Error ? cause.message : 'Cohub identity is unavailable.')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [mode, refresh])

  const copySpace = async () => {
    if (!identity?.spaceId) return
    try {
      await copyToClipboard(identity.spaceId)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section className="runtime-cohub" aria-label="Cohub identity">
      <div className="runtime-cohub__head">
        <div>
          <div className="eyebrow">COHUB</div>
          <p className="runtime-cohub__title">Cohub identity</p>
        </div>
        <button
          type="button"
          className="runtime-cohub__refresh"
          onClick={() => setRefresh((value) => value + 1)}
          disabled={loading}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {identity ? (
        <>
          <dl className="runtime-cohub__grid">
            <div>
              <dt>Bridge</dt>
              <dd>
                <span
                  className={`status-dot ${cohubBridgeDot(identity.bridge)}`}
                  aria-hidden="true"
                />
                {COHUB_BRIDGE_LABELS[identity.bridge]}
              </dd>
            </div>
            <div>
              <dt>Chats</dt>
              <dd>
                {identity.chatCount} mapped · {identity.forkCount}{' '}
                {identity.forkCount === 1 ? 'fork' : 'forks'}
              </dd>
            </div>
            <div className="runtime-cohub__wide">
              <dt>Space</dt>
              <dd>
                {identity.spaceId ? (
                  <span className="runtime-cohub__id-row">
                    <code title={identity.spaceId}>{identity.spaceId}</code>
                    <button
                      type="button"
                      className="runtime-cohub__copy"
                      onClick={copySpace}
                      aria-label="Copy Cohub space id"
                      title="Copy space id"
                    >
                      <CopyIcon size={11} />
                      <span>{copied ? 'Copied' : 'Copy'}</span>
                    </button>
                  </span>
                ) : (
                  'Not detected'
                )}
              </dd>
            </div>
            <div className="runtime-cohub__wide">
              <dt>Account</dt>
              <dd title={identity.userUuid ?? undefined}>
                {identity.userUuid ? shortId(identity.userUuid) : 'Not detected'}
              </dd>
            </div>
          </dl>
          <p className="runtime-cohub__source">
            {identity.updatedAt
              ? `Session map ${identity.mapFile} · updated ${formatWhen(identity.updatedAt)}`
              : `No Cohub chats mapped yet · ${identity.mapFile}`}
          </p>
        </>
      ) : (
        !error && <p className="runtime-cohub__source">Reading Cohub identity…</p>
      )}
      {error && <p className="runtime-cohub__error">{error}</p>}
    </section>
  )
}
