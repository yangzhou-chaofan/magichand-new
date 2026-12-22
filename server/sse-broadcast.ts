import type { Response } from 'express'

interface SseClientState {
  response: Response
  paused: boolean
  dirty: boolean
}

/**
 * Coalesces full-state SSE snapshots and keeps at most one pending snapshot
 * per slow client. A write returning false pauses that client until its socket
 * drains; updates arriving in the meantime only set a dirty bit, so the final
 * state can never queue behind megabytes of stale snapshots.
 */
export class SseBroadcaster {
  private readonly clients = new Map<Response, SseClientState>()
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly getPayload: () => string,
    private readonly intervalMs = 100,
  ) {}

  get size(): number {
    return this.clients.size
  }

  add(response: Response): void {
    const state: SseClientState = { response, paused: false, dirty: false }
    this.clients.set(response, state)
    this.write(state, this.getPayload())
  }

  remove(response: Response): void {
    this.clients.delete(response)
  }

  /** Schedule one coalesced broadcast for the latest state. */
  schedule(): void {
    if (this.clients.size === 0 || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush()
    }, this.intervalMs)
  }

  flush(): void {
    if (this.clients.size === 0) return
    let needsPayload = false
    for (const state of this.clients.values()) {
      if (state.paused) state.dirty = true
      else needsPayload = true
    }
    if (!needsPayload) return
    const payload = this.getPayload()
    for (const state of this.clients.values()) {
      if (state.paused) continue
      this.write(state, payload)
    }
  }

  ping(response: Response): void {
    const state = this.clients.get(response)
    if (!state || state.paused) return
    try {
      state.response.write(': keep-alive\n\n')
    } catch {
      this.clients.delete(response)
    }
  }

  closeAll(): void {
    for (const state of this.clients.values()) {
      try {
        state.response.end()
      } catch {
        // ignore
      }
    }
    this.clients.clear()
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private write(state: SseClientState, payload: string): void {
    try {
      const writable = state.response.write(payload)
      if (!writable) {
        state.paused = true
        state.dirty = false
        state.response.once('drain', () => {
          const current = this.clients.get(state.response)
          if (!current) return
          current.paused = false
          if (current.dirty) {
            current.dirty = false
            this.schedule()
          }
        })
      }
    } catch {
      this.clients.delete(state.response)
    }
  }
}
