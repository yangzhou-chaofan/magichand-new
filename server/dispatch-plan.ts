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
  /**
   * True when the new session must start without inheriting the old chat's
   * raw history (context budget / cold-cache reset). The prompt still carries
   * the compact tree outline, active tasks, recent results and board path.
   */
  compactReset: boolean
}

export interface SessionContextInfo {
  /** Estimated prompt context of the chat after its latest turn. */
  tokens: number
  /** ISO time of the latest settled turn, used for cold-cache detection. */
  lastUsedAt?: string
  lastModel?: string
  lastProvider?: string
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
 *   1. an eligible preferred session, then ancestors, then recent workers;
 *   2. for model-aware bridges prefer exact matches across those tiers,
 *      falling back only to an unclassified preferred chat;
 *   3. a new fork (compact on model mismatch or rotation) below the cap;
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
  /** Estimated context size per DSH session, used to bound growing chats. */
  sessionContext?: Record<string, SessionContextInfo | undefined>
  /** Only adapters that can select the model for each prompt opt in. */
  target?: { model: string; provider: string }
  /** Rotate to a compact fresh chat above this context size. Infinity disables. */
  maxContextTokens?: number
  /** Rotate a large chat when it has been idle longer than this (ms). */
  coldSessionIdleMs?: number
  /** Only apply cold-cache rotation to sessions at least this large. */
  coldSessionMinTokens?: number
  /** Clock for cold-cache checks (tests can pass a fixed time). */
  now?: number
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
  const maxContextTokens = input.maxContextTokens ?? Number.POSITIVE_INFINITY
  const coldSessionIdleMs = input.coldSessionIdleMs ?? Number.POSITIVE_INFINITY
  const coldSessionMinTokens = input.coldSessionMinTokens ?? Number.POSITIVE_INFINITY
  const now = input.now ?? Date.now()
  // A long-lived chat becomes expensive to keep in cache and to re-upload
  // after the provider cache expires. Treat over-budget or cold large chats as
  // unavailable for reuse; the caller then starts a fresh compact chat instead
  // of native-forking the huge transcript.
  const overBudget = (sessionId: string): boolean => {
    const info = input.sessionContext?.[sessionId]
    if (!info) return false
    const tokens = Number.isFinite(info.tokens) ? info.tokens : 0
    if (tokens > maxContextTokens) return true
    if (tokens >= coldSessionMinTokens && info.lastUsedAt) {
      const lastUsed = Date.parse(info.lastUsedAt)
      if (Number.isFinite(lastUsed) && now - lastUsed > coldSessionIdleMs) return true
    }
    return false
  }
  const preferredOverBudget = overBudget(preferredDshSessionId)
  // The cap bounds concurrent fork turns, not every chat ever created in the
  // tree. Older trees can already hold more fork chats than the cap, and
  // resumed tasks may need a replacement fork when their session is gone.
  const forkSessionIds = new Set<string>()
  for (const item of sessionNodes) {
    const sessionId = item.execDshSessionId
    if (sessionId && sessionId !== session.dshSessionId) {
      // Insertion order is the recency fallback when telemetry is missing.
      forkSessionIds.delete(sessionId)
      forkSessionIds.add(sessionId)
    }
  }
  const busyForkCount = [...forkSessionIds].filter((sessionId) =>
    busyDshSessionIds.has(sessionId),
  ).length
  const withinForkCapacity = busyForkCount < maxForkSessions
  const canRunOn = (sessionId: string) =>
    sessionId === session.dshSessionId || withinForkCapacity

  // A live parent may still have the *previous* model in the settled-turn
  // map. Use its dispatch snapshot first so simultaneous A/B requests never
  // native-fork a mismatched transcript while the first turn is in flight.
  const lastRun = new Map<string, TaskNode>()
  for (const item of sessionNodes) {
    const id = item.execDshSessionId
    if (!id || !item.execModel) continue
    const prior = lastRun.get(id)
    if (!prior || (item.startedAt ?? item.createdAt) >= (prior.startedAt ?? prior.createdAt)) {
      lastRun.set(id, item)
    }
  }
  const affinity = (id: string): 'match' | 'unknown' | 'different' => {
    if (!input.target) return 'match'
    const info = input.sessionContext?.[id]
    const run = lastRun.get(id)
    const live = run && (run.status === 'running' || run.status === 'queued')
    const model = live ? run.execModel : info?.lastModel ?? run?.execModel
    if (!model) return 'unknown'
    if (model !== input.target.model) return 'different'
    if (info?.lastProvider && info.lastProvider !== input.target.provider) return 'different'
    return 'match'
  }
  const eligible = (id: string) => available(id) && canRunOn(id) && !overBudget(id)
  const preferredAffinity = affinity(preferredDshSessionId)
  const preferredReady = eligible(preferredDshSessionId)
  const reuse = (id: string): DispatchPlan => ({
    dshSessionId: id,
    forked: id !== session.dshSessionId,
    activeNodes,
    preferredDshSessionId,
    queued: false,
    poolReused: id !== preferredDshSessionId,
    compactReset: false,
  })
  if (preferredReady && preferredAffinity === 'match') return reuse(preferredDshSessionId)

  // Resume never borrows an unrelated conversation. The main chat is a
  // valid return route for A -> B -> A, even when every fork slot is busy.
  if (!node.resumeRequested) {
    const recent = [...forkSessionIds].reverse()
    if (input.target) {
      if (affinity(session.dshSessionId) === 'match') recent.push(session.dshSessionId)
      const usedAt = (id: string) => Date.parse(input.sessionContext?.[id]?.lastUsedAt ?? '') || 0
      recent.sort((a, b) => usedAt(b) - usedAt(a))
    }
    const candidates = new Set([...ancestorDshSessionIds(node, byId), ...recent])
    candidates.delete(preferredDshSessionId)
    for (const id of candidates) {
      if (eligible(id) && affinity(id) === 'match') return reuse(id)
    }
  }
  // Empty/imported main chats and legacy mappings without telemetry must
  // still work. Never borrow an unknown worker for a known model switch.
  if (preferredReady && preferredAffinity === 'unknown') return reuse(preferredDshSessionId)
  // Explicit serial mode cannot open a replacement: avoid waiting forever
  // for a fork slot that does not exist. Keep the original main chat.
  if (input.target && maxForkSessions === 0 && available(session.dshSessionId)) {
    return reuse(session.dshSessionId)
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
      compactReset: preferredOverBudget || preferredAffinity !== 'match',
    }
  }

  return {
    dshSessionId: '',
    forked: false,
    activeNodes,
    preferredDshSessionId,
    queued: true,
    poolReused: false,
    compactReset: false,
  }
}
