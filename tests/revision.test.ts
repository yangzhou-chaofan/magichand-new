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
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('state revision across restarts', () => {
  it('persists a revision that keeps increasing after reopening the store', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-revision-'))
    dirs.push(dir)
    const file = path.join(dir, 'state.json')
    const first = new ForestStore(file, runtime)
    first.createTask({ prompt: 'First task', mode: 'new' })
    first.persist()
    const previousRevision = first.state.revision
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { revision?: number }
    expect(saved.revision).toBe(previousRevision)

    const reopened = new ForestStore(file, runtime)
    expect(reopened.state.revision).toBeGreaterThan(previousRevision)
    reopened.persist()
  })

  it('uses a fresh high revision for legacy state files without one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-revision-'))
    dirs.push(dir)
    const file = path.join(dir, 'state.json')
    fs.writeFileSync(file, JSON.stringify({ sessions: [], nodes: [] }), 'utf8')
    const before = Date.now()
    const reopened = new ForestStore(file, runtime)
    expect(reopened.state.revision).toBeGreaterThanOrEqual(before)
  })
})
