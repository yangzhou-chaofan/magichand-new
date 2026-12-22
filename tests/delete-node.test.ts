import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeInfo } from '../shared/types'
import { ForestStore } from '../server/store'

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
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-delete-node-'))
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

describe('deleting a node', () => {
  it('removes only that node and reattaches its children to its parent', () => {
    const forest = store()
    const { session, node: root } = forest.createTask({ prompt: 'root', mode: 'new' })
    const { node: child } = forest.createTask({
      prompt: 'child',
      mode: 'inherit',
      sessionId: session.id,
    })
    const { node: grandchild } = forest.createMapNode({
      sessionId: session.id,
      parentId: child.id,
      content: 'grandchild thought',
      mode: 'thought',
    })
    const other = forest.createTask({ prompt: 'other tree', mode: 'new' })

    const result = forest.deleteNode(child.id)
    expect(result.removedIds).toEqual([child.id])
    expect(result.reparentedIds).toEqual([grandchild.id])
    expect(forest.nodeById(child.id)).toBeUndefined()
    expect(forest.nodeById(root.id)).toBeDefined()
    expect(forest.nodeById(grandchild.id)?.parentId).toBe(root.id)
    expect(forest.nodeById(other.node.id)).toBeDefined()
  })

  it('keeps children when deleting a root node by promoting them to roots', () => {
    const forest = store()
    const { session, node: root } = forest.createTask({ prompt: 'root', mode: 'new' })
    const { node: child } = forest.createTask({
      prompt: 'child',
      mode: 'inherit',
      sessionId: session.id,
    })
    const { node: grandchild } = forest.createMapNode({
      sessionId: session.id,
      parentId: child.id,
      content: 'grandchild thought',
      mode: 'thought',
    })

    const result = forest.deleteNode(root.id)
    expect(result.removedIds).toEqual([root.id])
    expect(result.reparentedIds).toEqual([child.id])
    expect(forest.nodeById(root.id)).toBeUndefined()
    expect(forest.nodeById(child.id)?.parentId).toBeNull()
    expect(forest.nodeById(grandchild.id)?.parentId).toBe(child.id)
    expect(forest.sessionsFor(session.id)).toHaveLength(2)
  })

  it('refuses to delete a running task and leaves it intact', () => {
    const forest = store()
    const { session, node: root } = forest.createTask({ prompt: 'root', mode: 'new' })
    forest.updateNode(root.id, { status: 'running', startedAt: new Date().toISOString() })

    expect(() => forest.deleteNode(root.id)).toThrow(
      'Stop the running task before deleting this node.',
    )
    expect(forest.sessionsFor(session.id)).toHaveLength(1)
  })

  it('allows deleting a queued node and reports missing nodes as 404', () => {
    const forest = store()
    const { session, node } = forest.createTask({ prompt: 'queued', mode: 'new' })
    expect(node.status).toBe('queued')

    expect(forest.deleteNode(node.id)).toEqual({ removedIds: [node.id], reparentedIds: [] })
    expect(forest.sessionsFor(session.id)).toHaveLength(0)
    expect(() => forest.deleteNode('missing-node')).toThrow('Task not found.')
  })
})
