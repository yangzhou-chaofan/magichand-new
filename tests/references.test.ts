import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ReferenceFile, RuntimeInfo, SessionRecord, TaskNode } from '../shared/types'
import { ForestStore } from '../server/store'
import { buildNodePrompt } from '../server/tree-context'
import { referencesDir, sanitizeReferences, saveReference } from '../server/references'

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

const tempDirs: string[] = []
const stores: ForestStore[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-reference-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const forest of stores.splice(0)) {
    try {
      forest.persist()
    } catch {
      // ignore
    }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeStore(dir: string): ForestStore {
  const forest = new ForestStore(path.join(dir, 'state.json'), runtime)
  stores.push(forest)
  return forest
}

const session: SessionRecord = {
  id: 'sess_1',
  dshSessionId: 'session-main',
  title: 'Project',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const node: TaskNode = {
  id: 'task_1',
  sessionId: 'sess_1',
  parentId: null,
  title: 'Use the reference',
  prompt: 'Use the reference',
  status: 'done',
  result: '',
  error: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  startedAt: null,
  completedAt: '2026-01-01T00:00:00.000Z',
  dshMessageId: null,
  finishReason: null,
  durationMs: null,
  todos: [],
  activity: [],
}

describe('reference file uploads', () => {
  it('stores an uploaded reference under the reference folder', async () => {
    const dir = tempDir()
    const data = Buffer.from('reference bytes')
    const reference = await saveReference(dir, {
      name: 'design shot.png',
      mime: 'image/png',
      data,
    })
    expect(reference.id).toMatch(/^ref_/)
    expect(reference.name).toBe('design shot.png')
    expect(reference.size).toBe(data.length)
    expect(reference.mime).toBe('image/png')
    expect(path.dirname(reference.path)).toBe(path.resolve(referencesDir(dir), reference.id))
    expect(fs.readFileSync(reference.path).toString()).toBe('reference bytes')
  })

  it('accepts only files that exist inside this store reference folder', async () => {
    const dir = tempDir()
    const reference = await saveReference(dir, {
      name: 'spec.pdf',
      mime: 'application/pdf',
      data: Buffer.from('%PDF'),
    })
    const outside = path.join(dir, 'outside.txt')
    fs.writeFileSync(outside, 'nope')
    const clean = sanitizeReferences(
      [
        reference,
        { ...reference, path: outside },
        { ...reference, path: path.join(referencesDir(dir), 'missing.txt') },
        null,
      ],
      dir,
    )
    expect(clean).toHaveLength(1)
    expect(clean[0]).toMatchObject({
      id: reference.id,
      name: 'spec.pdf',
      path: reference.path,
      mime: 'application/pdf',
    })
  })

  it('attaches uploaded references to tasks and notes', async () => {
    const dir = tempDir()
    const reference = await saveReference(dir, {
      name: 'look.png',
      mime: 'image/png',
      data: Buffer.from('png'),
    })
    const forest = makeStore(dir)
    const task = forest.createTask({
      prompt: 'Match this reference',
      mode: 'new',
      references: [reference],
    })
    expect(task.node.references).toEqual([reference])
    const note = forest.createNote({
      sessionId: task.session.id,
      content: 'Keep this style',
      references: [reference],
    })
    expect(note.node.references).toEqual([reference])
  })

  it('adds the attached reference paths to the agent prompt', async () => {
    const reference: ReferenceFile = {
      id: 'ref_1',
      name: 'reference.html',
      path: '/workspace/.magichand/references/ref_1__reference.html',
      size: 2048,
      mime: 'text/html',
      uploadedAt: '2026-01-01T00:00:00.000Z',
    }
    const prompt = buildNodePrompt({ ...node, references: [reference] }, session, [node])
    expect(prompt).toContain('Reference files attached to this node')
    expect(prompt).toContain('reference.html')
    expect(prompt).toContain('2 KB')
    expect(prompt).toContain('/workspace/.magichand/references/ref_1__reference.html')
  })
})
