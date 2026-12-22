import { describe, expect, it } from 'vitest'
import type { TaskNode } from '../shared/types'
import {
  effectiveFoldedIds,
  printedNoteGroupParentIds,
} from '../src/lib/note-groups'

function node(
  id: string,
  parentId: string | null,
  overrides: Partial<TaskNode> = {},
): TaskNode {
  return {
    id,
    sessionId: 'session_1',
    parentId,
    title: id,
    prompt: id,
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
    ...overrides,
  }
}

const printed = { kind: 'note' as const, author: 'agent' as const }

const nodes = [
  node('root', null),
  node('group', 'root', printed),
  node('child-a', 'group', printed),
  node('child-b', 'group', printed),
  node('flat', 'root', printed),
  node('task-child', 'root'),
  node('nested-group', 'child-a', printed),
  node('nested-child', 'nested-group', printed),
]

describe('printed note groups', () => {
  it('finds printed-note parents with printed children only', () => {
    expect([...printedNoteGroupParentIds(nodes)].sort()).toEqual([
      'child-a',
      'group',
      'nested-group',
    ])
  })

  it('keeps printed groups expanded by default and only folds explicit ids', () => {
    expect([...effectiveFoldedIds(nodes, new Set(), new Set())].sort()).toEqual([])
    // Explicit user folds apply to ordinary nodes and printed groups alike.
    expect(
      [...effectiveFoldedIds(nodes, new Set(['root']), new Set())].sort(),
    ).toEqual(['root'])
    expect(
      [...effectiveFoldedIds(nodes, new Set(['group']), new Set())].sort(),
    ).toEqual(['group'])
    // Explicit folds are cleared when the same node is marked expanded.
    expect(
      [...effectiveFoldedIds(nodes, new Set(['group', 'root']), new Set(['group']))].sort(),
    ).toEqual(['root'])
  })
})
