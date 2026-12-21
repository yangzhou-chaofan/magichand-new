import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ForestState, SessionRecord, TaskNode } from '../shared/types'
import { buildNodeContext } from '../server/node-context'

const now = '2026-01-01T00:00:00.000Z'
const dirs: string[] = []

function tempStore(map?: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-node-context-'))
  dirs.push(dir)
  if (map) {
    fs.writeFileSync(
      path.join(dir, 'cohub-session-map.json'),
      JSON.stringify(map),
      'utf8',
    )
  }
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const session: SessionRecord = {
  id: 'sess_1',
  dshSessionId: 'session-main',
  title: 'Project',
  createdAt: now,
  updatedAt: now,
}

function node(id: string, overrides: Partial<TaskNode> = {}): TaskNode {
  return {
    id,
    sessionId: 'sess_1',
    parentId: null,
    title: id,
    prompt: `Prompt for ${id}`,
    status: 'done',
    result: `Full result for ${id}`,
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

describe('node context lookup', () => {
  it('returns full node fields, session, chat mapping and read command', () => {
    const dir = tempStore({
      'session-fork-1': { cohubId: 'chat-fork-1', title: 'Sibling work' },
    })
    const state: Pick<ForestState, 'sessions' | 'nodes'> = {
      sessions: [session],
      nodes: [
        node('task_1', {
          prompt: 'Original prompt',
          result: 'A'.repeat(5000),
          execDshSessionId: 'session-fork-1',
          forked: true,
          outcome: 'Did the work',
        }),
      ],
    }
    const context = buildNodeContext({
      state,
      nodeId: 'task_1',
      storeDir: dir,
      helperPath: '/repo/scripts/read-context.mjs',
    })
    expect(context).not.toBeNull()
    expect(context?.node.result).toHaveLength(5000)
    expect(context?.session?.title).toBe('Project')
    expect(context?.chat).toMatchObject({
      dshSessionId: 'session-fork-1',
      cohubId: 'chat-fork-1',
      title: 'Sibling work',
    })
    expect(context?.boardPath).toBe(path.join(dir, 'boards', 'sess_1.md'))
    expect(context?.contextCommand).toContain('scripts/read-context.mjs')
    expect(context?.contextCommand).toContain('task_1')
  })

  it('returns null for an unknown node and handles unmapped chats', () => {
    const dir = tempStore()
    const state: Pick<ForestState, 'sessions' | 'nodes'> = {
      sessions: [session],
      nodes: [node('task_1')],
    }
    expect(
      buildNodeContext({
        state,
        nodeId: 'missing',
        storeDir: dir,
        helperPath: '/repo/scripts/read-context.mjs',
      }),
    ).toBeNull()
    const context = buildNodeContext({
      state,
      nodeId: 'task_1',
      storeDir: dir,
      helperPath: '/repo/scripts/read-context.mjs',
    })
    expect(context?.chat).toBeNull()
  })
})
