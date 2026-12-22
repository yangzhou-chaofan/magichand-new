import type { TaskNode } from '../../shared/types'

/** Stable sort preserves insertion order for batches sharing a timestamp. */
export function nodeHistory<T extends Pick<TaskNode, 'id' | 'createdAt'>>(
  nodes: readonly T[], cursor: string | null,
) {
  const ordered = [...nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const index = ordered.findIndex(node => node.id === cursor)
  const position = index < 0 ? ordered.length - 1 : index
  return { latest: ordered.at(-1), previous: ordered[position - 1] }
}
