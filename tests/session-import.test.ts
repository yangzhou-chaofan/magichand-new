import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeInfo } from '../shared/types'
import { ForestStore } from '../server/store'

const runtime: RuntimeInfo = {
  mode: 'live',
  status: 'ready',
  label: 'Test runtime',
  error: null,
  provider: 'test-provider',
  model: 'test-model',
  cwd: '/tmp',
  pendingApprovals: [],
}

const dirs: string[] = []
const stores: ForestStore[] = []

function store(): ForestStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-import-'))
  dirs.push(dir)
  const forest = new ForestStore(path.join(dir, 'state.json'), runtime)
  stores.push(forest)
  return forest
}

afterEach(() => {
  for (const forest of stores.splice(0)) {
    try {
      forest.persist()
    } catch {}
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('importing a forked Cohub chat as a tree', () => {
  it('creates an empty tree bound to the forked session and accepts a root task', () => {
    const forest = store()
    const { session } = forest.importSession({
      dshSessionId: 'session-forked-chat',
      title: '继续：设计讨论',
    })
    expect(session).toMatchObject({
      dshSessionId: 'session-forked-chat',
      title: '继续：设计讨论',
    })
    expect(forest.sessionsFor(session.id)).toHaveLength(0)

    const first = forest.createTask({
      prompt: 'Continue from the forked chat',
      mode: 'inherit',
      sessionId: session.id,
    })
    expect(first.session.id).toBe(session.id)
    expect(first.session.dshSessionId).toBe('session-forked-chat')
    expect(first.node.parentId).toBeNull()
  })

  it('cleans up titles and refuses to attach the same forked chat twice', () => {
    const forest = store()
    const first = forest.importSession({
      dshSessionId: 'session-forked-chat',
      title: '  **继续** 讨论  ',
    })
    expect(first.session.title).toBe('继续 讨论')
    expect(() =>
      forest.importSession({ dshSessionId: 'session-forked-chat', title: 'Again' }),
    ).toThrow(/already attached/)
    expect(() => forest.importSession({ dshSessionId: '   ', title: 'Blank' })).toThrow(
      /required/,
    )
  })
})
