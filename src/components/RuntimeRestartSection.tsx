import { useEffect, useRef, useState } from 'react'
import '../runtime-restart.css'

type Phase = 'idle' | 'confirm' | 'running' | 'restarting' | 'error'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Poll until the restarted server answers again. We wait until the old server
 * has been seen down (or a few seconds have passed) so an in-flight response
 * from the old process is never mistaken for the new one.
 */
async function waitForServerBack(timeoutMs: number): Promise<boolean> {
  const started = Date.now()
  await sleep(1500)
  let sawDown = false
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch('/api/health', { cache: 'no-store' })
      if (response.ok) {
        if (sawDown || Date.now() - started > 5000) return true
      } else {
        sawDown = true
      }
    } catch {
      sawDown = true
    }
    await sleep(700)
  }
  return false
}

/**
 * Runtime "Restart & update" control: rebuilds the frontend, restarts the
 * local Magic Hand server, waits for it to come back and reloads the page.
 */
export function RuntimeRestartSection() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState('')
  const busy = phase === 'running' || phase === 'restarting'
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const requestUpdate = async () => {
    setPhase('running')
    setMessage('')
    try {
      const response = await fetch('/api/runtime/restart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ build: true }),
      })
      const payload = (await response.json().catch(() => null)) as
        | { error?: string; restarting?: boolean }
        | null
      if (!response.ok) {
        throw new Error(payload?.error || `Restart request failed (${response.status}).`)
      }
      if (mounted.current) setPhase('restarting')
      const back = await waitForServerBack(120_000)
      if (!back) throw new Error('The server did not come back within 2 minutes. Check the restart log.')
      window.location.reload()
    } catch (error) {
      if (!mounted.current) return
      setPhase('error')
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <div className="runtime-update" aria-live="polite">
      <div className="runtime-update__head">
        <div>
          <div className="eyebrow">RUNTIME UPDATE</div>
          <p className="runtime-update__hint">
            Rebuild the UI and restart the local server. Running turns pause and resume after restart.
          </p>
        </div>
      </div>
      {phase === 'confirm' ? (
        <div className="runtime-update__confirm">
          <p className="runtime-update__warning">
            Restart now? Any running turn is interrupted briefly and continues from saved progress.
          </p>
          <div className="runtime-update__actions">
            <button type="button" className="runtime-update__button is-primary" onClick={requestUpdate}>
              Restart &amp; update
            </button>
            <button
              type="button"
              className="runtime-update__button"
              onClick={() => setPhase('idle')}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <button
            type="button"
            className="runtime-update__button is-primary"
            disabled={busy}
            onClick={() => setPhase('confirm')}
          >
            {phase === 'running'
              ? 'Building latest UI…'
              : phase === 'restarting'
                ? 'Restarting server…'
                : 'Restart & update'}
          </button>
          {phase === 'running' && (
            <p className="runtime-update__status">Running the production build before restarting…</p>
          )}
          {phase === 'restarting' && (
            <p className="runtime-update__status">Waiting for the server to come back…</p>
          )}
          {phase === 'error' && <p className="runtime-update__error">{message}</p>}
        </>
      )}
    </div>
  )
}
