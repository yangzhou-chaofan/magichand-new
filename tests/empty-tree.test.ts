import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeInfo } from '../shared/types'
import { ForestStore, NEW_TREE_TITLE } from '../server/store'

const runtime: RuntimeInfo = {
  mode: 'demo',
  status: 'ready',
  label: 'Test runtime',
  error: null,
  provider: 'test-provider',
  model: 'test-model',
  cwd: '/tmp',
  pendingApprovals: [],
}

let directory: string
const stores: ForestStore[] = []

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-empty-tree-'))
})

afterEach(() => {
  for (const forest of stores.splice(0)) {
    try {
      forest.persist()
    } catch {
      // ignore cleanup errors
    }
  }
  fs.rmSync(directory, { recursive: true, force: true })
})

function store(): ForestStore {
  const forest = new ForestStore(path.join(directory, 'state.json'), runtime)
  stores.push(forest)
  return forest
}

describe('empty new tree', () => {
  it('creates a tree with no task nodes and a fresh session id', () => {
    const forest = store()
    const before = forest.state.revision
    const { session } = forest.createEmptySession()

    expect(session.title).toBe(NEW_TREE_TITLE)
    expect(session.dshSessionId).toMatch(/^session-/)
    expect(session.archivedAt).toBeUndefined()
    expect(forest.sessionsFor(session.id)).toHaveLength(0)
    expect(forest.state.revision).toBeGreaterThan(before)
  })

  it('names the empty tree from its first task and keeps the same session', () => {
    const forest = store()
    const { session } = forest.createEmptySession()
    const { node } = forest.createTask({
      prompt: '梳理本周计划',
      mode: 'inherit',
      sessionId: session.id,
    })

    expect(node.parentId).toBeNull()
    expect(node.sessionId).toBe(session.id)
    expect(node.status).toBe('queued')
    expect(forest.sessionsFor(session.id)).toHaveLength(1)
    expect(forest.state.sessions.find((item) => item.id === session.id)?.title).toBe(
      '梳理本周计划',
    )
    expect(session.dshSessionId).toBe(forest.state.sessions.find((item) => item.id === session.id)?.dshSessionId)
  })

  it('does not overwrite a title chosen for an imported empty tree', () => {
    const forest = store()
    const { session } = forest.importSession({
      dshSessionId: 'session-forked-chat',
      title: '继续：设计讨论',
    })
    forest.createTask({ prompt: 'Next task', mode: 'inherit', sessionId: session.id })
    expect(forest.state.sessions.find((item) => item.id === session.id)?.title).toBe(
      '继续：设计讨论',
    )
  })

  it('persists an empty tree across a restart', () => {
    const forest = store()
    const { session } = forest.createEmptySession()
    forest.persist()
    const reloaded = new ForestStore(path.join(directory, 'state.json'), runtime)
    stores.push(reloaded)
    expect(reloaded.state.sessions.find((item) => item.id === session.id)).toMatchObject({
      title: NEW_TREE_TITLE,
      dshSessionId: session.dshSessionId,
    })
    expect(reloaded.sessionsFor(session.id)).toHaveLength(0)
  })
})
