import { describe, expect, it } from 'vitest'
import type { SessionRecord, TaskNode } from '../shared/types'
import { findPreferredDshSessionId, planExecution } from '../server/dispatch-plan'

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

describe('execution session planning', () => {
  it('uses the main DSH session when it is idle', () => {
    const root = node('root')
    const next = node('next', { parentId: 'root', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [root, next],
      busyDshSessionIds: new Set(),
      unavailableDshSessionIds: new Set(),
    })
    expect(plan).toMatchObject({
      dshSessionId: 'session-main',
      forked: false,
      preferredDshSessionId: 'session-main',
    })
    expect(plan.activeNodes).toHaveLength(0)
  })

  it('forks a new inherited session when the main session is busy', () => {
    const running = node('running', { status: 'running' })
    const next = node('next', { parentId: 'running', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [running, next],
      busyDshSessionIds: new Set(['session-main']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-1',
    })
    expect(plan.dshSessionId).toBe('session-fork-1')
    expect(plan.forked).toBe(true)
    expect(plan.activeNodes.map((item) => item.id)).toEqual(['running'])
  })

  it('reuses a parent fork session when it is idle, and forks again when busy', () => {
    const running = node('running', { status: 'running' })
    const parentFork = node('forked', {
      status: 'done',
      execDshSessionId: 'session-fork-1',
      forked: true,
    })
    const next = node('next', { parentId: 'forked', status: 'queued' })
    const idle = planExecution({
      node: next,
      session,
      sessionNodes: [running, parentFork, next],
      busyDshSessionIds: new Set(['session-main']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-2',
    })
    expect(idle.dshSessionId).toBe('session-fork-1')
    expect(idle.forked).toBe(true)

    const busy = planExecution({
      node: next,
      session,
      sessionNodes: [running, parentFork, next],
      busyDshSessionIds: new Set(['session-main', 'session-fork-1']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-2',
    })
    expect(busy.dshSessionId).toBe('session-fork-2')
    expect(busy.forked).toBe(true)
  })

  it('finds the closest ancestor execution session through thoughts', () => {
    const root = node('root', { execDshSessionId: 'session-fork-1', forked: true })
    const thought = node('thought', { kind: 'thought', parentId: 'root', status: 'done' })
    const note = node('note', { kind: 'note', parentId: 'thought', status: 'queued' })
    const nodes = [root, thought, note]
    expect(findPreferredDshSessionId(note, session, new Map(nodes.map((n) => [n.id, n])))).toBe(
      'session-fork-1',
    )
  })

  it('forks instead of failing when the preferred session is unavailable', () => {
    const root = node('root')
    const next = node('next', { parentId: 'root', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [root, next],
      busyDshSessionIds: new Set(),
      unavailableDshSessionIds: new Set(['session-main']),
      newSessionId: () => 'session-fork-3',
    })
    expect(plan.dshSessionId).toBe('session-fork-3')
    expect(plan.forked).toBe(true)
  })

  it('reuses an idle fork from another branch instead of opening a new one', () => {
    const mainWork = node('main_work', { status: 'running', execDshSessionId: 'session-main' })
    const oldBranch = node('old_branch', {
      parentId: 'main_work',
      status: 'done',
      execDshSessionId: 'session-fork-1',
      forked: true,
    })
    const next = node('next', { parentId: 'main_work', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [mainWork, oldBranch, next],
      busyDshSessionIds: new Set(['session-main']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-2',
      maxForkSessions: 2,
    })
    expect(plan.dshSessionId).toBe('session-fork-1')
    expect(plan.forked).toBe(true)
    expect(plan.poolReused).toBe(true)
    expect(plan.queued).toBe(false)
  })

  it('prefers an idle ancestor session over an unrelated idle fork', () => {
    const mainWork = node('main_work', { status: 'running', execDshSessionId: 'session-main' })
    const idleAncestor = node('ancestor', {
      parentId: 'main_work',
      status: 'done',
      execDshSessionId: 'session-fork-ancestor',
      forked: true,
    })
    const busyParent = node('busy_parent', {
      parentId: 'ancestor',
      status: 'running',
      execDshSessionId: 'session-fork-busy',
      forked: true,
    })
    const unrelated = node('unrelated', {
      parentId: 'main_work',
      status: 'done',
      execDshSessionId: 'session-fork-other',
      forked: true,
    })
    const next = node('next', { parentId: 'busy_parent', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [mainWork, idleAncestor, busyParent, unrelated, next],
      busyDshSessionIds: new Set(['session-main', 'session-fork-busy']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-new',
      maxForkSessions: 3,
    })
    expect(plan.dshSessionId).toBe('session-fork-ancestor')
    expect(plan.poolReused).toBe(true)
    expect(plan.queued).toBe(false)
  })

  it('leaves the node queued when the tree is at its fork cap and all slots are busy', () => {
    const mainWork = node('main_work', { status: 'running', execDshSessionId: 'session-main' })
    const runningFork = node('running_fork', {
      parentId: 'main_work',
      status: 'running',
      execDshSessionId: 'session-fork-1',
      forked: true,
    })
    const next = node('next', { parentId: 'main_work', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [mainWork, runningFork, next],
      busyDshSessionIds: new Set(['session-main', 'session-fork-1']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-2',
      maxForkSessions: 1,
    })
    expect(plan.queued).toBe(true)
    expect(plan.dshSessionId).toBe('')
  })

  it('does not count unavailable forks against the cap', () => {
    const mainWork = node('main_work', { status: 'running', execDshSessionId: 'session-main' })
    const staleFork = node('stale_fork', {
      parentId: 'main_work',
      status: 'done',
      execDshSessionId: 'session-fork-stale',
      forked: true,
    })
    const next = node('next', { parentId: 'main_work', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [mainWork, staleFork, next],
      busyDshSessionIds: new Set(['session-main']),
      unavailableDshSessionIds: new Set(['session-fork-stale']),
      newSessionId: () => 'session-fork-replacement',
      maxForkSessions: 1,
    })
    expect(plan.dshSessionId).toBe('session-fork-replacement')
    expect(plan.queued).toBe(false)
  })
})

describe('fork capacity counts concurrent forks', () => {
  it('lets a resumed task open a replacement fork even when old forks exceed the cap', () => {
    const main = node('main', { status: 'running', execDshSessionId: 'session-main' })
    const oldForks = [1, 2, 3, 4].map((index) =>
      node(`old_${index}`, {
        parentId: 'main',
        status: 'done',
        execDshSessionId: `session-fork-${index}`,
        forked: true,
      }),
    )
    const resumed = node('resumed', {
      parentId: 'old_1',
      status: 'queued',
      execDshSessionId: 'session-fork-1',
      forked: true,
      resumeRequested: true,
      resumeReason: 'stopped',
    })
    const plan = planExecution({
      node: resumed,
      session,
      sessionNodes: [main, ...oldForks, resumed],
      busyDshSessionIds: new Set(['session-main']),
      unavailableDshSessionIds: new Set(['session-fork-1']),
      newSessionId: () => 'session-fork-replacement',
      maxForkSessions: 3,
    })
    expect(plan.queued).toBe(false)
    expect(plan.dshSessionId).toBe('session-fork-replacement')
    expect(plan.forked).toBe(true)
  })

  it('still queues forked work when the concurrent fork slots are full', () => {
    const main = node('main', { status: 'running', execDshSessionId: 'session-main' })
    const busyForks = [1, 2].map((index) =>
      node(`busy_${index}`, {
        parentId: 'main',
        status: 'running',
        execDshSessionId: `session-fork-${index}`,
        forked: true,
      }),
    )
    const idleFork = node('idle', {
      parentId: 'main',
      status: 'done',
      execDshSessionId: 'session-fork-3',
      forked: true,
    })
    const next = node('next', { parentId: 'main', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [main, ...busyForks, idleFork, next],
      busyDshSessionIds: new Set(['session-main', 'session-fork-1', 'session-fork-2']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-4',
      maxForkSessions: 2,
    })
    expect(plan.queued).toBe(true)
  })
  it('ignores busy forks that belong to other trees', () => {
    const mainWork = node('main', { status: 'running', execDshSessionId: 'session-main' })
    const next = node('next', { parentId: 'main', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [mainWork, next],
      busyDshSessionIds: new Set(['session-main', 'session-other-tree-fork']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-fork-new',
      maxForkSessions: 1,
    })
    expect(plan.queued).toBe(false)
    expect(plan.dshSessionId).toBe('session-fork-new')
  })
})

describe('model-aware session routing', () => {
  const daily = { model: 'deepseek-flash', provider: 'cohub' }
  const fast = { model: 'gpt-6.3-astra', provider: 'cohub' }
  const main = node('a', { execDshSessionId: session.dshSessionId, execModel: daily.model })
  const fork = node('b', { parentId: 'a', execDshSessionId: 'fast-chat', execModel: fast.model })
  const follow = node('c', { status: 'queued', parentId: 'b' })
  const input = {
    node: follow, session, sessionNodes: [main, fork, follow], target: daily,
    busyDshSessionIds: new Set<string>(), unavailableDshSessionIds: new Set<string>(),
    maxForkSessions: 1, newSessionId: () => 'new',
  }
  it('returns to the original main chat after A → B → A, even at fork capacity', () => {
    expect(planExecution({ ...input, busyDshSessionIds: new Set(['fast-chat']) }))
      .toMatchObject({ dshSessionId: session.dshSessionId, poolReused: true, queued: false })
  })
  it('never copies a mismatched chat and never borrows an unrelated unknown fork', () => {
    const unknown = node('other', { execDshSessionId: 'other' })
    const plan = planExecution({ ...input, sessionNodes: [unknown, fork, follow] })
    expect(plan).toMatchObject({ dshSessionId: 'new', compactReset: true, poolReused: false })
  })
  it('honors the provider and uses actual settled model over the intended model', () => {
    const ctx = { tokens: 500, lastModel: daily.model, lastProvider: 'elsewhere' }
    const isolated = { ...input, sessionNodes: [fork, follow] }
    expect(planExecution({ ...isolated, sessionContext: { 'fast-chat': ctx } }).compactReset).toBe(true)
    expect(planExecution({ ...isolated, sessionContext: { 'fast-chat': { ...ctx, lastProvider: 'cohub' } } })
      .dshSessionId).toBe('fast-chat')
  })
  it('uses the in-flight model and preserves native fork for compatible concurrent work', () => {
    const base = {
      ...input, sessionNodes: [{ ...fork, status: 'running' as const }, follow], maxForkSessions: 2,
      busyDshSessionIds: new Set(['fast-chat']),
      sessionContext: { 'fast-chat': { tokens: 100, lastModel: daily.model } },
    }
    expect(planExecution(base)).toMatchObject({ dshSessionId: 'new', compactReset: true })
    expect(planExecution({ ...base, target: fast })).toMatchObject({ dshSessionId: 'new', compactReset: false })
  })
  it('respects one shared fork cap and avoids a dead queue in serial mode', () => {
    const blocked = { ...input, target: fast, busyDshSessionIds: new Set(['fast-chat']) }
    expect(planExecution(blocked).queued).toBe(true)
    expect(planExecution({ ...input, target: fast, maxForkSessions: 0 }).dshSessionId).toBe(session.dshSessionId)
  })
  it('prefers a matching session to an unknown ancestor but preserves legacy imports', () => {
    const legacy = { ...fork, execModel: undefined }
    expect(planExecution({ ...input, sessionNodes: [main, legacy, follow] }).dshSessionId).toBe(session.dshSessionId)
    expect(planExecution({ ...input, sessionNodes: [legacy, follow] }).dshSessionId).toBe('fast-chat')
  })
  it('applies context limits before reuse and never selects a different tree from the map', () => {
    const ctx = { tokens: 500, lastModel: daily.model, lastProvider: 'cohub' }
    expect(planExecution({ ...input, maxContextTokens: 400,
      sessionContext: { [session.dshSessionId]: ctx, foreign: { ...ctx, tokens: 1 } },
    })).toMatchObject({ dshSessionId: 'new', compactReset: true })
  })
  it('does not switch a resumed run to an unrelated matching chat', () => {
    const resumed = { ...follow, execDshSessionId: 'fast-chat', resumeRequested: true }
    expect(planExecution({ ...input, node: resumed })).toMatchObject({ dshSessionId: 'new', compactReset: true })
    expect(planExecution({ ...input, node: resumed, target: fast }).dshSessionId).toBe('fast-chat')
  })
})

describe('context-budget rotation', () => {
  it('replaces an over-budget preferred chat with a fresh compact session', () => {
    const main = node('main', { status: 'running', execDshSessionId: 'session-main' })
    const next = node('next', { parentId: 'main', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [main, next],
      busyDshSessionIds: new Set(),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-compact',
      maxContextTokens: 120_000,
      sessionContext: { 'session-main': { tokens: 180_000 } },
    })
    expect(plan.dshSessionId).toBe('session-compact')
    expect(plan.compactReset).toBe(true)
    expect(plan.forked).toBe(true)
    expect(plan.poolReused).toBe(false)
  })

  it('rotates a large chat only when it has been idle beyond the cold window', () => {
    const main = node('main', { status: 'done', execDshSessionId: 'session-main' })
    const next = node('next', { parentId: 'main', status: 'queued' })
    const now = Date.parse('2026-01-10T12:00:00Z')
    const cold = planExecution({
      node: next,
      session,
      sessionNodes: [main, next],
      busyDshSessionIds: new Set(),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-cold',
      maxContextTokens: 500_000,
      coldSessionMinTokens: 40_000,
      coldSessionIdleMs: 60 * 60 * 1000,
      now,
      sessionContext: {
        'session-main': { tokens: 60_000, lastUsedAt: '2026-01-10T09:00:00Z' },
      },
    })
    expect(cold.compactReset).toBe(true)
    expect(cold.dshSessionId).toBe('session-cold')

    const warm = planExecution({
      node: next,
      session,
      sessionNodes: [main, next],
      busyDshSessionIds: new Set(),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-new',
      maxContextTokens: 500_000,
      coldSessionMinTokens: 40_000,
      coldSessionIdleMs: 60 * 60 * 1000,
      now,
      sessionContext: {
        'session-main': { tokens: 60_000, lastUsedAt: '2026-01-10T11:50:00Z' },
      },
    })
    expect(warm.compactReset).toBe(false)
    expect(warm.dshSessionId).toBe('session-main')
  })

  it('skips over-budget idle forks when reusing the pool', () => {
    const main = node('main', { status: 'running', execDshSessionId: 'session-main' })
    const hugeFork = node('huge', {
      parentId: 'main',
      status: 'done',
      execDshSessionId: 'session-fork-huge',
      forked: true,
    })
    const smallFork = node('small', {
      parentId: 'main',
      status: 'done',
      execDshSessionId: 'session-fork-small',
      forked: true,
    })
    const next = node('next', { parentId: 'main', status: 'queued' })
    const plan = planExecution({
      node: next,
      session,
      sessionNodes: [main, hugeFork, smallFork, next],
      busyDshSessionIds: new Set(['session-main']),
      unavailableDshSessionIds: new Set(),
      newSessionId: () => 'session-new',
      maxForkSessions: 3,
      maxContextTokens: 120_000,
      sessionContext: {
        'session-fork-huge': { tokens: 300_000 },
        'session-fork-small': { tokens: 25_000 },
      },
    })
    expect(plan.queued).toBe(false)
    expect(plan.dshSessionId).toBe('session-fork-small')
    expect(plan.poolReused).toBe(true)
  })
})
