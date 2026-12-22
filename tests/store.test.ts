import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RuntimeInfo } from '../shared/types'
import { ForestStore } from '../server/store'
import { seedDemoForest } from '../server/demo-seed'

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
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magichand-store-'))
})

afterEach(() => {
  // Flush debounced saves before deleting the temp directory.
  for (const forest of stores.splice(0)) {
    try {
      forest.persist()
    } catch {
      // The test may already have removed the directory.
    }
  }
  fs.rmSync(directory, { recursive: true, force: true })
})

function store(seed = false): ForestStore {
  const forest = new ForestStore(
    path.join(directory, 'state.json'),
    runtime,
    seed ? () => seedDemoForest() : undefined,
  )
  stores.push(forest)
  return forest
}

describe('ForestStore task growth', () => {
  it('starts a tree, then inherits from its latest node', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'First task', mode: 'new' })
    expect(forest.state.sessions).toHaveLength(1)
    expect(first.node.parentId).toBeNull()
    expect(first.session.dshSessionId).toMatch(/^session-/)

    forest.updateNode(first.node.id, { status: 'done', result: 'one' })
    const second = forest.createTask({
      prompt: 'Follow-up',
      mode: 'inherit',
      sessionId: first.session.id,
    })
    expect(forest.state.sessions).toHaveLength(1)
    expect(second.node.parentId).toBe(first.node.id)
    expect(second.node.sessionId).toBe(first.session.id)
    expect(forest.latestNode(first.session.id)?.prompt).toBe('Follow-up')
  })

  it('starts a separate tree for an independent task', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'Tree one', mode: 'new' })
    forest.updateNode(first.node.id, { status: 'done' })
    const second = forest.createTask({ prompt: 'Tree two', mode: 'new' })
    expect(forest.state.sessions).toHaveLength(2)
    expect(second.node.parentId).toBeNull()
    expect(second.session.id).not.toBe(first.session.id)
  })

  it('accepts continuous input while the tree is working', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'First task', mode: 'new' })
    const second = forest.createTask({
      prompt: 'Continue while busy',
      mode: 'inherit',
      sessionId: first.session.id,
    })
    expect(second.session.id).toBe(first.session.id)
    expect(second.node.parentId).toBe(first.node.id)
    expect(second.node.status).toBe('queued')
    expect(forest.hasActiveTask(first.session.id)).toBe(true)
    expect(forest.sessionsFor(first.session.id)).toHaveLength(2)
  })

  it('rejects empty prompts and a missing inherit target', () => {
    const forest = store()
    expect(() => forest.createTask({ prompt: '   ', mode: 'new' })).toThrow(/empty/)
    expect(() =>
      forest.createTask({ prompt: 'Follow up', mode: 'inherit', sessionId: 'missing' }),
    ).toThrow(/no longer exists/)
  })

  it('queues human notes as map nodes and keeps queued notes across reload', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'First task', mode: 'new' })
    forest.updateNode(first.node.id, { status: 'done' })
    const note = forest.createNote({ sessionId: first.session.id, content: 'Add a test for this edge case.' })
    expect(note.node.kind).toBe('note')
    expect(note.node.status).toBe('queued')
    expect(note.node.parentId).toBe(first.node.id)
    expect(forest.hasActiveTask(first.session.id)).toBe(true)
    forest.persist()

    const reloaded = new ForestStore(path.join(directory, 'state.json'), runtime)
    expect(reloaded.nodeById(note.node.id)?.status).toBe('queued')
  })

  it('attaches result nodes without changing the prompt chain', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'Build a comparison table', mode: 'new' })
    forest.updateNode(first.node.id, { status: 'done', result: 'table is attached' })
    const artifacts = forest.addArtifacts(first.node.id, [
      {
        kind: 'table',
        title: 'Options',
        columns: ['Name', 'Value'],
        rows: [['a', '1']],
      },
    ])
    expect(artifacts).toHaveLength(1)
    expect(artifacts[0]).toMatchObject({
      kind: 'artifact',
      author: 'agent',
      parentId: first.node.id,
      status: 'done',
    })
    expect(forest.latestTaskNode(first.session.id)?.id).toBe(first.node.id)
    expect(forest.latestNode(first.session.id)?.id).toBe(artifacts[0].id)

    const followUp = forest.createTask({
      prompt: 'Continue with the next step',
      mode: 'inherit',
      sessionId: first.session.id,
    })
    expect(followUp.node.parentId).toBe(first.node.id)
  })

  it('attaches link result nodes with their target and title', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'Export the dashboard', mode: 'new' })
    forest.updateNode(first.node.id, { status: 'done', result: 'Exported.' })
    const [link] = forest.addArtifacts(first.node.id, [
      {
        kind: 'link',
        title: 'Dashboard preview',
        url: '/workspace/exports/dashboard.html',
      },
    ])
    expect(link).toMatchObject({
      kind: 'artifact',
      title: 'Dashboard preview',
      outcome: '/workspace/exports/dashboard.html',
      artifact: {
        kind: 'link',
        title: 'Dashboard preview',
        url: '/workspace/exports/dashboard.html',
      },
    })
    expect(link.id.startsWith('result_')).toBe(true)
  })

  it('migrates interaction-json links in saved results into link nodes on boot', () => {
    const file = path.join(directory, 'state.json')
    const now = '2026-01-01T00:00:00.000Z'
    const task: import('../shared/types').TaskNode = {
      id: 'task_link',
      sessionId: 'sess_link',
      parentId: null,
      title: 'Exported the dashboard',
      prompt: 'Export the dashboard',
      status: 'done',
      result: [
        'Done exporting.',
        '',
        '<interaction-json>',
        JSON.stringify({
          fallback: '[dashboard.html](/workspace/exports/dashboard.html)',
          component: {
            kind: 'link',
            target: { type: 'world-file', path: 'exports/dashboard.html' },
            presentation: { name: 'Dashboard preview', subtitle: 'Open in browser' },
          },
        }),
        '</interaction-json>',
      ].join('\n'),
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      completedAt: now,
      dshMessageId: null,
      finishReason: 'completed',
      durationMs: 0,
      todos: [],
      activity: [],
      kind: 'task',
      author: 'human',
    }
    fs.writeFileSync(
      file,
      JSON.stringify({
        revision: 1,
        sessions: [
          {
            id: 'sess_link',
            dshSessionId: 'session-link',
            title: 'Links',
            createdAt: now,
            updatedAt: now,
          },
        ],
        nodes: [task],
      }),
    )
    const forest = new ForestStore(file, runtime)
    stores.push(forest)
    const migrated = forest.state.nodes.find((node) => node.parentId === 'task_link')
    expect(migrated).toMatchObject({
      kind: 'artifact',
      title: 'Dashboard preview',
      outcome: '/workspace/exports/dashboard.html',
      artifact: {
        kind: 'link',
        title: 'Dashboard preview',
        url: '/workspace/exports/dashboard.html',
        description: 'Open in browser',
      },
    })
    expect(forest.nodeById('task_link')?.result).toBe('Done exporting.')
    expect(forest.state.nodes.filter((node) => node.parentId === 'task_link')).toHaveLength(1)
  })

  it('adds free thoughts as child branches from any explicit node', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'Root task', mode: 'new' })
    forest.updateNode(first.node.id, { status: 'done' })
    const second = forest.createTask({
      prompt: 'Latest task',
      mode: 'inherit',
      sessionId: first.session.id,
    })
    forest.updateNode(second.node.id, { status: 'done' })

    const thought = forest.createThought({
      sessionId: first.session.id,
      parentId: first.node.id,
      content: 'A side idea',
    })
    expect(thought.node).toMatchObject({
      kind: 'thought',
      author: 'human',
      status: 'done',
      parentId: first.node.id,
      prompt: 'A side idea',
      finishReason: 'thought',
    })
    expect(forest.latestNode(first.session.id)?.id).toBe(thought.node.id)
    expect(forest.hasActiveTask(first.session.id)).toBe(false)
  })

  it('attaches agent notes to an explicit parent without changing the prompt chain', () => {
    const forest = store()
    const first = forest.createTask({ prompt: 'Root task', mode: 'new' })
    forest.updateNode(first.node.id, { status: 'done' })
    const second = forest.createTask({
      prompt: 'Second task',
      mode: 'inherit',
      sessionId: first.session.id,
    })
    forest.updateNode(second.node.id, { status: 'done' })
    const note = forest.createNote({
      sessionId: first.session.id,
      parentId: first.node.id,
      content: 'Revisit this branch',
    })
    expect(note.node.parentId).toBe(first.node.id)
    expect(note.node.kind).toBe('note')
    expect(note.node.status).toBe('queued')
    expect(forest.latestTaskNode(first.session.id)?.id).toBe(note.node.id)
  })

  it('promotes a free thought to an agent note at the same position', () => {
    const forest = store()
    const root = forest.createTask({ prompt: 'Root', mode: 'new' })
    forest.updateNode(root.node.id, { status: 'done' })
    const thought = forest.createThought({
      sessionId: root.session.id,
      parentId: root.node.id,
      content: 'Decide whether this needs work',
    })
    const promoted = forest.queueNodeForAgent(thought.node.id)
    expect(promoted.node).toMatchObject({
      id: thought.node.id,
      kind: 'note',
      parentId: root.node.id,
      status: 'queued',
      prompt: 'Decide whether this needs work',
      result: '',
    })
    expect(forest.hasActiveTask(root.session.id)).toBe(true)
    expect(() => forest.queueNodeForAgent(root.node.id)).toThrow(/Only free thought/)
  })

  it('lets a person refine a free thought in place', () => {
    const forest = store()
    const root = forest.createTask({ prompt: 'Root', mode: 'new' })
    forest.updateNode(root.node.id, { status: 'done' })
    const thought = forest.createThought({
      sessionId: root.session.id,
      parentId: root.node.id,
      content: 'First wording',
    })
    const updated = forest.updateNodeContent(thought.node.id, {
      content: 'Sharper wording',
    })
    expect(updated.node).toMatchObject({
      id: thought.node.id,
      kind: 'thought',
      parentId: root.node.id,
      prompt: 'Sharper wording',
      title: 'Sharper wording',
    })
    expect(forest.nodeById(thought.node.id)?.prompt).toBe('Sharper wording')
  })

  it('edits a queued note in place and flags evaluated nodes when wording changes', () => {
    const forest = store()
    const root = forest.createTask({ prompt: 'Root', mode: 'new' })
    forest.updateNode(root.node.id, { status: 'done', result: 'Original answer' })
    const note = forest.createNote({
      sessionId: root.session.id,
      parentId: root.node.id,
      content: 'Before the agent reads this',
    })
    const edited = forest.updateNodeContent(note.node.id, { content: 'Clarified note' })
    expect(edited.node.prompt).toBe('Clarified note')
    expect(edited.node.status).toBe('queued')
    expect(edited.node.needsReevaluation).toBe(false)

    const staleRoot = forest.updateNodeContent(root.node.id, { content: 'Rewrite' })
    expect(staleRoot.node).toMatchObject({
      prompt: 'Rewrite',
      status: 'done',
      result: 'Original answer',
      needsReevaluation: true,
    })
    forest.updateNode(note.node.id, { status: 'done', result: 'Read' })
    const staleNote = forest.updateNodeContent(note.node.id, { content: 'Too late' })
    expect(staleNote.node).toMatchObject({
      prompt: 'Too late',
      status: 'done',
      result: 'Read',
      needsReevaluation: true,
    })
    expect(() => forest.updateNodeContent(note.node.id, { content: '   ' })).toThrow(/empty/)
  })

  it('rejects a missing parent or a parent from another tree', () => {
    const forest = store()
    const one = forest.createTask({ prompt: 'Tree one', mode: 'new' })
    const two = forest.createTask({ prompt: 'Tree two', mode: 'new' })
    expect(() =>
      forest.createThought({ sessionId: one.session.id, parentId: 'missing', content: 'x' }),
    ).toThrow(/parent node no longer exists/)
    expect(() =>
      forest.createThought({ sessionId: one.session.id, parentId: two.node.id, content: 'x' }),
    ).toThrow(/different tree/)
  })

  it('queues unfinished work for continuation on reload', () => {
    const forest = store()
    const { node } = forest.createTask({ prompt: 'Interrupted task', mode: 'new' })
    forest.updateNode(node.id, {
      status: 'running',
      startedAt: new Date().toISOString(),
      result: 'Partial progress before restart',
      execDshSessionId: 'session-fork-1',
      forked: true,
    })
    forest.persist()

    const reloaded = new ForestStore(path.join(directory, 'state.json'), runtime)
    const restored = reloaded.nodeById(node.id)
    expect(restored).toMatchObject({
      status: 'queued',
      resumeRequested: true,
      error: null,
      finishReason: null,
      startedAt: null,
      result: 'Partial progress before restart',
      execDshSessionId: 'session-fork-1',
      forked: true,
    })
  })

  it('keeps queued tasks queued across reload instead of cancelling them', () => {
    const forest = store()
    const { node } = forest.createTask({ prompt: 'Queued task', mode: 'new' })
    forest.persist()

    const reloaded = new ForestStore(path.join(directory, 'state.json'), runtime)
    const restored = reloaded.nodeById(node.id)
    expect(restored?.status).toBe('queued')
    expect(restored?.resumeRequested).toBeUndefined()
    expect(restored?.error).toBeNull()
  })

  it('applies one-off recovery patches once on boot', () => {
    const forest = store()
    const { node } = forest.createTask({ prompt: 'Done despite interruption', mode: 'new' })
    forest.updateNode(node.id, {
      status: 'error',
      error: 'Interrupted when the local server stopped before this task finished.',
      finishReason: 'interrupted',
    })
    forest.persist()
    const stateFile = path.join(directory, 'state.json')
    fs.writeFileSync(
      `${stateFile}.recoveries.json`,
      JSON.stringify([
        {
          id: node.id,
          patch: {
            status: 'done',
            error: null,
            finishReason: 'completed',
            result: 'Work landed before the restart.',
            outcome: 'Recovered after audit',
            summary: 'Done despite interruption',
            resultReadAt: null,
          },
        },
      ]),
    )

    const reloaded = new ForestStore(stateFile, runtime)
    const recovered = reloaded.nodeById(node.id)
    expect(recovered?.status).toBe('done')
    expect(recovered?.error).toBeNull()
    expect(recovered?.finishReason).toBe('completed')
    expect(recovered?.outcome).toBe('Recovered after audit')
    expect(fs.existsSync(`${stateFile}.recoveries.json`)).toBe(false)
    expect(fs.existsSync(`${stateFile}.recoveries.json.applied`)).toBe(true)
  })

  it('restores full prompt-derived titles when reloading legacy clipped nodes', () => {
    const forest = store()
    const prompt = 'node的title prompt被莫名cutoff了，不需要cut'
    const { node } = forest.createTask({ prompt, mode: 'new' })
    forest.updateNode(node.id, { title: 'node的title prompt被莫名cutoff了' })
    forest.persist()

    const reloaded = new ForestStore(path.join(directory, 'state.json'), runtime)
    expect(reloaded.nodeById(node.id)?.title).toBe(prompt)
  })

  it('heals legacy error nodes that were only interrupted by a server stop', () => {
    const forest = store()
    const legacy = forest.createTask({ prompt: 'Legacy interrupted', mode: 'new' })
    const genuine = forest.createTask({ prompt: 'Real failure', mode: 'new' })
    forest.updateNode(legacy.node.id, {
      status: 'error',
      error: 'Interrupted when the local server stopped before this task finished.',
      finishReason: 'interrupted',
    })
    forest.updateNode(genuine.node.id, {
      status: 'error',
      error: 'DSH exited unexpectedly.',
      finishReason: 'error',
    })
    forest.persist()

    const reloaded = new ForestStore(path.join(directory, 'state.json'), runtime)
    expect(reloaded.nodeById(legacy.node.id)?.status).toBe('cancelled')
    expect(reloaded.nodeById(legacy.node.id)?.finishReason).toBe('interrupted')
    expect(reloaded.nodeById(genuine.node.id)?.status).toBe('error')
  })

  it('remembers always-allow approval rules per tree and execution session', () => {
    const forest = store()
    const { session, node } = forest.createTask({ prompt: 'Approval task', mode: 'new' })
    const forkSessionId = 'session-fork-approval'
    forest.updateNode(node.id, { execDshSessionId: forkSessionId })
    const reason = 'escalate sandbox to danger-full-access: Inspect backend repo state'

    expect(forest.isApprovalAutoAllowed(forkSessionId, 'bash', reason)).toBe(false)
    const remembered = forest.allowApprovalAlways({
      id: 'approval_1',
      sessionId: forkSessionId,
      toolName: 'bash',
      reason,
      createdAt: new Date().toISOString(),
    })
    expect(remembered?.session.id).toBe(session.id)
    expect(remembered?.rule).toBe('bash::sandbox:danger-full-access')
    expect(
      forest.isApprovalAutoAllowed(
        forkSessionId,
        'bash',
        'escalate sandbox to danger-full-access: Commit and push the fix',
      ),
    ).toBe(true)
    expect(
      forest.isApprovalAutoAllowed(
        forkSessionId,
        'write',
        'escalate sandbox to danger-full-access: Another action',
      ),
    ).toBe(false)
    expect(
      forest.isApprovalAutoAllowed(
        forkSessionId,
        'bash',
        'escalate sandbox to workspace-write: Narrower mode',
      ),
    ).toBe(false)

    const other = forest.createTask({ prompt: 'Other tree', mode: 'new' })
    expect(forest.isApprovalAutoAllowed(other.session.dshSessionId, 'bash', reason)).toBe(false)

    forest.persist()
    const reloaded = new ForestStore(path.join(directory, 'state.json'), runtime)
    expect(
      reloaded.isApprovalAutoAllowed(
        forkSessionId,
        'bash',
        'escalate sandbox to danger-full-access: After restart',
      ),
    ).toBe(true)
  })
})

describe('demo seed', () => {
  it('provides a readable three-tree demo forest', () => {
    const forest = store(true)
    expect(forest.state.sessions.map((session) => session.title)).toEqual([
      'Archive motion',
      'Brand field notes',
      'DSH bridge',
    ])
    expect(forest.state.nodes).toHaveLength(12)
    expect(forest.state.nodes.every((node) => node.status === 'done')).toBe(true)
    expect(forest.state.nodes.filter((node) => node.parentId === null)).toHaveLength(3)
  })
})
