import type { TaskNode } from './types'

/** Both the Fast preset and a direct selection of this model count. */
export const FAST_MODEL_ID = 'gpt-6.3-astra'

export function usesFastModel(node: Pick<TaskNode, 'execModel'>): boolean {
  return node.execModel === FAST_MODEL_ID
}
