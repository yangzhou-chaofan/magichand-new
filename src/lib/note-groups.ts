import type { TaskNode } from '../../shared/types'
import { isPrintedNote } from '../../shared/node-kind'

/**
 * Printed note parents with at least one printed-note child. They render as
 * collapsible groups, expanded by default; users can still fold a specific
 * group on demand.
 */
export function printedNoteGroupParentIds(
  nodes: readonly Pick<TaskNode, 'id' | 'parentId' | 'kind' | 'author'>[],
): Set<string> {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const parents = new Set<string>()
  for (const node of nodes) {
    if (!node.parentId) continue
    const parent = byId.get(node.parentId)
    if (parent && isPrintedNote(parent)) parents.add(parent.id)
  }
  return parents
}

/**
 * Folded ids for display: only what the user explicitly folded (and did not
 * later expand). Printed note groups are expanded by default, so `nodes` no
 * longer contributes implicit folds; `unfoldedIds` can still override any
 * explicit folded id when a caller tracks expanded toggles separately.
 */
export function effectiveFoldedIds(
  _nodes: readonly Pick<TaskNode, 'id' | 'parentId' | 'kind' | 'author'>[],
  foldedIds: ReadonlySet<string>,
  unfoldedIds: ReadonlySet<string> = new Set(),
): Set<string> {
  const next = new Set(foldedIds)
  for (const id of unfoldedIds) next.delete(id)
  return next
}
