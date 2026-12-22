import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import type { LinkArtifact, NodeArtifact, NodeCreateMode, SessionRecord, TaskNode } from '../../shared/types'
import { ResultContent } from './ResultContent'
import { useViewportSize } from '../hooks/useViewportSize'
import { usePresence } from '../hooks/usePresence'
import {
  FOCUS_CLOSE_MS,
  focusTargetRect,
  prefersReducedMotion,
  type Rect,
} from '../lib/motion'
import { cardTitle, formatDuration, formatRelative, shortId, statusLabel, todoSummary } from '../lib/format'
import { useLiveClock } from '../hooks/useLiveClock'
import {
  formatResponseAge,
  formatWorkingTime,
  latestResponseAgeMs,
  timingTitle,
  workingElapsedMs,
} from '../lib/timing'
import {
  canEditNodeInput,
  canReevaluateNode,
  canResumeTask,
  canRetryFailedNode,
  canStopTask,
  isStoppedNode,
  nodeInputIsStale,
  type NodeEditOptions,
} from '../lib/node-edit'
import { stripMarkdown } from '../../shared/title'
import { focusActivityLog } from '../lib/focus-activity'
import { isExternalLink, linkTargetLabel } from '../lib/artifacts'
import { ArtifactTable } from './ArtifactTable'
import { FastModelBadge } from './FastModelBadge'
import { TaskCost } from './TaskCost'
import {
  CloseIcon,
  CopyIcon,
  EditIcon,
  PaperclipIcon,
  PlayIcon,
  PlusIcon,
  RetryIcon,
  StopIcon,
  SubtreeIcon,
  TrashIcon,
} from './Icons'
import { ActivityReason } from './ActivityReason'
import { Markdown } from './Markdown'
import '../focus-result.css'
import { NodeComposer } from './NodeComposer'
import { NodeInputEditor } from './NodeInputEditor'

interface FocusOverlayProps {
  node: TaskNode
  sessionNodes?: TaskNode[]
  resultArtifacts?: NodeArtifact[]
  session: SessionRecord | undefined
  index: number
  originRect: Rect
  onClosed: () => void
  onClosingStart?: () => void
  onCreateChild: (parent: TaskNode, content: string, mode: NodeCreateMode) => Promise<boolean>
  onAskNode: (node: TaskNode) => Promise<boolean>
  onEditNode: (node: TaskNode, content: string, options?: NodeEditOptions) => Promise<boolean>
  onDeleteNode: (node: TaskNode) => Promise<boolean>
  /** Direct children kept and reattached when this node is deleted. */
  deleteChildCount: number
  onRetryNode: (node: TaskNode) => Promise<boolean>
  onStopNode: (node: TaskNode) => Promise<boolean>
  onResumeNode: (node: TaskNode) => Promise<boolean>
  onOpenFile?: (path: string) => void
  onOpenLink?: (link: LinkArtifact) => void
  onFocusSubtree?: (node: TaskNode) => void
  subtreeFocused?: boolean
  scale: number
}

type Phase = 'origin' | 'open' | 'closing'

function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
  return new Promise((resolve, reject) => {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    try {
      document.execCommand('copy')
      resolve()
    } catch (error) {
      reject(error)
    } finally {
      area.remove()
    }
  })
}

export function FocusOverlay({
  node,
  sessionNodes,
  resultArtifacts = [],
  session,
  index,
  originRect,
  onClosed,
  onClosingStart,
  onCreateChild,
  onAskNode,
  onEditNode,
  onDeleteNode,
  deleteChildCount,
  onRetryNode,
  onStopNode,
  onResumeNode,
  onOpenFile,
  onOpenLink,
  onFocusSubtree,
  subtreeFocused = false,
  scale,
}: FocusOverlayProps) {
  const viewport = useViewportSize()
  const target = useMemo(
    () => focusTargetRect(viewport.width, viewport.height, scale),
    [viewport.width, viewport.height, scale],
  )
  const reduced = useRef(prefersReducedMotion())
  const [phase, setPhase] = useState<Phase>('origin')
  const [rect, setRect] = useState<Rect>(originRect)
  const [copied, setCopied] = useState(false)
  const [copiedResult, setCopiedResult] = useState(false)
  const [showAllActivity, setShowAllActivity] = useState(false)
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState(false)
  const [asking, setAsking] = useState(false)
  const [reevaluating, setReevaluating] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [resuming, setResuming] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const addPresence = usePresence(adding)
  const editPresence = usePresence(editing)
  const liveNow = useLiveClock(node.status === 'running')
  const liveWorkingMs = workingElapsedMs(node, liveNow)
  const liveResponseAge = latestResponseAgeMs(node, liveNow)
  const liveTimingTitle = timingTitle(node, liveNow)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const closeTimer = useRef<number | null>(null)
  const copyTimer = useRef<number | null>(null)
  const resultCopyTimer = useRef<number | null>(null)
  const onClosedRef = useRef(onClosed)
  onClosedRef.current = onClosed
  const onClosingStartRef = useRef(onClosingStart)
  onClosingStartRef.current = onClosingStart

  const requestClose = useCallback(() => {
    if (phase === 'closing') return
    onClosingStartRef.current?.()
    setPhase('closing')
    setRect(originRect)
    if (reduced.current) {
      onClosedRef.current()
      return
    }
    closeTimer.current = window.setTimeout(() => onClosedRef.current(), FOCUS_CLOSE_MS + 40)
  }, [originRect, phase])

  useLayoutEffect(() => {
    let first = 0
    let second = 0
    if (reduced.current) {
      setRect(target)
      setPhase('open')
    } else {
      first = requestAnimationFrame(() => {
        second = requestAnimationFrame(() => {
          setRect(target)
          setPhase('open')
        })
      })
    }
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
    // Only the opening transition should be scheduled once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (phase !== 'open') return
    setRect(target)
  }, [phase, target])

  useEffect(() => {
    closeButtonRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (editing) {
          setEditing(false)
          return
        }
        if (adding) {
          setAdding(false)
          return
        }
        requestClose()
        return
      }
      if (event.key !== 'Tab' || !shellRef.current) return
      const focusable = [
        ...shellRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]):not([tabindex="-1"])',
        ),
      ]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [adding, editing, requestClose])

  useEffect(() => {
    return () => {
      if (closeTimer.current) window.clearTimeout(closeTimer.current)
      if (copyTimer.current) window.clearTimeout(copyTimer.current)
      if (resultCopyTimer.current) window.clearTimeout(resultCopyTimer.current)
    }
  }, [])

  useEffect(() => {
    setCopiedResult(false)
    setShowAllActivity(false)
  }, [node.id])

  const handleCopy = async () => {
    try {
      await copyText(node.prompt)
      setCopied(true)
      if (copyTimer.current) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopied(false), 1_800)
    } catch {
      setCopied(false)
    }
  }

  const handleCopyResult = async () => {
    if (!node.result) return
    try {
      await copyText(node.result)
      setCopiedResult(true)
      if (resultCopyTimer.current) window.clearTimeout(resultCopyTimer.current)
      resultCopyTimer.current = window.setTimeout(() => setCopiedResult(false), 1_800)
    } catch {
      setCopiedResult(false)
    }
  }

  const handleSaveEdit = useCallback(
    async (content: string, options: NodeEditOptions) => {
      const ok = await onEditNode(node, content, options)
      if (ok) setEditing(false)
      return ok
    },
    [node, onEditNode],
  )

  const handleReevaluate = useCallback(async () => {
    if (reevaluating) return
    setReevaluating(true)
    try {
      await onEditNode(node, node.prompt, { reevaluate: true })
    } finally {
      setReevaluating(false)
    }
  }, [node, onEditNode, reevaluating])

  const handleRetry = useCallback(async () => {
    if (retrying) return
    setRetrying(true)
    try {
      await onRetryNode(node)
    } finally {
      setRetrying(false)
    }
  }, [node, onRetryNode, retrying])

  const handleStop = useCallback(async () => {
    if (stopping) return
    setStopping(true)
    try {
      await onStopNode(node)
    } finally {
      setStopping(false)
    }
  }, [node, onStopNode, stopping])

  const handleDelete = useCallback(async () => {
    if (deleting || node.status === 'running') return
    setDeleting(true)
    try {
      const ok = await onDeleteNode(node)
      if (!ok) setConfirmingDelete(false)
    } finally {
      setDeleting(false)
    }
  }, [deleting, node, onDeleteNode])

  const handleResume = useCallback(async () => {
    if (resuming) return
    setResuming(true)
    try {
      await onResumeNode(node)
    } finally {
      setResuming(false)
    }
  }, [node, onResumeNode, resuming])

  const figureStyle: CSSProperties = {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  }
  const barTop = target.top - 40 * Math.min(scale, 1.5)
  const railTop = target.top + target.height + 16 * Math.min(scale, 1.25)
  const railItems = node.todos.slice(0, 4)
  const kind = node.kind ?? 'task'
  const artifact = kind === 'artifact' ? node.artifact : undefined
  const isArtifact = Boolean(artifact)
  const isLinkArtifact = artifact?.kind === 'link'
  const isNote = kind === 'note'
  const isPrintedNote = isNote && node.author === 'agent'
  const isThought = kind === 'thought'
  const isInterrupted = node.status === 'cancelled' && node.finishReason === 'interrupted'
  const isStopped = isStoppedNode(node)
  const canRetry = canRetryFailedNode(node)
  const canStop = canStopTask(node)
  const canResume = canResumeTask(node)
  const deleteDisabled = node.status === 'running'
  const deleteHint =
    deleteChildCount > 0
      ? `${deleteChildCount === 1 ? 'Its child stays' : `Its ${deleteChildCount} children stay`} in the tree, reattached to the parent.`
      : 'Delete this node.'
  const kindLabel = isArtifact
    ? isLinkArtifact
      ? 'Link'
      : 'Result'
    : isThought
      ? 'Thought'
      : isNote
        ? 'Note'
        : 'Task'
  const kindLabelUpper = isArtifact
    ? isLinkArtifact
      ? 'LINK'
      : 'RESULT'
    : isThought
      ? 'THOUGHT'
      : isNote
        ? isPrintedNote
          ? 'PRINTED NOTE'
          : 'NOTE'
        : 'TASK'
  const title = stripMarkdown(artifact?.title || node.summary || cardTitle(node))
  const openArtifactLink = (link: LinkArtifact) => {
    if (onOpenLink) {
      onOpenLink(link)
      return
    }
    if (isExternalLink(link.url)) {
      window.open(link.url, '_blank', 'noopener,noreferrer')
      return
    }
    onOpenFile?.(link.url)
  }
  const activityLog = focusActivityLog(node.activity, showAllActivity ? node.activity.length : 8)
  const resultText = (node.result || '').trim()
  const resultIsPlaceholder =
    resultText === 'The agent completed without returning text.' &&
    node.status === 'done'
  const resultContent = (
    <ResultContent source={resultIsPlaceholder ? '' : resultText} artifacts={resultArtifacts}
      parentId={node.id} sessionNodes={sessionNodes}
      onOpenFile={onOpenFile} onOpenLink={openArtifactLink} />
  )
  const promptText = stripMarkdown(node.prompt).trim()
  const hideRedundantPrompt =
    !editing &&
    !adding &&
    !(node.references && node.references.length > 0) &&
    Boolean(node.result) &&
    promptText.length > 0 &&
    promptText === title.trim()

  return (
    <div
      ref={shellRef}
      className={`focus-shell phase-${phase}`}
      role="dialog"
      aria-modal="true"
      aria-label={`${kindLabel} details: ${title}`}
      data-focus-node={node.id}
      data-origin-x={Math.round(originRect.left)}
      data-origin-y={Math.round(originRect.top)}
      data-origin-w={Math.round(originRect.width)}
      data-origin-h={Math.round(originRect.height)}
    >
      <button
        type="button"
        className="focus-hit"
        tabIndex={-1}
        aria-label="Close details"
        onClick={requestClose}
      />

      <div
        className="focus-bar"
        style={{ left: target.left, top: barTop, width: target.width }}
      >
        <div className="focus-bar__context">
          <span className="focus-bar__session">{session?.title ?? 'Unassigned session'}</span>
          <span className="focus-bar__slash">/</span>
          <span className="focus-bar__task">{kindLabel} {String(index + 1).padStart(2, '0')}</span>
          <span
            className={`focus-bar__relative ${
              node.status === 'running' ? 'focus-bar__relative--live' : ''
            }`}
            title={node.status === 'running' ? liveTimingTitle : undefined}
          >
            {node.status === 'running'
              ? `working ${formatWorkingTime(liveWorkingMs)} · last response ${formatResponseAge(liveResponseAge)}`
              : formatRelative(node.updatedAt)}
          </span>
        </div>
        <div className="focus-bar__actions">
          {onFocusSubtree && (
            <button
              type="button"
              className={`focus-copy focus-subtree${subtreeFocused ? ' is-active' : ''}`}
              onClick={() => {
                onFocusSubtree(node)
                requestClose()
              }}
              title={
                subtreeFocused
                  ? 'Exit subtree focus and show the full tree'
                  : 'Focus this node as the root of a temporary tree'
              }
              aria-pressed={subtreeFocused}
            >
              <SubtreeIcon size={14} />
              <span>{subtreeFocused ? 'Exit focus' : 'Focus branch'}</span>
            </button>
          )}
          <button
            type="button"
            className="focus-copy focus-add"
            onClick={() => setAdding((open) => !open)}
            title="Add a child node at this position"
            aria-expanded={adding}
          >
            <PlusIcon size={14} />
            <span>Add child</span>
          </button>
          {canEditNodeInput(node) && (
            <button
              type="button"
              className={`focus-copy focus-edit ${editing ? 'is-active' : ''}`}
              onClick={() => {
                setAdding(false)
                setEditing((open) => !open)
              }}
              title="Edit this node's input"
              aria-expanded={editing}
            >
              <EditIcon size={14} />
              <span>{editing ? 'Close editor' : 'Edit input'}</span>
            </button>
          )}
          {canRetry && (
            <button
              type="button"
              className="focus-copy focus-retry-top"
              onClick={() => void handleRetry()}
              disabled={retrying}
              title={
                isInterrupted
                  ? 'Continue this interrupted task from its saved progress and session'
                  : 'Retry this failed task with the same input'
              }
            >
              <RetryIcon size={14} />
              <span>
                {retrying
                  ? isInterrupted
                    ? 'Continuing…'
                    : 'Retrying…'
                  : isInterrupted
                    ? 'Continue'
                    : 'Retry'}
              </span>
            </button>
          )}
          {canStop && (
            <button
              type="button"
              className="focus-copy focus-stop"
              onClick={() => void handleStop()}
              disabled={stopping}
              aria-label={stopping ? 'Stopping task' : 'Stop task'}
              title="Stop this task and keep its progress so it can be resumed"
            >
              <StopIcon size={14} />
              <span>{stopping ? 'Stopping…' : 'Stop'}</span>
            </button>
          )}
          {canResume && (
            <button
              type="button"
              className="focus-copy focus-resume"
              onClick={() => void handleResume()}
              disabled={resuming}
              aria-label={resuming ? 'Resuming task' : 'Resume task'}
              title="Resume this stopped task from its saved progress"
            >
              <PlayIcon size={14} />
              <span>{resuming ? 'Resuming…' : 'Resume'}</span>
            </button>
          )}
          {confirmingDelete ? (
            <span className="focus-delete-group">
              <button
                type="button"
                className="focus-copy focus-delete focus-delete--confirm"
                onClick={() => void handleDelete()}
                disabled={deleting || deleteDisabled}
                aria-label={deleting ? 'Deleting' : 'Confirm deleting this node'}
                title={deleteHint}
              >
                <TrashIcon size={14} />
                <span>{deleting ? 'Deleting…' : 'Delete node?'}</span>
              </button>
              <button
                type="button"
                className="focus-copy focus-delete-cancel"
                onClick={() => setConfirmingDelete(false)}
                disabled={deleting}
                aria-label="Cancel delete"
                title="Keep this node"
              >
                <CloseIcon size={14} />
                <span>Cancel</span>
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="focus-copy focus-delete"
              onClick={() => setConfirmingDelete(true)}
              disabled={deleteDisabled || deleting}
              aria-label={deleteDisabled ? 'Stop the running task before deleting' : 'Delete node'}
              title={deleteDisabled ? 'Stop the running task before deleting' : deleteHint}
            >
              <TrashIcon size={14} />
              <span>Delete</span>
            </button>
          )}
          {!isArtifact && (
            <button
              type="button"
              className="focus-copy"
              onClick={handleCopy}
              title={isThought ? 'Copy this thought' : isNote ? 'Copy this note' : 'Copy this prompt'}
            >
              <CopyIcon size={14} />
              <span>
                {copied ? 'Copied' : isThought ? 'Copy thought' : isNote ? 'Copy note' : 'Copy prompt'}
              </span>
            </button>
          )}
          <button
            ref={closeButtonRef}
            type="button"
            className="focus-close"
            onClick={requestClose}
            aria-label="Close details"
          >
            <CloseIcon size={18} />
          </button>
        </div>
      </div>

      <div
        className={`focus-figure ${phase === 'origin' ? '' : phase === 'closing' ? 'is-closing' : 'is-open'}`}
        style={figureStyle}
        aria-busy={phase !== 'open'}
      >
        <div className="focus-info" aria-hidden={phase !== 'open'}>
          <div className="focus-info__inner">
          <div className="focus-info__meta">
            {artifact ? (
              artifact.kind === 'link' ? (
                <>
                  <span>Link</span>
                  <span>{isExternalLink(artifact.url) ? 'External' : 'File'}</span>
                </>
              ) : (
                <>
                  <span>{artifact.columns.length} columns</span>
                  <span>{artifact.rows.length} rows</span>
                </>
              )
            ) : (
              <>
                <span className={`status-dot task-dot--${node.status}`} aria-hidden="true" />
                <span>
                  {isPrintedNote
                    ? 'Printed note'
                    : isThought
                      ? 'Free thought'
                      : statusLabel(node.status)}
                </span>
                <FastModelBadge node={node} detail />
                {node.forked && (
                  <span className="focus-fork-chip">Parallel session</span>
                )}
                {node.todos.length > 0 && <span>{todoSummary(node)} steps</span>}
                {node.status === 'running' ? (
                  <span className="focus-live-timing" title={liveTimingTitle}>
                    <span>working {formatWorkingTime(liveWorkingMs)}</span>
                    <span className="focus-live-timing__sep" aria-hidden="true">
                      ·
                    </span>
                    <span>last response {formatResponseAge(liveResponseAge)}</span>
                  </span>
                ) : (
                  node.durationMs !== null && <span>{formatDuration(node.durationMs)}</span>
                )}
                <TaskCost node={node} detail />
              </>
            )}
          </div>
          <h2 className="focus-info__title">{title}</h2>

          {node.references && node.references.length > 0 && (
            <section className="focus-section focus-section--references">
              <div className="focus-label">REFERENCES</div>
              <div className="focus-refs">
                {node.references.map((reference) => (
                  <button
                    key={reference.id}
                    type="button"
                    className="focus-ref"
                    onClick={() => onOpenFile?.(reference.path)}
                    title={reference.path}
                  >
                    <PaperclipIcon size={13} />
                    <span className="focus-ref__body">
                      <span className="focus-ref__name">{reference.name}</span>
                      <span className="focus-ref__meta">
                        {reference.size < 1024
                          ? `${reference.size} B`
                          : `${Math.max(1, Math.round(reference.size / 1024))} KB`}
                        {reference.mime ? ` · ${reference.mime}` : ''}
                      </span>
                    </span>
                    <span className="focus-ref__arrow" aria-hidden="true">
                      →
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {addPresence.mounted && (
            <div
              className={`modal-presence${addPresence.closing ? ' is-closing' : ''}`}
              aria-hidden={addPresence.closing || undefined}
            >
              <NodeComposer
                className="node-composer--focus"
                parentNode={node}
                onCreate={(content, mode) => onCreateChild(node, content, mode)}
                onClose={() => setAdding(false)}
              />
            </div>
          )}

          {artifact ? (
            <section
              className={`focus-section focus-section--artifact${
                artifact.kind === 'link' ? ' focus-section--link' : ''
              }`}
            >
              <div className="focus-label">{artifact.kind === 'link' ? 'LINK' : 'TABLE'}</div>
              {artifact.kind === 'link' ? (
                <div className="focus-link">
                  <button
                    type="button"
                    className="focus-link__open"
                    onClick={() => openArtifactLink(artifact)}
                    title={artifact.url}
                  >
                    <span className="focus-link__url">{linkTargetLabel(artifact.url)}</span>
                    <span className="focus-link__arrow" aria-hidden="true">
                      {isExternalLink(artifact.url) ? '↗' : '→'}
                    </span>
                  </button>
                  {artifact.description && (
                    <p className="focus-link__desc">{artifact.description}</p>
                  )}
                </div>
              ) : (
                <ArtifactTable artifact={artifact} />
              )}
            </section>
          ) : (
            <>
              {!hideRedundantPrompt && (
                <section className="focus-section">
                  <div className="focus-label">
                    {isPrintedNote
                      ? 'PRINTED NOTE'
                      : isThought
                        ? 'THOUGHT'
                        : isNote
                          ? 'HUMAN NOTE'
                          : 'PROMPT'}
                  </div>
                  {editPresence.mounted ? (
                    <div
                      className={`modal-presence${editPresence.closing ? ' is-closing' : ''}`}
                      aria-hidden={editPresence.closing || undefined}
                    >
                      <NodeInputEditor
                        node={node}
                        className="node-editor--focus"
                        onSave={handleSaveEdit}
                        onCancel={() => setEditing(false)}
                      />
                    </div>
                  ) : (
                    <Markdown source={node.prompt} className="focus-prompt" onOpenFile={onOpenFile} />
                  )}
                </section>
              )}

              <section className="focus-section focus-section--result">
                <div className="focus-label">
                  <span>
                    {isPrintedNote
                      ? 'OUTPUT'
                      : isThought
                        ? 'AGENT'
                        : isNote
                          ? 'AGENT RESPONSE'
                          : 'RESULT'}
                  </span>
                  <span className="focus-result__tools">
                    {node.result && !resultIsPlaceholder && !isThought && node.status !== 'running' && (
                      <button
                        type="button"
                        className="focus-result__copy"
                        onClick={() => void handleCopyResult()}
                        title="Copy the full result markdown"
                      >
                        <CopyIcon size={12} />
                        <span>{copiedResult ? 'Copied' : 'Copy result'}</span>
                      </button>
                    )}
                    {node.status === 'running' && (
                      <span className="focus-working" title={liveTimingTitle}>
                        DSH is working · {formatWorkingTime(liveWorkingMs)}
                      </span>
                    )}
                  </span>
                </div>
                {nodeInputIsStale(node) && (
                  <div className="node-reeval-banner" role="status">
                    <span>
                      {node.status === 'running'
                        ? 'Input changed — re-evaluate after this run finishes.'
                        : 'Input changed — the current result may be stale.'}
                    </span>
                    {canReevaluateNode(node) && (
                      <button
                        type="button"
                        disabled={reevaluating}
                        onClick={() => void handleReevaluate()}
                      >
                        {reevaluating ? 'Re-evaluating…' : 'Re-evaluate'}
                      </button>
                    )}
                  </div>
                )}
                {isThought ? (
                  <div className="focus-thought">
                    <p className="focus-empty">
                      This is a free mind-map node. The agent has not read it yet.
                    </p>
                    <button
                      type="button"
                      className="focus-ask-agent"
                      disabled={asking}
                      onClick={async () => {
                        setAsking(true)
                        try {
                          await onAskNode(node)
                        } finally {
                          setAsking(false)
                        }
                      }}
                    >
                      <span>{asking ? 'Sending…' : 'Ask agent about this node'}</span>
                    </button>
                    <p className="focus-thought__hint">
                      The agent receives this node&apos;s position in the whole tree.
                    </p>
                  </div>
                ) : isStopped ? (
                  <>
                    <div className="focus-error-block focus-stop-block">
                      <p className="focus-error">
                        {node.error || 'Stopped before completion. Saved progress is kept.'}
                      </p>
                      {canResume && (
                        <div className="focus-retry">
                          <button
                            type="button"
                            className="focus-retry__btn"
                            disabled={resuming}
                            onClick={() => void handleResume()}
                          >
                            <PlayIcon size={14} />
                            <span>{resuming ? 'Resuming…' : 'Resume task'}</span>
                          </button>
                          <span className="focus-retry__hint">
                            Continues from the saved progress, activity, and previous DSH session.
                          </span>
                        </div>
                      )}
                    </div>
                    {(node.result || resultArtifacts.length > 0) && resultContent}
                  </>
                ) : node.error || canRetry ? (
                  <div className="focus-error-block">
                    <p className="focus-error">
                      {node.error || (isInterrupted ? 'Interrupted before completion.' : 'Task failed.')}
                    </p>
                    {canRetry && (
                      <div className="focus-retry">
                        <button
                          type="button"
                          className="focus-retry__btn"
                          disabled={retrying}
                          onClick={() => void handleRetry()}
                        >
                          <RetryIcon size={14} />
                          <span>
                            {retrying
                              ? isInterrupted
                                ? 'Continuing…'
                                : 'Retrying…'
                              : isInterrupted
                                ? 'Continue interrupted task'
                                : 'Retry failed task'}
                          </span>
                        </button>
                        <span className="focus-retry__hint">
                          {isInterrupted
                            ? 'Continues from the saved progress and previous DSH session.'
                            : 'Runs this node again with the same input and tree position.'}
                        </span>
                      </div>
                    )}
                  </div>
                ) : node.status === 'queued' && node.resumeRequested && node.result ? (
                  <>
                    <p className="focus-empty">
                      {isNote
                        ? 'Continuing — the agent will read this node.'
                        : 'Continuing from saved progress — picking up where it stopped.'}
                    </p>
                    {resultContent}
                  </>
                ) : resultIsPlaceholder && !resultArtifacts.length ? (
                  <div className="focus-result-empty">
                    <p className="focus-empty">
                      This run finished without returning a final text result.
                    </p>
                    {(node.activity.length > 0 || node.todos.length > 0) && (
                      <p className="focus-thought__hint">
                        The activity log below records what the agent did before it stopped.
                      </p>
                    )}
                  </div>
                ) : node.result || resultArtifacts.length ? (
                  resultContent
                ) : (
                  <p className="focus-empty">
                    {node.status === 'queued'
                      ? node.resumeRequested
                        ? isNote
                          ? 'Continuing after restart — the agent will read this node.'
                          : 'Continuing after restart — picking up from saved progress.'
                        : isNote
                          ? 'Queued for the agent to read.'
                          : 'Queued for the next DSH turn.'
                      : node.status === 'running'
                        ? isNote
                          ? 'The agent is reading this node…'
                          : 'Waiting for the first assistant message…'
                        : isPrintedNote
                          ? 'Printed as a bullet note by the agent.'
                          : 'No result yet.'}
                  </p>
                )}
              </section>

              {node.todos.length > 0 && (
                <section className="focus-section">
                  <div className="focus-label">AGENT TODO</div>
                  <ul className="focus-todos">
                    {node.todos.map((todo, todoIndex) => (
                      <li key={`${todo.content}-${todoIndex}`} className={`todo-${todo.status}`}>
                        <span className="todo-mark" aria-hidden="true" />
                        <span>{todo.content}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {activityLog.length > 0 && (
                <section className="focus-section focus-section--activity">
                  <div className="focus-label">
                    <span>AGENT ACTIVITY</span>
                    {node.activity.length > 8 && (
                      <button
                        type="button"
                        className="focus-activity__toggle"
                        onClick={() => setShowAllActivity((value) => !value)}
                      >
                        {showAllActivity
                          ? 'Show latest 8'
                          : `Show all ${node.activity.length} actions`}
                      </button>
                    )}
                  </div>
                  <ol className="focus-activity">
                    {activityLog.map((item) => (
                      <li key={item.id} className="focus-activity__item">
                        <span className="focus-activity__dot" aria-hidden="true" />
                        <span className="focus-activity__text">
                          <span className="focus-activity__action">{item.action}</span>
                          {item.target && (
                            <span className="focus-activity__target">{item.target}</span>
                          )}
                          {item.count > 1 && (
                            <span
                              className="focus-activity__repeat"
                              title={`Repeated ${item.count} times in a row`}
                            >
                              ×{item.count}
                            </span>
                          )}
                          {item.reason && (
                            <ActivityReason className="focus-activity__reason" reason={item.reason} />
                          )}
                        </span>
                        <time className="focus-activity__time" dateTime={item.at}>
                          {formatRelative(item.at)}
                        </time>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </>
          )}
          </div>
        </div>
      </div>

      <div
        className="focus-rail"
        style={{ left: target.left, top: railTop, width: target.width }}
        aria-hidden={phase !== 'open'}
      >
        <div className="focus-rail__tile is-id">
          <span className="focus-rail__kicker">{kindLabelUpper}</span>
          <span className="focus-rail__big">{String(index + 1).padStart(2, '0')}</span>
        </div>
        {railItems.length > 0
          ? railItems.map((todo, todoIndex) => (
              <div
                key={`${todo.content}-${todoIndex}`}
                className={`focus-rail__tile todo-${todo.status}`}
              >
                <span className="focus-rail__status" aria-hidden="true" />
                <span className="focus-rail__text">{todo.content}</span>
              </div>
            ))
          : (artifact
              ? artifact.kind === 'link'
                ? [
                    ['KIND', 'Link'],
                    ['TARGET', linkTargetLabel(artifact.url)],
                    ['SESSION', shortId(session?.dshSessionId ?? '—', 7, 4)],
                  ]
                : [
                    ['COLUMNS', String(artifact.columns.length)],
                    ['ROWS', String(artifact.rows.length)],
                    ['SESSION', shortId(session?.dshSessionId ?? '—', 7, 4)],
                  ]
              : [
                  ['STATUS', statusLabel(node.status)],
                  [
                    'DURATION',
                    node.status === 'running'
                      ? formatWorkingTime(liveWorkingMs)
                      : formatDuration(node.durationMs),
                  ],
                  [
                    node.forked ? 'FORK SESSION' : 'SESSION',
                    shortId(node.execDshSessionId ?? session?.dshSessionId ?? '—', 7, 4),
                  ],
                ]
            ).map(([label, value]) => (
              <div key={label} className="focus-rail__tile">
                <span className="focus-rail__kicker">{label}</span>
                <span className="focus-rail__text">{value}</span>
              </div>
            ))}
      </div>
      <div className="sr-only" aria-live="polite">
        {phase === 'open' ? `Opened ${kindLabel.toLowerCase()} ${title}.` : ''}
      </div>
    </div>
  )
}
