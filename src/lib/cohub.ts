import type { SessionRecord, TaskNode } from '../../shared/types'

export interface CohubForkSource {
  sessionId?: string
  cohubId: string
  turnId?: string
}

export interface CohubChatEntry {
  cohubId: string
  turnId?: string
  title?: string
  lastTurnAt?: string
  contextTokens?: number
  forkedFrom?: CohubForkSource
}

export type CohubBridgeState = 'connected' | 'awaiting' | 'demo' | 'local'

export interface CohubIdentity {
  bridge: CohubBridgeState
  spaceId: string | null
  userUuid: string | null
  mapFile: string
  updatedAt: string | null
  chatCount: number
  forkCount: number
  chats: Record<string, CohubChatEntry>
}

export interface TreeLineageChat {
  dshSessionId: string
  role: 'main' | 'fork'
  entry: CohubChatEntry | null
  displayTitle: string
  /** Nodes whose execution ran in this chat, oldest first. */
  nodes: TaskNode[]
  /** For forks: whether the recorded source is the tree's main chat. */
  origin: 'main' | 'fork' | 'unknown'
}

export interface TreeLineage {
  main: TreeLineageChat
  forks: TreeLineageChat[]
}

export async function fetchCohubIdentity(signal?: AbortSignal): Promise<CohubIdentity> {
  const response = await fetch('/api/cohub', { signal, cache: 'no-store' })
  if (!response.ok) {
    throw new Error(`Cohub identity is unavailable (HTTP ${response.status}).`)
  }
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) {
    throw new Error('Cohub identity endpoint is not available yet. Restart Magic Hand to enable it.')
  }
  return (await response.json()) as CohubIdentity
}

/** Shorten a UUID-like id for labels while keeping it recognizable. */
export function shortId(value: string | null | undefined): string {
  if (!value) return '—'
  return value.length > 12 ? `${value.slice(0, 8)}…` : value
}

/**
 * Map a Magic Hand tree onto its Cohub chats:
 * the main DSH session ↔ main Chat, plus one branch per fork session used by
 * any node in the tree. Missing map entries are kept so un-mapped forks remain
 * visible instead of silently disappearing.
 */
export function buildTreeLineage(
  session: SessionRecord,
  nodes: TaskNode[],
  identity: Pick<CohubIdentity, 'chats'> | null,
): TreeLineage {
  const chats = identity?.chats ?? {}
  const sessionNodes = nodes.filter((node) => node.sessionId === session.id)
  const mainEntry = chats[session.dshSessionId] ?? null
  const mainNodes = sessionNodes
    .filter((node) => node.execDshSessionId === session.dshSessionId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const main: TreeLineageChat = {
    dshSessionId: session.dshSessionId,
    role: 'main',
    entry: mainEntry,
    displayTitle: session.title,
    nodes: mainNodes,
    origin: 'main',
  }

  const forkNodes = new Map<string, TaskNode[]>()
  for (const node of sessionNodes) {
    const exec = node.execDshSessionId
    if (!exec || exec === session.dshSessionId) continue
    const list = forkNodes.get(exec) ?? []
    list.push(node)
    forkNodes.set(exec, list)
  }

  const forks: TreeLineageChat[] = []
  for (const [dshSessionId, rawNodes] of forkNodes) {
    const forkBranchNodes = rawNodes.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const entry = chats[dshSessionId] ?? null
    let origin: TreeLineageChat['origin'] = 'unknown'
    if (entry?.forkedFrom) {
      const source = entry.forkedFrom
      if (
        source.sessionId === session.dshSessionId ||
        (mainEntry && source.cohubId === mainEntry.cohubId)
      ) {
        origin = 'main'
      } else {
        origin = 'fork'
      }
    }
    forks.push({
      dshSessionId,
      role: 'fork',
      entry,
      displayTitle: entry?.title || forkBranchNodes[0]?.title || 'Fork chat',
      nodes: forkBranchNodes,
      origin,
    })
  }
  forks.sort((a, b) => {
    const at = a.nodes[0]?.createdAt ?? ''
    const bt = b.nodes[0]?.createdAt ?? ''
    return at.localeCompare(bt)
  })

  return { main, forks }
}

export const COHUB_BRIDGE_LABELS: Record<CohubBridgeState, string> = {
  connected: 'Connected',
  awaiting: 'Awaiting chats',
  demo: 'Demo mode',
  local: 'Not configured',
}

export function cohubBridgeDot(bridge: CohubBridgeState): string {
  if (bridge === 'connected') return 'is-live'
  if (bridge === 'awaiting') return 'is-warn'
  if (bridge === 'demo') return 'is-demo'
  return 'is-done'
}

export {
  normalizeCohubChatRef as parseCohubChatRef,
  parseCohubChatLink,
} from '../../shared/cohub-link'
