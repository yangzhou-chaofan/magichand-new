import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeInfo, TaskNode } from '../shared/types'
import { ForestStore } from '../server/store'
import { buildNodePrompt, buildSessionTreeContext } from '../server/tree-context'
import {
  canAskAgentAfterEdit,
  canEditNodeInput,
  canReevaluateNode,
  editActionLabel,
  editHintForNode,
  editResultToast,
  isDraftNode,
  nodeInputIsStale,
} from '../src/lib/node-edit'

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
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-node-edit-'))
})

afterEach(() => {
  // Flush the debounced persistence timer before removing the temp directory.
  for (const forest of stores.splice(0)) {
    try {
      forest.persist()
    } catch {
      // The test may already have removed the directory.
    }
  }
  fs.rmSync(directory, { recursive: true, force: true })
})

function store(): ForestStore {
  const forest = new ForestStore(path.join(directory, 'state.json'), runtime)
  stores.push(forest)
  return forest
}

function node(id: string, patch: Partial<TaskNode> = {}): TaskNode {
  return {
    id,
    sessionId: 'sess-1',
    parentId: null,
    title: id,
    prompt: id,
    status: 'done',
    result: '',
    error: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    startedAt: null,
    completedAt: null,
    dshMessageId: null,
    finishReason: null,
    durationMs: null,
    todos: [],
    activity: [],
    ...patch,
  }
}

describe('node edit helpers', () => {
  it('allows editing every input node except result artifacts', () => {
    expect(canEditNodeInput(node('task'))).toBe(true)
    expect(canEditNodeInput(node('note', { kind: 'note', status: 'queued' }))).toBe(true)
    expect(canEditNodeInput(node('thought', { kind: 'thought' }))).toBe(true)
    expect(canEditNodeInput(node('table', { kind: 'artifact' }))).toBe(false)
  })

  it('distinguishes drafts from evaluated nodes and offers the right actions', () => {
    const thought = node('thought', { kind: 'thought' })
    const queued = node('queued', { kind: 'note', status: 'queued' })
    const done = node('done', { kind: 'task', status: 'done', needsReevaluation: true })
    const running = node('running', { kind: 'task', status: 'running', needsReevaluation: true })

    expect(isDraftNode(thought)).toBe(true)
    expect(isDraftNode(queued)).toBe(true)
    expect(isDraftNode(done)).toBe(false)

    expect(canAskAgentAfterEdit(thought)).toBe(true)
    expect(canReevaluateNode(thought)).toBe(true)
    expect(editActionLabel(thought)).toBe('Save & ask agent')
    expect(canReevaluateNode(queued)).toBe(false)
    expect(canReevaluateNode(done)).toBe(true)
    expect(canReevaluateNode(running)).toBe(false)
    expect(editActionLabel(done)).toBe('Save & re-evaluate')

    expect(nodeInputIsStale(done)).toBe(true)
    expect(nodeInputIsStale(running)).toBe(true)
    expect(nodeInputIsStale(queued)).toBe(false)
    expect(editHintForNode(running)).toMatch(/when it finishes/)
    expect(editHintForNode(done)).toMatch(/stale/)
    expect(editResultToast(running, false)).toMatch(/after this run finishes/)
    expect(editResultToast(done, false)).toMatch(/stale/)
  })
})

describe('editing node input in the store', () => {
  it('saves a revised input and re-queues the same node for re-evaluation', () => {
    const forest = store()
    const root = forest.createTask({ prompt: 'Original ask', mode: 'new' })
    forest.updateNode(root.node.id, {
      status: 'done',
      result: 'Original result',
      summary: 'Original summary',
      outcome: 'Original outcome',
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:01:00.000Z',
      durationMs: 60_000,
      todos: [{ content: 'old todo', status: 'completed' }],
      activity: [{ id: 'a1', kind: 'tool', name: 'read', at: '2026-01-01T00:00:10.000Z' }],
    })

    const saved = forest.updateNodeContent(root.node.id, { content: 'Revised ask' })
    expect(saved.node).toMatchObject({
      prompt: 'Revised ask',
      title: 'Revised ask',
      status: 'done',
      result: 'Original result',
      needsReevaluation: true,
    })

    const requeued = forest.updateNodeContent(root.node.id, {
      content: 'Revised ask v2',
      reevaluate: true,
    })
    expect(requeued.node).toMatchObject({
      id: root.node.id,
      parentId: null,
      prompt: 'Revised ask v2',
      title: 'Revised ask v2',
      status: 'queued',
      result: '',
      error: null,
      summary: undefined,
      outcome: undefined,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      todos: [],
      activity: [],
      needsReevaluation: false,
      inputRevision: 1,
    })
    expect(requeued.node.completedAt).toBeNull()
    expect(forest.state.nodes).toHaveLength(1)
  })

  it('keeps drafts editable and promotes an edited thought when asked', () => {
    const forest = store()
    const root = forest.createTask({ prompt: 'Root', mode: 'new' })
    forest.updateNode(root.node.id, { status: 'done' })
    const thought = forest.createThought({
      sessionId: root.session.id,
      parentId: root.node.id,
      content: 'Rough idea',
    })
    const saved = forest.updateNodeContent(thought.node.id, { content: 'Clearer idea' })
    expect(saved.node).toMatchObject({
      kind: 'thought',
      status: 'done',
      prompt: 'Clearer idea',
      title: 'Clearer idea',
    })

    const asked = forest.updateNodeContent(thought.node.id, {
      content: 'Even clearer idea',
      reevaluate: true,
    })
    expect(asked.node).toMatchObject({
      id: thought.node.id,
      kind: 'note',
      status: 'queued',
      prompt: 'Even clearer idea',
      parentId: root.node.id,
      needsReevaluation: false,
    })
  })

  it('flags a running node and refuses to re-evaluate it mid-run', () => {
    const forest = store()
    const root = forest.createTask({ prompt: 'Running ask', mode: 'new' })
    forest.updateNode(root.node.id, { status: 'running', startedAt: new Date().toISOString() })

    const saved = forest.updateNodeContent(root.node.id, { content: 'Corrected ask' })
    expect(saved.node).toMatchObject({
      prompt: 'Corrected ask',
      status: 'running',
      needsReevaluation: true,
    })
    expect(() =>
      forest.updateNodeContent(root.node.id, { content: 'Again', reevaluate: true }),
    ).toThrow(/Wait for the current run/)
  })

  it('refuses to edit generated result table nodes', () => {
    const forest = store()
    const root = forest.createTask({ prompt: 'Root', mode: 'new' })
    forest.updateNode(root.node.id, { status: 'done' })
    const [table] = forest.addArtifacts(root.node.id, [
      { kind: 'table', title: 'Facts', columns: ['A'], rows: [['1']] },
    ])
    expect(() => forest.updateNodeContent(table.id, { content: 'Rewrite table' })).toThrow(
      /do not have an editable input/,
    )
  })
})

describe('re-evaluation prompt context', () => {
  it('tells the agent to re-evaluate a revised input even in a linear tree', () => {
    const session = {
      id: 'sess-1',
      dshSessionId: 'dsh-1',
      title: 'Linear tree',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const root = node('root', { prompt: 'Old ask', status: 'done', result: 'Old answer' })
    const revised = node('root', {
      prompt: 'New ask',
      status: 'queued',
      inputRevision: 1,
      needsReevaluation: false,
    })
    const prompt = buildNodePrompt(revised, session, [revised])
    expect(prompt).toContain('The user revised this node\'s input after an earlier evaluation.')
    expect(prompt).toContain('--- USER TASK ---\nNew ask')
    expect(prompt).toContain('Tree: "Linear tree"')
    const plain = buildNodePrompt(root, session, [root])
    expect(plain).toContain('Old ask')
    expect(plain).toContain('Timeboxing:')
  })

  it('keeps the tree outline and revised note in the prompt for edited notes', () => {
    const session = {
      id: 'sess-1',
      dshSessionId: 'dsh-1',
      title: 'Notes',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const root = node('root')
    const note = node('note', {
      kind: 'note',
      parentId: 'root',
      prompt: 'Updated note',
      inputRevision: 1,
      status: 'queued',
    })
    const prompt = buildNodePrompt(note, session, [root, note])
    expect(prompt).toContain('HUMAN NODE')
    expect(prompt).toContain('The user revised this node\'s input')
    expect(buildSessionTreeContext([root, note], note.id, session.title)).toContain('◆')
  })
})
