import type { TaskNodeAuthor, TaskNodeKind } from './types'

/**
 * True for compact bullet-style notes printed by an agent (`magic-notes`).
 * They are output, not a human note or a runnable task.
 */
export function isPrintedNote(node: {
  kind?: TaskNodeKind
  author?: TaskNodeAuthor
}): boolean {
  return node.kind === 'note' && node.author === 'agent'
}
