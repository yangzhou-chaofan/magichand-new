import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Response } from 'express'
import { SseBroadcaster } from '../server/sse-broadcast'

class FakeResponse extends EventEmitter {
  chunks: string[] = []
  writable = true
  ended = false
  write(chunk: string): boolean {
    this.chunks.push(chunk)
    return this.writable
  }
  end(): void {
    this.ended = true
  }
}

function asResponse(fake: FakeResponse): Response {
  return fake as unknown as Response
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('SseBroadcaster', () => {
  it('coalesces rapid state changes into one latest snapshot', () => {
    let version = 0
    const broadcaster = new SseBroadcaster(() => `data:${version}`, 100)
    const client = new FakeResponse()
    broadcaster.add(asResponse(client))
    expect(client.chunks).toEqual(['data:0'])

    version = 1
    broadcaster.schedule()
    version = 2
    broadcaster.schedule()
    version = 3
    broadcaster.schedule()
    expect(client.chunks).toHaveLength(1)

    vi.advanceTimersByTime(100)
    expect(client.chunks).toEqual(['data:0', 'data:3'])
  })

  it('pauses a backpressured client and only sends the latest state after drain', () => {
    let version = 0
    const broadcaster = new SseBroadcaster(() => `data:${version}`, 100)
    const client = new FakeResponse()
    client.writable = false
    broadcaster.add(asResponse(client))
    expect(client.chunks).toEqual(['data:0'])

    version = 1
    broadcaster.schedule()
    vi.advanceTimersByTime(100)
    version = 2
    broadcaster.schedule()
    vi.advanceTimersByTime(100)
    expect(client.chunks).toHaveLength(1)

    client.writable = true
    client.emit('drain')
    vi.advanceTimersByTime(100)
    expect(client.chunks).toEqual(['data:0', 'data:2'])
  })

  it('removes closed clients and ends remaining responses on closeAll', () => {
    let version = 0
    const broadcaster = new SseBroadcaster(() => `data:${version}`, 100)
    const first = new FakeResponse()
    const second = new FakeResponse()
    broadcaster.add(asResponse(first))
    broadcaster.add(asResponse(second))
    broadcaster.remove(asResponse(first))

    version = 1
    broadcaster.schedule()
    vi.advanceTimersByTime(100)
    expect(first.chunks).toEqual(['data:0'])
    expect(second.chunks).toEqual(['data:0', 'data:1'])

    broadcaster.closeAll()
    expect(second.ended).toBe(true)
    expect(broadcaster.size).toBe(0)
  })
})
