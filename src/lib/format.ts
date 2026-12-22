import type { TaskNode, TaskStatus } from '../../shared/types'
import { deriveTaskTitle, stripMarkdown } from '../../shared/title'
import { activityLabel, describeActivity } from './activity'
import { isTableArtifact, linkTargetLabel } from './artifacts'

export const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: 'Queued',
  running: 'Working',
  done: 'Done',
  error: 'Failed',
  cancelled: 'Stopped',
}

export function statusLabel(status: TaskStatus): string {
  return STATUS_LABEL[status] ?? status
}

export function statusDotClass(status: TaskStatus): string {
  if (status === 'running') return 'is-live'
  if (status === 'queued') return 'is-warn'
  if (status === 'error') return 'is-error'
  if (status === 'done') return 'is-done'
  return ''
}

export function todoSummary(node: TaskNode): string {
  if (!node.todos.length) return ''
  const complete = node.todos.filter((todo) => todo.status === 'completed').length
  return `${complete}/${node.todos.length}`
}

export interface TaskCounts {
  total: number
  running: number
  queued: number
  done: number
  error: number
  cancelled: number
}

export function countTasks(nodes: TaskNode[]): TaskCounts {
  const counts: TaskCounts = {
    total: nodes.length,
    running: 0,
    queued: 0,
    done: 0,
    error: 0,
    cancelled: 0,
  }
  for (const node of nodes) counts[node.status] += 1
  return counts
}

export interface TreeStatusSummary {
  /** Aggregate status for the whole tree, or null when it has no nodes. */
  status: TaskStatus | null
  /** Short label such as "3 working", "1 queued" or the latest node's status. */
  label: string
  running: number
  queued: number
}

/**
 * A tree can run several parallel fork sessions at once, so the newest node is
 * not a reliable indicator of the tree's state. Prefer live counts over the
 * latest node's status.
 */
export function summarizeTreeStatus(nodes: TaskNode[]): TreeStatusSummary {
  const counts = countTasks(nodes)
  if (counts.running > 0) {
    return {
      status: 'running',
      label: `${counts.running} working`,
      running: counts.running,
      queued: counts.queued,
    }
  }
  if (counts.queued > 0) {
    return {
      status: 'queued',
      label: `${counts.queued} queued`,
      running: 0,
      queued: counts.queued,
    }
  }
  const latest = latestTask(nodes)
  if (!latest) return { status: null, label: '', running: 0, queued: 0 }
  return { status: latest.status, label: statusLabel(latest.status), running: 0, queued: 0 }
}

export type TaskPreviewTone = 'live' | 'queued' | 'result' | 'error' | 'stopped'

export interface TaskPreview {
  label: string
  text: string
  tone: TaskPreviewTone
}

/**
 * What the node is doing right now, or what it finished with. The forest map
 * uses this in both task cards and tree capsules, so a card never has to be
 * opened just to learn whether it is live and what came back.
 */
function summarizeResult(result: string): string {
  const clean = stripMarkdown(result.replace(/\[Result node:[^\]]*\]/g, ' '))
  if (!clean) return result.includes('[Result node:') ? 'Result node created.' : ''
  const match = /[。！？.!?]/.exec(clean.slice(0, 220))
  return match ? clean.slice(0, match.index + 1).trim() : clean.slice(0, 220).trim()
}

const taskPreviewCache = new WeakMap<TaskNode, TaskPreview>()

/**
 * Result summaries and card titles are derived from the same immutable node
 * snapshot in cards, tree pills, completion inbox and activity. Caching per
 * node object avoids repeatedly stripping large Markdown results on every
 * render/SSE update; reconciled unchanged nodes hit the cache.
 */
export function taskPreview(node: TaskNode): TaskPreview {
  const cached = taskPreviewCache.get(node)
  if (cached) return cached
  const preview = computeTaskPreview(node)
  taskPreviewCache.set(node, preview)
  return preview
}

function computeTaskPreview(node: TaskNode): TaskPreview {
  const kind = node.kind ?? 'task'
  if (kind === 'artifact') {
    if (node.artifact?.kind === 'link') {
      return {
        label: 'LINK',
        text: linkTargetLabel(node.artifact.url) || node.title,
        tone: 'result',
      }
    }
    return {
      label: 'TABLE',
      text: isTableArtifact(node.artifact)
        ? `${node.artifact.rows.length} rows × ${node.artifact.columns.length} columns`
        : node.title,
      tone: 'result',
    }
  }
  if (kind === 'thought') {
    return {
      label: 'THOUGHT',
      text: 'Free map node · no agent reply',
      tone: 'result',
    }
  }
  if (node.status === 'running') {
    const last = node.activity.at(-1)
    return {
      label: 'LIVE',
      text: last ? activityLabel(describeActivity(last)) : 'DSH is working…',
      tone: 'live',
    }
  }
  if (node.status === 'queued') {
    if (node.resumeRequested) {
      return {
        label: 'RESUME',
        text:
          kind === 'note'
            ? 'Continuing after restart — queued for the agent to read'
            : 'Continuing after restart — picking up from saved progress',
        tone: 'queued',
      }
    }
    return {
      label: 'QUEUE',
      text:
        kind === 'note'
          ? 'Queued for the agent to read'
          : 'Waiting for the next DSH turn',
      tone: 'queued',
    }
  }
  if (node.status === 'error') {
    return { label: 'ERROR', text: node.error || 'Task failed.', tone: 'error' }
  }
  if (node.status === 'cancelled') {
    const interrupted = node.finishReason === 'interrupted'
    return {
      label: interrupted ? 'INTERRUPTED' : 'STOPPED',
      text:
        (interrupted ? node.error ?? '' : '') ||
        stripMarkdown(node.outcome ?? '') ||
        summarizeResult(node.result) ||
        (interrupted ? 'Interrupted before completion.' : 'Stopped before completion.'),
      tone: 'stopped',
    }
  }
  return {
    label: kind === 'note' ? 'AGENT' : 'OUTCOME',
    text: stripMarkdown(node.outcome ?? '') || summarizeResult(node.result) || 'Done with no text result.',
    tone: 'result',
  }
}

/**
 * Headline shown on card faces. Working cards use the short, prompt-derived
 * title; finished cards should keep that same human wording instead of the
 * agent's formal intent rewrite, which reads like a report and is harder to
 * scan at a glance. Derive the title from the prompt so legacy nodes whose
 * stored title was clipped immediately show the complete wording too.
 */
const cardTitleCache = new WeakMap<TaskNode, string>()

export function cardTitle(node: TaskNode): string {
  const cached = cardTitleCache.get(node)
  if (cached !== undefined) return cached
  const title = computeCardTitle(node)
  cardTitleCache.set(node, title)
  return title
}

function computeCardTitle(node: TaskNode): string {
  const kind = node.kind ?? 'task'
  if (kind === 'artifact') {
    return (
      stripMarkdown(node.artifact?.title || node.title) ||
      (node.artifact?.kind === 'link' ? 'Result link' : 'Result table')
    )
  }
  const promptTitle = node.prompt.trim() ? deriveTaskTitle(node.prompt) : ''
  if (kind === 'thought') return promptTitle || stripMarkdown(node.title)
  if (node.status === 'done') {
    return promptTitle || stripMarkdown(node.title || node.summary || node.prompt)
  }
  return stripMarkdown(node.summary || promptTitle || node.title || node.prompt)
}

export function latestTask(nodes: TaskNode[]): TaskNode | undefined {
  let latest: TaskNode | undefined
  for (const node of nodes) {
    if ((node.kind ?? 'task') === 'artifact') continue
    if (!latest || Date.parse(node.createdAt) >= Date.parse(latest.createdAt)) latest = node
  }
  return latest
}

export function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return '—'
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))}ms`
  if (milliseconds < 60_000) return `${(milliseconds / 1000).toFixed(1)}s`
  const minutes = Math.floor(milliseconds / 60_000)
  const seconds = Math.round((milliseconds % 60_000) / 1000)
  return `${minutes}m ${seconds}s`
}

export function formatRelative(iso: string): string {
  const timestamp = Date.parse(iso)
  if (Number.isNaN(timestamp)) return '—'
  const delta = Date.now() - timestamp
  if (delta < 45_000) return 'just now'
  if (delta < 3_600_000) return `${Math.round(delta / 60_000)}m ago`
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)}h ago`
  return `${Math.round(delta / 86_400_000)}d ago`
}

export function shortId(value: string, head = 8, tail = 4): string {
  if (value.length <= head + tail + 1) return value
  return `${value.slice(0, head)}…${value.slice(-tail)}`
}

export function isActiveStatus(status: TaskStatus): boolean {
  return status === 'queued' || status === 'running'
}
