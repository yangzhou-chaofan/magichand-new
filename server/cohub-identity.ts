import fs from 'node:fs'
import path from 'node:path'

/** Where a forked Cohub chat inherited its conversation from. */
export interface CohubForkSource {
  sessionId?: string
  cohubId: string
  turnId?: string
}

/** One Cohub chat recorded for a DSH session by the bridge shim. */
export interface CohubChatEntry {
  cohubId: string
  turnId?: string
  title?: string
  lastTurnAt?: string
  /** Latest prompt context size (uncached + cached input tokens) of this chat. */
  contextTokens?: number
  lastModel?: string
  lastProvider?: string
  /** Actual first request of the latest turn, not aggregated tool-loop usage. */
  firstRequest?: {
    model?: string
    provider?: string
    input: number
    cacheRead: number
    cacheWrite: number
    firstTokenMs?: number
  }
  forkedFrom?: CohubForkSource
}

/**
 * `connected`: the bridge mapped at least one chat to a DSH session.
 * `awaiting`: live mode with a bridge configured/map present but no chats yet.
 * `demo`: the app runs without DSH.
 * `local`: live mode without any Cohub bridge signal.
 */
export type CohubBridgeState = 'connected' | 'awaiting' | 'demo' | 'local'

export interface CohubIdentity {
  bridge: CohubBridgeState
  spaceId: string | null
  userUuid: string | null
  /** File name the shim writes, relative to the store directory. */
  mapFile: string
  updatedAt: string | null
  chatCount: number
  forkCount: number
  chats: Record<string, CohubChatEntry>
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalizeForkSource(value: unknown): CohubForkSource | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const cohubId = nonEmptyString(raw.cohubId)
  if (!cohubId) return undefined
  return {
    ...(nonEmptyString(raw.sessionId) ? { sessionId: nonEmptyString(raw.sessionId) } : {}),
    cohubId,
    ...(nonEmptyString(raw.turnId) ? { turnId: nonEmptyString(raw.turnId) } : {}),
  }
}

function firstRequest(value: unknown): CohubChatEntry['firstRequest'] {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  if (!valid(raw.input) || !valid(raw.cacheRead) || !valid(raw.cacheWrite)) return undefined
  return {
    model: nonEmptyString(raw.model), provider: nonEmptyString(raw.provider),
    input: raw.input, cacheRead: raw.cacheRead, cacheWrite: raw.cacheWrite,
    ...(valid(raw.firstTokenMs) ? { firstTokenMs: raw.firstTokenMs } : {}),
  }
}

/** Accept both the legacy string map values and the current object entries. */
export function normalizeChatEntry(value: unknown): CohubChatEntry | null {
  if (typeof value === 'string') {
    const cohubId = nonEmptyString(value)
    return cohubId ? { cohubId } : null
  }
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const cohubId = nonEmptyString(raw.cohubId)
  if (!cohubId) return null
  const forkedFrom = normalizeForkSource(raw.forkedFrom)
  const request = firstRequest(raw.firstRequest)
  const contextTokens =
    typeof raw.contextTokens === 'number' &&
    Number.isFinite(raw.contextTokens) &&
    raw.contextTokens > 0
      ? Math.round(raw.contextTokens)
      : undefined
  return {
    cohubId,
    ...(nonEmptyString(raw.turnId) ? { turnId: nonEmptyString(raw.turnId) } : {}),
    ...(nonEmptyString(raw.title) ? { title: nonEmptyString(raw.title) } : {}),
    ...(nonEmptyString(raw.lastTurnAt) ? { lastTurnAt: nonEmptyString(raw.lastTurnAt) } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
    ...(nonEmptyString(raw.lastModel) ? { lastModel: nonEmptyString(raw.lastModel) } : {}),
    ...(nonEmptyString(raw.lastProvider) ? { lastProvider: nonEmptyString(raw.lastProvider) } : {}),
    ...(request ? { firstRequest: request } : {}),
    ...(forkedFrom ? { forkedFrom } : {}),
  }
}

export function readCohubIdentity(
  storeDir: string,
  options: { mode?: 'live' | 'demo'; env?: NodeJS.ProcessEnv } = {},
): CohubIdentity {
  const env = options.env ?? process.env
  const mode = options.mode ?? (env.MAGICHAND_MODE === 'demo' ? 'demo' : 'live')
  const mapFile = 'cohub-session-map.json'
  const mapPath = path.join(storeDir, mapFile)
  let updatedAt: string | null = null
  let chats: Record<string, CohubChatEntry> = {}
  let mapExists = false

  try {
    const stat = fs.statSync(mapPath)
    updatedAt = stat.mtime.toISOString()
    mapExists = true
    const parsed: unknown = JSON.parse(fs.readFileSync(mapPath, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [dshSessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
        const entry = normalizeChatEntry(value)
        if (entry) chats[dshSessionId] = entry
      }
    }
  } catch {
    // Missing or mid-write map: report an empty map; the next refresh reads it.
  }

  const chatCount = Object.keys(chats).length
  const forkCount = Object.values(chats).filter((entry) => entry.forkedFrom).length
  const dshBin = (env.MAGICHAND_DSH_BIN ?? '').toLowerCase()
  const bridgeConfigured = dshBin.includes('cohub') || mapExists || Boolean(env.COHUB_SPACE_ID)
  let bridge: CohubBridgeState
  if (mode === 'demo') bridge = 'demo'
  else if (chatCount > 0) bridge = 'connected'
  else if (bridgeConfigured) bridge = 'awaiting'
  else bridge = 'local'

  return {
    bridge,
    spaceId: nonEmptyString(env.COHUB_SPACE_ID) ?? null,
    userUuid: nonEmptyString(env.COHUB_USER_UUID) ?? null,
    mapFile,
    updatedAt,
    chatCount,
    forkCount,
    chats,
  }
}
