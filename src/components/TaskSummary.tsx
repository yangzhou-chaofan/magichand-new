import type { CSSProperties } from 'react'
import type { TaskNode } from '../../shared/types'
import { cardTitle, statusLabel, taskPreview, todoSummary } from '../lib/format'
import { stripMarkdown } from '../../shared/title'
import { isPrintedNote } from '../../shared/node-kind'
import { cardResult, resultLineLimits } from '../lib/card-detail'
import { isExternalLink, linkTargetLabel } from '../lib/artifacts'
import { useLiveClock } from '../hooks/useLiveClock'
import {
  completedDurationMs,
  completionAgeMs,
  completionTitle,
  formatResponseAge,
  formatWorkingTime,
  latestResponseAgeMs,
  timingTitle,
  workingElapsedMs,
} from '../lib/timing'
import { ArtifactTable } from './ArtifactTable'
import { FastModelBadge } from './FastModelBadge'
import { TaskCost } from './TaskCost'
import { PaperclipIcon } from './Icons'
import '../card-symbol.css'
import '../agent-node.css'
import '../timing.css'

interface TaskSummaryProps {
  node: TaskNode
  index: number
  className?: string
  /** Scaled plate dimensions, used to budget text lines independently of scale. */
  width?: number
  height?: number
  scale?: number
  /** Marks the tree's current (latest) node. Rendered inside the plate so it zooms with the card. */
  current?: boolean
}

/**
 * The info layer shown on every visible map node. It is intentionally
 * descendant of the task button: these spans are the same interaction target,
 * never separate controls inside the card.
 */
export function TaskSummary({
  node,
  index,
  className,
  width,
  height,
  scale = 1,
  current = false,
}: TaskSummaryProps) {
  const kind = node.kind ?? 'task'
  const isBotAuthored = node.author === 'agent'
  const ordinal = String(index + 1).padStart(2, '0')
  const composed = `task-summary task-summary--${kind}${isBotAuthored ? ' task-summary--bot' : ''}${
    className ? ` ${className}` : ''
  }`
  const artifact = kind === 'artifact' ? node.artifact : undefined
  const running = node.status === 'running'
  const liveNow = useLiveClock(running)

  if (artifact) {
    const isLink = artifact.kind === 'link'
    return (
      <span className={composed}>
        <span className="task-summary__head">
          <span className="task-summary__ordinal">{ordinal}</span>
          <span
            className={`task-summary__status task-summary__status--artifact${
              isLink ? ' task-summary__status--link' : ''
            }`}
          >
            <span className="task-summary__status-dot" aria-hidden="true" />
            <span>{isLink ? 'Link' : 'Table'}</span>
          </span>
        </span>
        <span className="task-summary__artifact-title">{stripMarkdown(artifact.title)}</span>
        {artifact.kind === 'link' ? (
          <span className="task-summary__link">
            <span className="task-summary__link-url">{linkTargetLabel(artifact.url)}</span>
            <span className="task-summary__link-arrow" aria-hidden="true">
              {isExternalLink(artifact.url) ? '↗' : '→'}
            </span>
          </span>
        ) : (
          <ArtifactTable artifact={artifact} compact />
        )}
      </span>
    )
  }

  if (isPrintedNote(node)) {
    return (
      <span className={`${composed} task-summary--printed-note`}>
        <span className="task-summary__printed-mark" aria-hidden="true">
          •
        </span>
        <span className="task-summary__printed-text">
          {stripMarkdown(node.title || node.prompt)}
        </span>
      </span>
    )
  }

  const badge =
    kind === 'thought'
      ? 'Thought'
      : kind === 'note' && node.status === 'done'
        ? 'Note'
        : statusLabel(node.status)
  const promptLine = cardTitle(node)
  const result = cardResult(node)
  const head = (
    <span className="task-summary__head">
      <span className="task-summary__ordinal">
        {current && (
          <span
            className="task-summary__current"
            title="Current node"
            aria-label="Current node"
            data-current-node="true"
          >
            ◆{' '}
          </span>
        )}
        {isBotAuthored ? (
          <span className="task-summary__bot-glyph" aria-hidden="true">
            ✦{' '}
          </span>
        ) : (
          (kind === 'note' || kind === 'thought') && <span aria-hidden="true">✎ </span>
        )}
        {ordinal}
        <FastModelBadge node={node} />
      </span>
      <span className="task-summary__meta">
        <span
          className={`task-summary__status task-summary__status--${node.status}`}
          title={node.forked ? 'Runs in an inherited parallel DSH session' : undefined}
        >
          <span className="task-summary__status-dot" aria-hidden="true" />
          {node.forked && (
            <span className="task-summary__fork" aria-hidden="true">
              ⇢
            </span>
          )}
          <span>{badge}</span>
          {node.status === 'running' && node.todos.length > 0 && (
            <span className="task-summary__status-progress">{todoSummary(node)}</span>
          )}
        </span>
        {isBotAuthored && (
          <span className="task-summary__bot" title="Generated by the bot">
            BOT
          </span>
        )}
        {node.references && node.references.length > 0 && (
          <span
            className="task-summary__refs"
            title={`${node.references.length} reference file${node.references.length === 1 ? '' : 's'}`}
          >
            <PaperclipIcon size={10} />
            {node.references.length}
          </span>
        )}
      </span>
    </span>
  )

  if (node.status === 'done' && (kind === 'task' || kind === 'note')) {
    // Done cards mirror working cards: only the todo itself, with completion
    // time and duration in the same timing row instead of the result detail.
    const completedAge = completionAgeMs(node, liveNow)
    const duration = completedDurationMs(node)
    return (
      <span className={`${composed} task-summary--done`}>
        {head}
        <span className="task-summary__prompt">{promptLine}</span>
        <span className="task-summary__foot task-summary__foot--done">
          <span className="task-summary__timing" title={completionTitle(node, liveNow)}>
            <span className="task-summary__timing-item">
              <span className="task-summary__timing-label">COMPLETED</span>
              <span className="task-summary__timing-value">{formatResponseAge(completedAge)}</span>
            </span>
            <span className="task-summary__timing-item">
              <span className="task-summary__timing-label">DURATION</span>
              <span className="task-summary__timing-value">{formatWorkingTime(duration)}</span>
            </span>
            <TaskCost node={node} />
          </span>
        </span>
      </span>
    )
  }

  if (result) {
    // Mobile cards have no measured slot: leave the line budgets to the
    // conservative CSS fallbacks (larger cards open up through a container query).
    const lines =
      width !== undefined && height !== undefined
        ? resultLineLimits(width / scale, height / scale, scale)
        : null
    const lineVars = lines
      ? ({
          '--intent-lines': lines.intent,
          '--result-lines': lines.result,
        } as CSSProperties)
      : undefined
    return (
      <span className={`${composed} task-summary--result`} style={lineVars}>
        {head}
        <span className="task-summary__intent">
          <span className="task-summary__prompt">
            <span>{result.intent || promptLine}</span>
          </span>
        </span>
        <span className={`task-summary__result task-summary__foot--${result.tone}`}>
          <span className="task-summary__result-text">
            <span>{result.summary}</span>
          </span>
        </span>
        <TaskCost node={node} />
      </span>
    )
  }

  if (running) {
    const preview = taskPreview(node)
    const elapsed = workingElapsedMs(node, liveNow)
    const responseAge = latestResponseAgeMs(node, liveNow)
    return (
      <span className={composed}>
        {head}
        <span className="task-summary__prompt">{promptLine}</span>
        <span className="task-summary__foot task-summary__foot--live">
          <span className="task-summary__timing" title={timingTitle(node, liveNow)}>
            <span className="task-summary__timing-item">
              <span className="task-summary__timing-label">WORKING</span>
              <span className="task-summary__timing-value">{formatWorkingTime(elapsed)}</span>
            </span>
            <span className="task-summary__timing-item">
              <span className="task-summary__timing-label">LAST RESPONSE</span>
              <span className="task-summary__timing-value">{formatResponseAge(responseAge)}</span>
            </span>
            <TaskCost node={node} />
          </span>
          <span className="task-summary__foot-text">{preview.text}</span>
        </span>
      </span>
    )
  }

  const preview = taskPreview(node)
  return (
    <span className={composed}>
      {head}
      <span className="task-summary__prompt">{promptLine}</span>
      <span className={`task-summary__foot task-summary__foot--${preview.tone}`}>
        <span className="task-summary__foot-label">{preview.label}</span>
        <TaskCost node={node} />
        <span className="task-summary__foot-text">{preview.text}</span>
      </span>
    </span>
  )
}
