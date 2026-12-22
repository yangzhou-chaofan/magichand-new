import type { TaskNode } from '../../shared/types'
import { usesFastModel } from '../../shared/task-model'
import '../fast-model.css'

export function FastModelBadge({ node, detail = false }: { node: TaskNode; detail?: boolean }) {
  if (!usesFastModel(node)) return null
  return (
    <span className="fast-model" aria-label="Fast model" title={`Fast · ${node.execModel}`}>
      <span className="fast-model__badge">F</span>
      {detail && <span className="fast-model__id">{node.execModel}</span>}
    </span>
  )
}
