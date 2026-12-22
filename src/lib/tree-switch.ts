import type { SessionRecord } from '../../shared/types'

export type TreeSwitchDirection = 'up' | 'down'

export interface TreeSwitchSignal {
  token: number
  direction: TreeSwitchDirection
}

/**
 * Next active tree in the switcher order. ArrowDown moves forward, ArrowUp
 * moves backward, wrapping at both ends; from the forest index it enters at
 * the matching end.
 */
export function nextTreeId(
  sessions: readonly SessionRecord[],
  selectedSessionId: string | null,
  direction: TreeSwitchDirection,
): string | null {
  const active = sessions.filter((session) => !session.archivedAt)
  if (active.length === 0) return null
  const currentIndex = selectedSessionId
    ? active.findIndex((session) => session.id === selectedSessionId)
    : -1
  if (currentIndex < 0) return direction === 'down' ? active[0].id : active[active.length - 1].id
  const step = direction === 'down' ? 1 : -1
  return active[(currentIndex + step + active.length) % active.length].id
}
