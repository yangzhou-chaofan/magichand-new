import { describe, expect, it } from 'vitest'
import type { SessionRecord, TaskNode } from '../shared/types'
import { renderTreeBoard } from '../server/tree-board'

const now = '2026-01-01T00:00:00.000Z'

const session: SessionRecord = {
  id: 'sess_1',
  dshSessionId: 'session-main',
  title: 'Project',
  createdAt: now,
  updatedAt: now,
}

function node(id: string, overrides: Partial<TaskNode> = {}): TaskNode {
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
    kind: 'task',
    ...overrides,
  }
}

describe('tree board', () => {
  it('shows active tasks with partial progress and full node details', () => {
    const running = node('task_running', {
      kind: 'task',
      status: 'running',
      title: 'Refactor parser',
      prompt: 'Refactor parser carefully',
      result: 'Halfway done',
      execDshSessionId: 'session-fork-1',
      forked: true,
      activity: [
        { id: '1', kind: 'tool', name: 'bash', detail: 'npm test', at: now },
      ],
      todos: [{ content: 'write tests', status: 'in_progress' }],
    })
    const done = node('task_done', {
      kind: 'task',
      status: 'done',
      title: 'Add endpoint',
      outcome: 'Endpoint added',
      result: 'Full endpoint implementation notes',
    })
    const board = renderTreeBoard(session, [done, running])
    expect(board).toContain('# Tree board: Project')
    expect(board).toContain('2 total, 1 active')
    expect(board).toContain('## Active tasks right now')
    expect(board).toContain('Refactor parser')
    expect(board).toContain('partial result: Halfway done')
    expect(board).toContain('working: bash · npm test')
    expect(board).toContain('Full endpoint implementation notes')
    expect(board).toContain('write tests')
  })

  it('lists mapped Cohub chat ids and the on-demand context helper', () => {
    const done = node('task_done', {
      execDshSessionId: 'session-fork-1',
      forked: true,
      result: 'Done result',
    })
    const board = renderTreeBoard(session, [done], {
      chats: {
        'session-fork-1': { cohubId: 'chat-fork-1', title: 'Sibling chat' },
      },
      storeDir: '/tmp/magichand-store',
      helperPath: '/repo/scripts/read-context.mjs',
    })
    expect(board).toContain('- chat: `chat-fork-1` — Sibling chat')
    expect(board).toContain("node /repo/scripts/read-context.mjs --store /tmp/magichand-store '<nodeId>'")
    expect(board).toContain("cohub spaces sessions turns ls <chatId> --json")
    const unmapped = renderTreeBoard(session, [node('task_no_chat')], {
      chats: {},
      storeDir: '/tmp/magichand-store',
      helperPath: '/repo/scripts/read-context.mjs',
    })
    expect(unmapped).toContain('- chat: (not mapped yet)')
  })

  it('renders result tables for artifacts', () => {
    const table = node('table_1', {
      kind: 'artifact',
      status: 'done',
      artifact: {
        kind: 'table',
        title: 'Plan table',
        columns: ['Step', 'Owner'],
        rows: [['build', 'neta']],
      },
    })
    const board = renderTreeBoard(session, [table])
    expect(board).toContain('result table: Plan table (1 × 2)')
    expect(board).toContain('columns: Step | Owner')
    expect(board).toContain('build | neta')
  })

  it('renders result links with their target', () => {
    const link = node('link_1', {
      kind: 'artifact',
      status: 'done',
      artifact: {
        kind: 'link',
        title: 'Dashboard preview',
        url: '/workspace/exports/dashboard.html',
        description: 'Open in browser',
      },
    })
    const board = renderTreeBoard(session, [link])
    expect(board).toContain('result link: Dashboard preview — /workspace/exports/dashboard.html')
    expect(board).toContain('description: Open in browser')
    expect(board).not.toContain('result table')
  })
})
