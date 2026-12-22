import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionRecord, TaskNode } from '../shared/types'
import { readCohubIdentity } from '../server/cohub-identity'
import { buildTreeLineage } from '../src/lib/cohub'

const now = '2026-01-01T00:00:00.000Z'
const tempDirs: string[] = []

function makeStoreDir(map?: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-cohub-'))
  tempDirs.push(dir)
  if (map !== undefined) {
    fs.writeFileSync(path.join(dir, 'cohub-session-map.json'), JSON.stringify(map), 'utf8')
  }
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const session: SessionRecord = {
  id: 'sess_1',
  dshSessionId: 'session-main',
  title: 'Magic Hand tree',
  createdAt: now,
  updatedAt: now,
}

function node(id: string, overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    id,
    sessionId: 'sess_1',
    parentId: null,
    title: id,
    prompt: id,
    status: 'done',
    result: '',
    error: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    completedAt: now,
    dshMessageId: null,
    finishReason: null,
    durationMs: null,
    todos: [],
    activity: [],
    kind: 'task',
    ...overrides,
  }
}

describe('cohub identity', () => {
  it('normalizes legacy string entries and fork sources from the map file', () => {
    const dir = makeStoreDir({
      'session-main': { cohubId: 'chat-main', turnId: 'turn-1' },
      'session-legacy': 'chat-legacy',
      'session-fork': {
        cohubId: 'chat-fork',
        title: 'Follow-up',
        lastTurnAt: '2026-01-01T01:00:00.000Z',
        contextTokens: 612345.4,
        forkedFrom: { sessionId: 'session-main', cohubId: 'chat-main', turnId: 'turn-1' },
      },
    })
    const identity = readCohubIdentity(dir, {
      mode: 'live',
      env: { COHUB_SPACE_ID: 'space-123', COHUB_USER_UUID: 'user-456' },
    })
    expect(identity.bridge).toBe('connected')
    expect(identity.spaceId).toBe('space-123')
    expect(identity.userUuid).toBe('user-456')
    expect(identity.chatCount).toBe(3)
    expect(identity.forkCount).toBe(1)
    expect(identity.chats['session-legacy']).toEqual({ cohubId: 'chat-legacy' })
    expect(identity.chats['session-fork'].forkedFrom?.turnId).toBe('turn-1')
    expect(identity.chats['session-fork'].contextTokens).toBe(612345)
    expect(identity.updatedAt).toBeTruthy()
  })

  it('passes only valid model and first-request cache metrics through the identity API', () => {
    const request = { input: 42, cacheRead: 123, cacheWrite: 0, firstTokenMs: 314, model: 'm', provider: 'p' }
    const dir = makeStoreDir({
      a: { cohubId: 'a', lastProvider: ' p ', lastModel: ' m ', firstRequest: request },
      b: { cohubId: 'b', lastModel: 42, firstRequest: { ...request, input: -1 } },
    })
    const { chats } = readCohubIdentity(dir)
    expect(chats.a).toMatchObject({ lastModel: 'm', lastProvider: 'p', firstRequest: request })
    expect(chats.b).toEqual({ cohubId: 'b' })
  })

  it('reports demo and empty-map states without throwing', () => {
    const empty = makeStoreDir()
    expect(readCohubIdentity(empty, { mode: 'live', env: {} }).bridge).toBe('local')
    expect(readCohubIdentity(empty, { mode: 'demo', env: {} }).bridge).toBe('demo')
    expect(
      readCohubIdentity(empty, { mode: 'live', env: { MAGICHAND_DSH_BIN: '/tmp/cohub-dsh-shim.mjs' } })
        .bridge,
    ).toBe('awaiting')
  })
})

describe('tree lineage', () => {
  it('links the main chat and each fork session used by nodes', () => {
    const identity = readCohubIdentity(
      makeStoreDir({
        'session-main': { cohubId: 'chat-main', turnId: 'turn-main' },
        'session-fork-a': {
          cohubId: 'chat-fork-a',
          title: 'Fork A',
          turnId: 'turn-a',
          forkedFrom: { sessionId: 'session-main', cohubId: 'chat-main', turnId: 'turn-main' },
        },
      }),
      { mode: 'live', env: {} },
    )
    const nodes = [
      node('task_main', { execDshSessionId: 'session-main', createdAt: '2026-01-01T00:00:00.000Z' }),
      node('task_fork_a', {
        execDshSessionId: 'session-fork-a',
        forked: true,
        createdAt: '2026-01-01T01:00:00.000Z',
      }),
      node('task_fork_unmapped', {
        execDshSessionId: 'session-fork-b',
        forked: true,
        createdAt: '2026-01-01T02:00:00.000Z',
      }),
      node('task_other_tree', { sessionId: 'sess_other', execDshSessionId: 'session-other' }),
    ]

    const lineage = buildTreeLineage(session, nodes, identity)
    expect(lineage.main.entry?.cohubId).toBe('chat-main')
    expect(lineage.main.nodes.map((item) => item.id)).toEqual(['task_main'])
    expect(lineage.forks).toHaveLength(2)
    expect(lineage.forks[0].entry?.cohubId).toBe('chat-fork-a')
    expect(lineage.forks[0].origin).toBe('main')
    expect(lineage.forks[0].displayTitle).toBe('Fork A')
    expect(lineage.forks[1].entry).toBeNull()
    expect(lineage.forks[1].displayTitle).toBe('task_fork_unmapped')
  })
})
