import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeInfo, TaskNode } from '../shared/types'
import { parseMapResult } from '../server/map-protocol'
import { ForestStore } from '../server/store'
import { needsTreeContext } from '../server/tree-context'
import { layoutBloomNodes } from '../src/lib/layout'
import { canEditNodeInput } from '../src/lib/node-edit'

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
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-printed-notes-'))
})

afterEach(() => {
  for (const forest of stores.splice(0)) {
    try {
      forest.persist()
    } catch {
      // ignore
    }
  }
  fs.rmSync(directory, { recursive: true, force: true })
})

function store(): ForestStore {
  const forest = new ForestStore(path.join(directory, 'state.json'), runtime)
  stores.push(forest)
  return forest
}

describe('magic-notes printed bullet nodes', () => {
  it.each(['magic-notes', 'magic-note', 'MAGIC-NOTES'])('keeps legacy %s lists inline without writing notes', (tag) => {
    const parsed = parseMapResult(
      [
        'Here is the plan:',
        '```' + tag,
        '- 整理本周资料',
        '  - 先看周报',
        '  - 再看进度表',
        '- 列出下一步',
        '```',
        'Done.',
      ].join('\n'),
    )
    expect(parsed).toEqual({
      text: 'Here is the plan:\n\n- 整理本周资料\n  - 先看周报\n  - 再看进度表\n- 列出下一步\n\nDone.',
      artifacts: [],
    })
  })

  it('shares the cap across fences, counting nested bullets and preserving all text', () => {
    const two = '```magic-notes\n- First\n  - Nested\n```'
    expect(parseMapResult(two).notes).toEqual([
      { title: 'First', children: [{ title: 'Nested', children: [] }] },
    ])
    const three = parseMapResult(two + '\n```magic-note\n- Third\n```')
    expect(three.notes).toBeUndefined()
    expect(three.text).toBe('- First\n  - Nested\n\n- Third')
    expect(parseMapResult('- Ordinary list').notes).toBeUndefined()
  })

  it('shares the stored quota across retries even with different titles', () => {
    const forest = store()
    const { node } = forest.createTask({ prompt: 'Root', mode: 'new' })
    const add = (...titles: string[]) => forest.addPrintedNotes(node.id, titles.map(title => ({ title, children: [] })))
    expect(add('One')).toHaveLength(1)
    expect(add('One', 'Two', 'Three').map(n => n.title)).toEqual(['Two'])
    expect(add('Four')).toEqual([])
  })

  it('attaches printed notes as agent-authored done child nodes without queuing tasks', () => {
    const forest = store()
    const { session, node: root } = forest.createTask({ prompt: 'Root task', mode: 'new' })
    forest.updateNode(root.id, { status: 'done' })
    // Even callers bypassing the parser cannot exceed the storage cap.
    const specs = [
      { title: 'First note', children: [{ title: 'Nested note', children: [] }] },
      { title: 'Second note', children: [] },
    ]
    const added = forest.addPrintedNotes(root.id, specs)
    expect(added).toHaveLength(2)
    const [first, nested] = added
    expect(first).toMatchObject({
      sessionId: session.id,
      parentId: root.id,
      kind: 'note',
      author: 'agent',
      status: 'done',
      title: 'First note',
    })
    expect(nested).toMatchObject({
      parentId: first.id,
      kind: 'note',
      author: 'agent',
      status: 'done',
      title: 'Nested note',
    })
    expect(forest.addPrintedNotes(root.id, [{ title: 'New', children: [] }])).toEqual([])
    expect(forest.sessionsFor(session.id).every((node) => node.status === 'done')).toBe(true)
    expect(canEditNodeInput(first)).toBe(false)

    // Re-applying the same block does not duplicate notes.
    expect(forest.addPrintedNotes(root.id, specs)).toEqual([])
  })

  it('keeps printed notes narrow but uses the standard slot height', () => {
    const normal = layoutBloomNodes([{ id: 'n', parentId: null }])
    const printed = layoutBloomNodes([
      { id: 'n', parentId: null, kind: 'note', author: 'agent' },
    ])
    const normalSlot = normal.byId.get('n')
    const printedSlot = printed.byId.get('n')
    expect(printedSlot?.x).toBe(normalSlot?.x)
    expect(printedSlot?.y).toBe(normalSlot?.y)
    expect(printedSlot?.w).toBeLessThan(normalSlot?.w ?? Infinity)
    expect(printedSlot?.h).toBe(normalSlot?.h)
  })

  it('follows custom Runtime height settings for agent notes', () => {
    const nodes = Array.from({ length: 25 }, (_, i) => ({ id: String(i), parentId: null }))
    const range = { minHeight: 164, maxHeight: 220 }
    const regular = layoutBloomNodes(nodes, 1, range)
    const notes = layoutBloomNodes(nodes.map(node => ({ ...node, kind: 'note', author: 'agent' })), 1, range)
    expect(notes.placements.map(slot => slot.h)).toEqual(regular.placements.map(slot => slot.h))
  })

  it('does not treat printed notes as human notes that force tree context', () => {
    const forest = store()
    const { session, node: root } = forest.createTask({ prompt: 'Root task', mode: 'new' })
    forest.updateNode(root.id, { status: 'done' })
    const added = forest.addPrintedNotes(root.id, [{ title: 'Small note', children: [] }])
    const printed: TaskNode = added[0]
    expect(printed.kind).toBe('note')
    expect(forest.hasActiveTask(session.id)).toBe(false)
    const next = forest.createTask({ prompt: 'next', mode: 'inherit', sessionId: session.id }).node
    expect(next.status).toBe('queued')
    expect(needsTreeContext(next, [root, printed, next])).toBe(false)
  })
})
