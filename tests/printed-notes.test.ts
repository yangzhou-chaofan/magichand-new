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
  it('lifts a magic-notes block into nested note specs and removes it from text', () => {
    const parsed = parseMapResult(
      [
        'Here is the plan:',
        '```magic-notes',
        '- 整理本周资料',
        '  - 先看周报',
        '  - 再看进度表',
        '- 列出下一步',
        '```',
        'Done.',
      ].join('\n'),
    )
    expect(parsed.text).toContain('Here is the plan:')
    expect(parsed.text).toContain('[Printed 4 notes]')
    expect(parsed.text).toContain('Done.')
    expect(parsed.text).not.toContain('magic-notes')
    expect(parsed.notes).toEqual([
      {
        title: '整理本周资料',
        children: [
          { title: '先看周报', children: [] },
          { title: '再看进度表', children: [] },
        ],
      },
      { title: '列出下一步', children: [] },
    ])
  })

  it('attaches printed notes as agent-authored done child nodes without queuing tasks', () => {
    const forest = store()
    const { session, node: root } = forest.createTask({ prompt: 'Root task', mode: 'new' })
    forest.updateNode(root.id, { status: 'done' })
    const parsed = parseMapResult(
      ['```magic-notes', '- First note', '  - Nested note', '- Second note', '```'].join('\n'),
    )
    const added = forest.addPrintedNotes(root.id, parsed.notes ?? [])
    expect(added).toHaveLength(3)
    const [first, nested, second] = added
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
    expect(second.parentId).toBe(root.id)
    expect(forest.sessionsFor(session.id).every((node) => node.status === 'done')).toBe(true)
    expect(canEditNodeInput(first)).toBe(false)

    // Re-applying the same block does not duplicate notes.
    expect(forest.addPrintedNotes(root.id, parsed.notes ?? [])).toEqual([])
  })

  it('keeps the same slot centre but renders printed notes as compact plates', () => {
    const normal = layoutBloomNodes([{ id: 'n', parentId: null }])
    const printed = layoutBloomNodes([
      { id: 'n', parentId: null, kind: 'note', author: 'agent' },
    ])
    const normalSlot = normal.byId.get('n')
    const printedSlot = printed.byId.get('n')
    expect(printedSlot?.x).toBe(normalSlot?.x)
    expect(printedSlot?.y).toBe(normalSlot?.y)
    expect(printedSlot?.w).toBeLessThan(normalSlot?.w ?? Infinity)
    expect(printedSlot?.h).toBeLessThan(normalSlot?.h ?? Infinity)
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
