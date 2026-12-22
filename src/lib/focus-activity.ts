import type { TaskActivity } from '../../shared/types'
import { activityLabel, describeActivity } from './activity'

export interface FocusActivityItem {
  id: string
  at: string
  action: string
  target?: string
  /** Why the agent took this step, from its reasoning or active plan item. */
  reason?: string
  /** Human-readable label shown in Focus, e.g. "Running tests". */
  label: string
  /** How many consecutive identical steps this entry represents. */
  count: number
}

/**
 * Newest-first readable activity log for the Focus detail view. Raw tool
 * commands are translated into plain-language actions, and consecutive
 * identical steps collapse into one row with a repeat count.
 */
export function focusActivityLog(activity: TaskActivity[], limit = 8): FocusActivityItem[] {
  if (limit <= 0 || activity.length === 0) return []
  const items: FocusActivityItem[] = []
  let index = activity.length - 1
  let previousKey = ''
  while (index >= 0 && items.length < limit) {
    const entry = activity[index]
    const summary = describeActivity(entry)
    const key = `${summary.action}|${summary.target ?? ''}`
    let count = 1
    while (index - 1 >= 0) {
      const previous = activity[index - 1]
      const previousSummary = describeActivity(previous)
      const previousStepKey = `${previousSummary.action}|${previousSummary.target ?? ''}`
      if (previousStepKey !== key) break
      count += 1
      index -= 1
    }
    if (key !== previousKey) {
      items.push({
        id: entry.id,
        at: entry.at,
        action: summary.action,
        target: summary.target,
        ...(entry.reason ? { reason: entry.reason } : {}),
        label: activityLabel(summary),
        count,
      })
    }
    previousKey = key
    index -= 1
  }
  return items
}
