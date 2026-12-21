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
