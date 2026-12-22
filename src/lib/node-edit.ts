import type { TaskNode, TaskNodeKind } from '../../shared/types'
import { isPrintedNote } from '../../shared/node-kind'

export type NodeEditOptions = { reevaluate?: boolean }

export function nodeKind(node: TaskNode): TaskNodeKind {
  return node.kind ?? 'task'
}

/** Every human-authored node has an input; result tables and printed notes are output. */
export function canEditNodeInput(node: TaskNode): boolean {
  return nodeKind(node) !== 'artifact' && !isPrintedNote(node)
}

/** A thought or a node that has not been dispatched to DSH yet. */
export function isDraftNode(node: TaskNode): boolean {
  const kind = nodeKind(node)
  if (kind === 'thought') return true
  return kind !== 'artifact' && node.status === 'queued'
}

/** A thought can be saved silently, or saved and sent to the agent in one step. */
export function canAskAgentAfterEdit(node: TaskNode): boolean {
  return nodeKind(node) === 'thought'
}

/** Terminal evaluations can be re-run in place with the revised input. */
export function canReevaluateNode(node: TaskNode): boolean {
  if (!canEditNodeInput(node)) return false
  if (canAskAgentAfterEdit(node)) return true
  return node.status === 'done' || node.status === 'error' || node.status === 'cancelled'
}

/** A task the user stopped on purpose; its progress is preserved for Resume. */
export function isStoppedNode(node: TaskNode): boolean {
  return node.status === 'cancelled' && node.finishReason === 'stopped'
}

/** Queued or running tasks and agent notes can be stopped by the user. */
export function canStopTask(node: TaskNode): boolean {
  const kind = nodeKind(node)
  if (kind === 'artifact' || kind === 'thought') return false
  return node.status === 'queued' || node.status === 'running'
}

/** A task the user stopped can be resumed from its saved progress. */
export function canResumeTask(node: TaskNode): boolean {
  const kind = nodeKind(node)
  if (kind === 'artifact' || kind === 'thought') return false
  return isStoppedNode(node)
}

/** Failed tasks and notes, plus runs interrupted by a server restart, can be re-queued. */
export function canRetryFailedNode(node: TaskNode): boolean {
  const kind = nodeKind(node)
  if (kind === 'artifact' || kind === 'thought') return false
  if (node.status === 'error') return true
  return node.status === 'cancelled' && node.finishReason === 'interrupted'
}

/** True when the stored result no longer matches the edited input. */
export function nodeInputIsStale(node: TaskNode): boolean {
  if (!canEditNodeInput(node) || isDraftNode(node)) return false
  return node.needsReevaluation === true
}

export function editHintForNode(node: TaskNode): string {
  if (canAskAgentAfterEdit(node)) {
    return 'Save refines the thought · Save & ask agent runs a DSH turn in this tree.'
  }
  if (isDraftNode(node)) {
    return 'This node is still queued — saving updates its input before the agent reads it.'
  }
  if (node.status === 'running') {
    return 'The current run still uses the previous input. Save now, then re-evaluate when it finishes.'
  }
  return 'Saving alone marks the current result as stale. Re-evaluate runs the agent again with the new input.'
}

export function editActionLabel(node: TaskNode): string {
  return canAskAgentAfterEdit(node) ? 'Save & ask agent' : 'Save & re-evaluate'
}

export function editResultToast(node: TaskNode, reevaluate: boolean): string {
  if (reevaluate) {
    if (node.status === 'queued') return 'Input updated — re-evaluation queued.'
    return 'Input updated.'
  }
  if (nodeInputIsStale(node)) {
    return node.status === 'running'
      ? 'Input saved — re-evaluate after this run finishes.'
      : 'Input saved — the current result may be stale. Re-evaluate when ready.'
  }
  return 'Node input updated.'
}