import { randomUUID } from 'node:crypto'
import type { SessionRecord, TaskNode } from '../shared/types'

export interface DispatchPlan {
  /** DSH session that will execute this node. Empty when the node must wait. */
  dshSessionId: string
  /** True when this differs from the tree's main DSH session. */
  forked: boolean
  /** Other nodes that are queued/running in the same project tree. */
  activeNodes: TaskNode[]
  /** Closest inherited DSH session before applying busy/unavailable fallbacks. */
  preferredDshSessionId: string
  /** True when every allowed parallel slot is busy, so the node stays queued. */
  queued: boolean
  /** True when an existing fork session outside the preferred ancestor was reused. */
  poolReused: boolean
}

/** Walk from the node's parent up the tree to find the closest execution session. */
export function findPreferredDshSessionId(
  node: TaskNode,
  session: SessionRecord,
  byId: Map<string, TaskNode>,
): string {
  const seen = new Set<string>([node.id])
  let parentId = node.parentId
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    const parent = byId.get(parentId)
    if (!parent) break
    if (parent.execDshSessionId) return parent.execDshSessionId
    parentId = parent.parentId
  }
  return session.dshSessionId
}

/** All execution sessions on the node's ancestor path, nearest first. */
function ancestorDshSessionIds(
  node: TaskNode,
  byId: Map<string, TaskNode>,
): string[] {
  const ids: string[] = []
  const seen = new Set<string>([node.id])
  let parentId = node.parentId
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    const parent = byId.get(parentId)
    if (!parent) break
    if (parent.execDshSessionId) ids.push(parent.execDshSessionId)
    parentId = parent.parentId
  }
  return ids
}

/**
 * A project should never be blocked by a running turn, but it should not grow
 * a new fork for every queued task either. Pick the execution session in this
 * order:
 *   1. the preferred ancestor (or interrupted) session when it is idle;
 *   2. any other idle session from the tree's fork pool (nearest ancestor
 *      first, then the most recently used idle fork);
 *   3. a new inherited fork while the tree is below its fork cap;
 *   4. otherwise leave the node queued until a running slot frees up.
 */
export function planExecution(input: {
  node: TaskNode
  session: SessionRecord
  sessionNodes: TaskNode[]
  busyDshSessionIds: Set<string>
  unavailableDshSessionIds: Set<string>
  newSessionId?: () => string
  /** Maximum live fork sessions allowed per tree (main session excluded). */
  maxForkSessions?: number
}): DispatchPlan {
  const { node, session, sessionNodes, busyDshSessionIds, unavailableDshSessionIds } = input
  const byId = new Map(sessionNodes.map((item) => [item.id, item]))
  // A continued task must prefer the DSH session that held the interrupted
  // work so the agent keeps that conversation's context. Fresh follow-ups keep
  // inheriting from their parent as before.
  const ownDshSessionId = node.resumeRequested ? node.execDshSessionId : undefined
  const preferredDshSessionId =
    ownDshSessionId ?? findPreferredDshSessionId(node, session, byId)
  const activeNodes = sessionNodes.filter(
    (item) =>
      item.id !== node.id && (item.status === 'queued' || item.status === 'running') && item.kind !== 'thought',
  )
  const available = (sessionId: string) =>
    Boolean(sessionId) &&
    !busyDshSessionIds.has(sessionId) &&
    !unavailableDshSessionIds.has(sessionId)
  const maxForkSessions = input.maxForkSessions ?? Number.POSITIVE_INFINITY
  // The cap bounds concurrent fork turns, not every chat ever created in the
  // tree. Older trees can already hold more fork chats than the cap, and
  // resumed tasks may need a replacement fork when their session is gone.
  const forkSessionIds = new Set<string>()
  for (const item of sessionNodes) {
    const sessionId = item.execDshSessionId
    if (sessionId && sessionId !== session.dshSessionId) forkSessionIds.add(sessionId)
  }
  const busyForkCount = [...forkSessionIds].filter((sessionId) =>
    busyDshSessionIds.has(sessionId),
  ).length
  const withinForkCapacity = busyForkCount < maxForkSessions
  const canRunOn = (sessionId: string) =>
    sessionId === session.dshSessionId || withinForkCapacity

  if (available(preferredDshSessionId) && canRunOn(preferredDshSessionId)) {
    return {
      dshSessionId: preferredDshSessionId,
      forked: preferredDshSessionId !== session.dshSessionId,
      activeNodes,
      preferredDshSessionId,
      queued: false,
      poolReused: false,
    }
  }

  // Reuse an idle fork instead of opening another chat. Prefer earlier
  // sessions on the ancestor path, then the most recently used idle fork.
  // A resumed node skips the pool: if its own interrupted session is not
  // available it needs a fresh fork carrying the preserved progress instead.
  const reuseCandidate = node.resumeRequested || !withinForkCapacity
    ? null
    : (() => {
    const tried = new Set<string>([preferredDshSessionId])
    for (const sessionId of ancestorDshSessionIds(node, byId)) {
      if (tried.has(sessionId)) continue
      tried.add(sessionId)
      if (available(sessionId)) return sessionId
    }
    const lastUsedAt = new Map<string, number>()
    for (let index = 0; index < sessionNodes.length; index += 1) {
      const sessionId = sessionNodes[index]?.execDshSessionId
      if (!sessionId || sessionId === session.dshSessionId) continue
      if (tried.has(sessionId)) continue
      lastUsedAt.set(sessionId, index)
    }
    const candidates = [...lastUsedAt.entries()]
      .filter(([sessionId]) => available(sessionId))
      .sort((a, b) => b[1] - a[1])
    return candidates[0]?.[0] ?? null
  })()

  if (reuseCandidate) {
    return {
      dshSessionId: reuseCandidate,
      forked: reuseCandidate !== session.dshSessionId,
      activeNodes,
      preferredDshSessionId,
      queued: false,
      poolReused: true,
    }
  }

  if (withinForkCapacity) {
    const dshSessionId = input.newSessionId?.() ?? `session-${randomUUID()}`
    return {
      dshSessionId,
      forked: dshSessionId !== session.dshSessionId,
      activeNodes,
      preferredDshSessionId,
      queued: false,
      poolReused: false,
    }
  }

  return {
    dshSessionId: '',
    forked: false,
    activeNodes,
    preferredDshSessionId,
    queued: true,
    poolReused: false,
  }
}
