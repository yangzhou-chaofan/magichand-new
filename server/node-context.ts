import type { ForestState, SessionRecord, TaskNode } from '../shared/types'
import type { CohubChatEntry, CohubForkSource } from './cohub-identity'
import { readCohubIdentity } from './cohub-identity'
import { readContextCommand } from './context-command'
import { boardPathFor } from './tree-board'

export interface NodeContextChat extends CohubChatEntry {
  forkedFrom?: CohubForkSource
}

export interface NodeContextPayload {
  node: TaskNode
  session: Pick<SessionRecord, 'id' | 'title' | 'dshSessionId'> | null
  chat: (NodeContextChat & { dshSessionId: string }) | null
  boardPath: string
  contextCommand: string
}

export function buildNodeContext(input: {
  state: Pick<ForestState, 'sessions' | 'nodes'>
  nodeId: string
  storeDir: string
  helperPath: string
  chats?: Record<string, CohubChatEntry>
}): NodeContextPayload | null {
  const node = input.state.nodes.find((item) => item.id === input.nodeId)
  if (!node) return null
  const session = input.state.sessions.find((item) => item.id === node.sessionId) ?? null
  const chats =
    input.chats ?? readCohubIdentity(input.storeDir, { mode: 'live' }).chats
  const chatEntry = node.execDshSessionId ? chats[node.execDshSessionId] ?? null : null
  const chat = node.execDshSessionId && chatEntry
    ? { dshSessionId: node.execDshSessionId, ...chatEntry }
    : null
  return {
    node,
    session: session
      ? { id: session.id, title: session.title, dshSessionId: session.dshSessionId }
      : null,
    chat,
    boardPath: boardPathFor(input.storeDir, node.sessionId),
    contextCommand: readContextCommand(input.storeDir, input.helperPath, node.id),
  }
}
