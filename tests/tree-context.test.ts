import { describe, expect, it } from 'vitest'
import type { SessionRecord, TaskNode } from '../shared/types'
import {
  SEARCH_TIMEBOX_NOTE,
  buildNodePrompt,
  buildSessionTreeContext,
  needsTreeContext,
} from '../server/tree-context'

function node(id: string, overrides: Partial<TaskNode> = {}): TaskNode {
  const now = '2026-01-01T00:00:00.000Z'
  return {
    id,
    sessionId: 'sess_1',
    parentId: null,
    title: id,
    prompt: id,
    status: 'done',
    result: '',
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
    ...overrides,
  }
}

const session: SessionRecord = {
  id: 'sess_1',
  dshSessionId: 'session-1',
  title: 'Mind map session',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const root = node('root', { kind: 'task', title: 'Root task', prompt: 'Root task' })
const branchThought = node('thought_1', {
  kind: 'thought',
  parentId: 'root',
  title: 'Side idea',
  prompt: 'Side idea',
})
const mainTask = node('task_2', {
  kind: 'task',
  parentId: 'root',
  title: 'Main follow-up',
  prompt: 'Main follow-up',
})
const nestedNote = node('note_1', {
  kind: 'note',
  parentId: 'thought_1',
  status: 'queued',
  title: 'Act on the side idea',
  prompt: 'Act on the side idea',
})
const nodes = [root, branchThought, mainTask, nestedNote]

describe('session tree context', () => {
  it('renders the full tree with the focus node and its position marked', () => {
    const context = buildSessionTreeContext(nodes, 'note_1', session.title)
    expect(context).toContain('Tree: "Mind map session"')
    expect(context).toContain('Node position: Root task → Side idea → ◆ Act on the side idea')
    expect(context).toContain('◆ [human note · queued] Act on the side idea')
    expect(context).toContain('[thought] Side idea')
    expect(context).toContain('[task · done] Main follow-up')
    // Children are indented under their parent.
    expect(context).toMatch(/ {2}◆ \[human note · queued\] Act on the side idea/)
  })

  it('marks notes as needing tree context and keeps simple linear tasks unchanged', () => {
    const note = nodes.find((item) => item.id === 'note_1')!
    expect(needsTreeContext(note, nodes)).toBe(true)
    const linear = [root, mainTask]
    expect(needsTreeContext(mainTask, linear)).toBe(false)
        const linearPrompt = buildNodePrompt(mainTask, session, linear)
    expect(linearPrompt).toContain('Main follow-up')
    expect(linearPrompt).toContain(SEARCH_TIMEBOX_NOTE)
  })

  it('adds parallel guidance, active tasks, and inherited results for forked runs', () => {
    const running = node('running', {
      kind: 'task',
      parentId: 'root',
      status: 'running',
      prompt: 'Refactor the parser',
    })
    const forkTarget = node('fork_target', {
      kind: 'task',
      parentId: 'root',
      status: 'queued',
      prompt: 'Add a new endpoint',
    })
    const done = node('done', {
      kind: 'task',
      parentId: 'root',
      status: 'done',
      outcome: 'Parser refactor plan settled',
      result: 'Full design notes for the parser refactor',
    })
    const tree = [root, done, running, forkTarget]
    const prompt = buildNodePrompt(forkTarget, session, tree, {
      forked: true,
      activeNodes: [running],
    })
    expect(prompt).toContain('[Magic Hand project map — parallel task]')
    expect(prompt).toContain('[Parallel execution — inherited DSH session]')
    expect(prompt).toContain('Active tasks in this project right now')
    expect(prompt).toContain('Refactor the parser')
    expect(prompt).toContain('decide whether this request can safely run in parallel')
    expect(prompt).toContain('Inherited project context')
    expect(prompt).toContain('Full design notes for the parser refactor')
    expect(prompt).toContain('--- USER TASK ---')
    expect(prompt).toContain('Add a new endpoint')
    expect(prompt).toContain(SEARCH_TIMEBOX_NOTE)
  })

  it('stops re-injecting full tree context into an already seeded fork session', () => {
    const followUp = node('follow_up', {
      kind: 'task',
      parentId: 'root',
      status: 'queued',
      prompt: 'Follow up inside the fork',
    })
    const tree = [root, mainTask, followUp]
    const seeded = buildNodePrompt(followUp, session, tree, {
      forked: true,
      sessionSeeded: true,
      activeNodes: [],
    })
    expect(seeded).toContain('Follow up inside the fork')
    expect(seeded).toContain(SEARCH_TIMEBOX_NOTE)
    const seededWithBoard = buildNodePrompt(followUp, session, tree, {
      forked: true,
      sessionSeeded: true,
      boardPath: '/workspace/.magichand/boards/sess_1.md',
    })
    expect(seededWithBoard).toContain('Follow up inside the fork')
    expect(seededWithBoard).toContain('Live tree board: /workspace/.magichand/boards/sess_1.md')
    expect(seededWithBoard).not.toContain('Parallel execution')
    const withCommand = buildNodePrompt(followUp, session, tree, {
      forked: true,
      sessionSeeded: true,
      boardPath: '/workspace/.magichand/boards/sess_1.md',
      contextCommand: 'node /repo/scripts/read-context.mjs --store /workspace/.magichand <nodeId>',
    })
    expect(withCommand).toContain('Need another node\'s full result or context')
    expect(withCommand).toContain('scripts/read-context.mjs')
    // A fresh fork still receives the full parallel context and board pointer.
    const fresh = buildNodePrompt(followUp, session, tree, {
      forked: true,
      boardPath: '/workspace/.magichand/boards/sess_1.md',
    })
    expect(fresh).toContain('[Parallel execution — inherited DSH session]')
    expect(fresh).toContain('Node position:')
    expect(fresh).toContain('Live tree board')
    expect(fresh).toContain('/workspace/.magichand/boards/sess_1.md')
  })

  it('keeps path ancestors and result tables in the fresh-fork recent context', () => {
    const ancestor = node('ancestor', {
      kind: 'task',
      parentId: 'root',
      status: 'done',
      title: 'Ancestor work',
      outcome: 'Ancestor outcome',
    })
    const table = node('table_1', {
      kind: 'artifact',
      parentId: 'root',
      status: 'done',
      artifact: {
        kind: 'table',
        title: 'Inventory table',
        columns: ['Name', 'Value'],
        rows: [['a', '1']],
      },
    })
    const focus = node('focus', { kind: 'task', parentId: 'ancestor', status: 'queued', prompt: 'Next' })
    const tree = [root, ancestor, table, focus]
    const prompt = buildNodePrompt(focus, session, tree, { forked: true })
    expect(prompt).toContain('Ancestor outcome')
    expect(prompt).toContain('Inventory table (1 rows × 2 columns)')
  })

  it('includes result links in the fresh-fork recent context', () => {
    const link = node('link_1', {
      kind: 'artifact',
      parentId: 'root',
      status: 'done',
      artifact: {
        kind: 'link',
        title: 'Preview page',
        url: '/workspace/exports/preview.html',
      },
    })
    const focus = node('focus_link', { kind: 'task', parentId: 'root', status: 'queued', prompt: 'Next' })
    const prompt = buildNodePrompt(focus, session, [root, link, focus], { forked: true })
    expect(prompt).toContain('[result link] Preview page — /workspace/exports/preview.html')
  })

  it('includes the tree when free thoughts exist or the tree branches', () => {
    expect(needsTreeContext(mainTask, nodes)).toBe(true)
    const note = nodes.find((item) => item.id === 'note_1')!
    const nestedContext = buildNodePrompt(note, session, nodes)
    expect(nestedContext).toContain('[Magic Hand project map — human node]')
    expect(nestedContext).toContain('◆ [human note · queued] Act on the side idea')
    expect(nestedContext).toContain('--- HUMAN NODE (at the marked position) ---')
    expect(nestedContext).toContain('No action needed')
    const taskContext = buildNodePrompt(mainTask, session, nodes)
    expect(taskContext).toContain('[Magic Hand project map — tree context]')
    expect(taskContext).toContain('--- USER TASK ---')
    expect(taskContext).toContain('Main follow-up')
  })

  it('syncs sibling changes since dispatch without replaying old outcomes or the full tree', () => {
    const previous = node('previous', { execDshSessionId: 'daily', startedAt: '2026-01-01T01:00:00Z',
      completedAt: '2026-01-01T01:10:00Z', outcome: 'Already seen' })
    const sibling = node('sibling', { execDshSessionId: 'fast', completedAt: '2026-01-01T01:05:00Z',
      outcome: 'Sibling landed during previous run' })
    const stale = node('stale', { outcome: 'Do not replay this' })
    const active = node('running', { status: 'running', prompt: 'Concurrent edits' })
    const next = node('next', { parentId: sibling.id, status: 'queued' })
    const prompt = buildNodePrompt(next, session, [stale, previous, sibling, active, next], {
      syncSessionId: 'daily', poolReused: true, activeNodes: [active], boardPath: '/board', contextCommand: 'get <id>',
    })
    expect(prompt).toContain('Changes since your last task')
    expect(prompt).toContain('Sibling landed during previous run')
    expect(prompt).toContain('Concurrent edits')
    expect(prompt).toContain('get <id>')
    expect(prompt).toContain('/board')
    expect(prompt).not.toMatch(/Tree outline|Do not replay this|Already seen/)
  })

  it('keeps deep-tree handoffs bounded and preserves attached files, focus and progress', () => {
    const chain = Array.from({ length: 120 }, (_, i) => node(`step-${i}`, {
      parentId: i ? `step-${i - 1}` : null, outcome: `result-${i}`,
      completedAt: new Date(1700000000000 + i * 1000).toISOString(),
    }))
    const next = node('next', { parentId: 'step-119', status: 'queued', result: 'PARTIAL PROGRESS',
      references: [{ id: 'r', name: 'data.csv', mime: 'text/csv', path: '/data.csv', size: 4, uploadedAt: session.createdAt }] })
    const prompt = buildNodePrompt(next, session, [...chain, next], {
      syncSessionId: 'new', compactReset: true, forked: true, resume: true, reusedSession: false,
    })
    expect(prompt).toContain('result-119')
    expect(prompt).toContain('◆ next')
    expect(prompt).toContain('PARTIAL PROGRESS')
    expect(prompt).toContain('/data.csv')
    expect(prompt).not.toContain('Tree outline')
    expect(prompt).not.toContain('result-0')
    expect(prompt.length).toBeLessThan(4000)
  })

  it('explains a compact reset when the scheduler drops an oversized chat', () => {
    const target = node('compact_target', { kind: 'task', status: 'queued', prompt: 'Next task' })
    const prompt = buildNodePrompt(target, session, [root, mainTask, target], {
      forked: true,
      compactReset: true,
      activeNodes: [],
      boardPath: '/workspace/.magichand/boards/sess_1.md',
    })
    expect(prompt).toContain('Fresh compact session')
    expect(prompt).toContain('intentionally not inherited')
    expect(prompt).toContain('Tree: "Mind map session"')
    expect(prompt).toContain(SEARCH_TIMEBOX_NOTE)
  })

  it('re-injects current tree context when an idle pool fork is reused for another branch', () => {
    const running = node('running', {
      kind: 'task',
      parentId: 'root',
      status: 'running',
      prompt: 'Refactor the parser',
    })
    const completed = node('completed', {
      kind: 'task',
      parentId: 'root',
      status: 'done',
      title: 'Done work',
      outcome: 'Finished the settings screen',
    })
    const pooled = node('pooled', {
      kind: 'task',
      parentId: 'root',
      status: 'queued',
      prompt: 'Now update the dashboard',
    })
    const tree = [root, completed, running, pooled]
    const prompt = buildNodePrompt(pooled, session, tree, {
      forked: true,
      sessionSeeded: true,
      poolReused: true,
      activeNodes: [running],
      boardPath: '/workspace/.magichand/boards/sess_1.md',
    })
    expect(prompt).toContain('[Magic Hand project map — parallel task]')
    expect(prompt).toContain('[Parallel execution — inherited DSH session]')
    expect(prompt).toContain('[Reused parallel session]')
    expect(prompt).toContain('Active tasks in this project right now')
    expect(prompt).toContain('Refactor the parser')
    expect(prompt).toContain('Finished the settings screen')
    expect(prompt).toContain('Node position:')
    expect(prompt).toContain('/workspace/.magichand/boards/sess_1.md')
    expect(prompt).toContain('Now update the dashboard')
    const withCommand = buildNodePrompt(pooled, session, tree, {
      forked: true,
      sessionSeeded: true,
      poolReused: true,
      activeNodes: [running],
      boardPath: '/workspace/.magichand/boards/sess_1.md',
      contextCommand: 'node /repo/scripts/read-context.mjs --store /workspace/.magichand <nodeId>',
    })
    expect(withCommand).toContain('Need another node\'s full result or context')
    expect(withCommand).toContain('scripts/read-context.mjs')
  })
})
