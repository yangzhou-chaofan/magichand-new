import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useCardKeyboardNavigation } from '../hooks/useCardKeyboardNavigation'
import type { ForestState, NodeCreateMode, SessionRecord, TaskNode } from '../../shared/types'
import {
  cardTitle,
  countTasks,
  formatRelative,
  latestTask,
  statusDotClass,
  statusLabel,
  taskPreview,
} from '../lib/format'
import { usesFastModel } from '../../shared/task-model'
import { stripMarkdown } from '../../shared/title'
import { isPrintedNote } from '../../shared/node-kind'
import { hasUnreadResult } from '../lib/read-state'
import { linkArtifactOf } from '../lib/artifacts'
import {
  ACTIVE_NEW_QUICK_FILTER,
  countNodeFilters,
  filterNodes,
  isActiveNewQuickFilter,
  isNodeFilterActive,
  isNodeTimeFilterActive,
  setFilterFocusRoot,
  subtreeIdsForRoot,
  toggleActiveNewQuickFilter,
  type NodeFilterState,
} from '../lib/node-filter'
import { buildPerspective, type PerspectiveId } from '../lib/perspective'
import { descendantCounts, foldedDescendants } from '../lib/mindmap'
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
import { FilterMenu } from './FilterMenu'
import { FlowFilterToggle, AgentNotesToggle } from './FlowFilterToggle'
import { ArchiveIcon, EditIcon, PlusIcon, SubtreeIcon, TreeIcon } from './Icons'
import { NodeComposer } from './NodeComposer'
import { TaskArt } from './TaskArt'
import { TaskSummary } from './TaskSummary'
import { taskCostText } from './TaskCost'
import { PerspectiveTabs } from './PerspectiveTabs'
import { SubtreeFocusChip } from './SubtreeFocusChip'

interface MobileForestProps {
  state: ForestState
  selectedSessionId: string | null
  onSelectSession: (sessionId: string | null) => void
  onOpenTask: (node: TaskNode, rect: DOMRect) => void
  onInspectTask?: (node: TaskNode, rect: DOMRect) => void
  onFocusSubtree: (node: TaskNode) => void
  onActivity: () => void
  onMindmap: () => void
  onCreateChild: (parent: TaskNode, content: string, mode: NodeCreateMode) => Promise<boolean>
  scale: number
  blurred: boolean
  perspective: PerspectiveId
  onPerspectiveChange: (next: PerspectiveId) => void
  filter: NodeFilterState
  filterTimeZone: string
  filterNow: number
  onFilterChange: (next: NodeFilterState) => void
  onClearFilter: () => void
  archivedCount: number
  onArchiveSession: (session: SessionRecord) => void
  onRenameSession: (session: SessionRecord) => void
  onShowArchived: () => void
  foldedIds: Set<string>
  onToggleFold: (nodeId: string) => void
}

export function MobileForest({
  state,
  selectedSessionId,
  onSelectSession,
  onOpenTask,
  onInspectTask,
  onFocusSubtree,
  onActivity,
  onMindmap,
  onCreateChild,
  scale,
  blurred,
  perspective,
  onPerspectiveChange,
  filter,
  filterTimeZone,
  filterNow,
  onFilterChange,
  onClearFilter,
  archivedCount,
  onArchiveSession,
  onRenameSession,
  onShowArchived,
  foldedIds,
  onToggleFold,
}: MobileForestProps) {
  const sessions = state.sessions
  const active = sessions.find((session) => session.id === selectedSessionId)
  const activeIndex = active ? sessions.findIndex((session) => session.id === active.id) : -1
  const tasks = useMemo(
    () => (active ? state.nodes.filter((node) => node.sessionId === active.id) : []),
    [active, state.nodes],
  )
  const filterActive = isNodeFilterActive(filter)
  const filterTimeActive = isNodeTimeFilterActive(filter)
  const effectiveFilterNow = filterTimeActive ? filterNow : 0
  const effectiveFilterTimeZone = filterTimeActive ? filterTimeZone : ''
  const focusRootNode = filter.focusRootId
    ? tasks.find((node) => node.id === filter.focusRootId)
    : undefined
  const scopedTasks = useMemo(() => {
    if (!filter.focusRootId) return tasks
    const ids = subtreeIdsForRoot(tasks, filter.focusRootId)
    return ids ? tasks.filter((node) => ids.has(node.id)) : tasks
  }, [filter.focusRootId, tasks])
  const foldHiddenIds = useMemo(
    () => (foldedIds.size > 0 ? foldedDescendants(tasks, foldedIds) : new Set<string>()),
    [foldedIds, tasks],
  )
  const descendantCountById = useMemo(() => descendantCounts(tasks), [tasks])
  const visibleTasks = useMemo(() => {
    const base = filterActive
      ? filterNodes(scopedTasks, filter, {
          now: effectiveFilterNow,
          timeZone: effectiveFilterTimeZone,
        })
      : scopedTasks
    if (foldHiddenIds.size === 0) return base
    return base.filter((node) => !foldHiddenIds.has(node.id))
  }, [
    effectiveFilterNow,
    effectiveFilterTimeZone,
    filter,
    filterActive,
    foldHiddenIds,
    scopedTasks,
  ])
  const filterCounts = useMemo(
    () => countNodeFilters(scopedTasks, { now: filterNow, timeZone: filterTimeZone }),
    [filterNow, filterTimeZone, scopedTasks],
  )
  const quickActive = isActiveNewQuickFilter(filter)
  const quickCount = useMemo(
    () => filterNodes(scopedTasks, { ...ACTIVE_NEW_QUICK_FILTER, hideAgentNotes: filter.hideAgentNotes }).length,
    [scopedTasks, filter.hideAgentNotes],
  )
  const perspectiveData = useMemo(
    () => buildPerspective(perspective, visibleTasks),
    [perspective, visibleTasks],
  )
  const nodeById = useMemo(
    () => new Map(visibleTasks.map((node) => [node.id, node])),
    [visibleTasks],
  )
  const indexById = useMemo(
    () => new Map(visibleTasks.map((node, index) => [node.id, index])),
    [visibleTasks],
  )
  const currentId = useMemo(() => latestTask(tasks)?.id ?? null, [tasks])
  const counts = countTasks(state.nodes)
  const activeCount = counts.running + counts.queued
  const liveNow = useLiveClock(state.nodes.some((node) => node.status === 'running'))
  const [addingId, setAddingId] = useState<string | null>(null)
  const forestRef = useRef<HTMLElement | null>(null)
  useCardKeyboardNavigation({
    enabled: Boolean(active) && visibleTasks.length > 0,
    containerRef: forestRef,
    preferredId: latestTask(visibleTasks)?.id ?? null,
    preventScroll: false,
  })
  const filterSignature = `${filter.statuses.join(',')}|${filter.kinds.join(',')}|${filter.timeRange}|${filter.focusRootId ?? ''}|${!!filter.hideAgentNotes}`
  const previousFilterRef = useRef(filterSignature)
  const [filterAnimation, setFilterAnimation] = useState<'on' | 'off' | null>(null)
  useEffect(() => {
    if (previousFilterRef.current === filterSignature) return
    previousFilterRef.current = filterSignature
    // Flip between the two equivalent keyframes on every filter change so
    // adding, removing or clearing rules always replays the unfold.
    setFilterAnimation((current) => (current === 'on' ? 'off' : 'on'))
  }, [filterSignature])
  useEffect(() => {
    if (addingId && !state.nodes.some((node) => node.id === addingId)) setAddingId(null)
  }, [addingId, state.nodes])
  const latestBySession = new Map<string, TaskNode>()
  for (const session of sessions) {
    const latest = latestTask(state.nodes.filter((node) => node.sessionId === session.id))
    if (latest) latestBySession.set(session.id, latest)
  }

  const renderCard = (node: TaskNode, order = 0) => {
    const index = indexById.get(node.id) ?? 0
    const cost = taskCostText(node, true)
    const linkArtifact = linkArtifactOf(node)
    const descendants = descendantCountById.get(node.id) ?? 0
    const folded = foldedIds.has(node.id)
    const isGroup = isPrintedNote(node)
    const showFold = descendants > 0 && (isGroup || folded)
    return (
      <div
        key={node.id}
        className={`mobile-task-row ${addingId === node.id ? 'is-adding' : ''}${
          linkArtifact ? ' has-inspect' : ''
        }${showFold ? ' has-fold' : ''}`}
        style={{ '--row-order': Math.min(order, 10) } as CSSProperties}
      >
        <div className="mobile-task-main">
          <button
            type="button"
            className={`mobile-task status-${node.status} node-kind-${node.kind ?? 'task'} node-author-${node.author ?? 'human'} ${
              hasUnreadResult(node) ? 'has-unread-result' : ''
            }`}
            data-task-id={node.id}
            data-node-author={node.author ?? 'human'}
            data-unread-result={hasUnreadResult(node) ? 'true' : undefined}
            aria-label={`${node.title}${usesFastModel(node) ? ', Fast model' : ''}${cost ? `, estimated cost ${cost}` : ''}${hasUnreadResult(node) ? ', unread result' : ''}, ${
              linkArtifact ? 'open link' : 'open details'
            }.`}
            onClick={(event) => {
              const plate = event.currentTarget.querySelector('.mobile-task__plate')
              if (plate) onOpenTask(node, plate.getBoundingClientRect())
            }}
          >
            <span className="mobile-task__plate">
              <TaskArt node={node} index={index} variant="card" />
              <TaskSummary node={node} index={index} current={node.id === currentId} />
            </span>
            {hasUnreadResult(node) && (
              <span className="unread-badge" title="Result not read yet" aria-hidden="true">
                <span className="unread-badge__dot" />
                New
              </span>
            )}
            <span className="mobile-task__meta">
              {node.status === 'running' ? (
                <>
                  <span className="mobile-task__timing" title={timingTitle(node, liveNow)}>
                    Working {formatWorkingTime(workingElapsedMs(node, liveNow))}
                  </span>
                  <span className="mobile-task__timing" title={timingTitle(node, liveNow)}>
                    Last response {formatResponseAge(latestResponseAgeMs(node, liveNow))}
                  </span>
                </>
              ) : node.status === 'done' &&
                (node.kind ?? 'task') !== 'artifact' &&
                node.kind !== 'thought' ? (
                <>
                  <span
                    className="mobile-task__timing mobile-task__timing--done"
                    title={completionTitle(node, liveNow)}
                  >
                    Completed {formatResponseAge(completionAgeMs(node, liveNow))}
                  </span>
                  <span
                    className="mobile-task__timing mobile-task__timing--done"
                    title={completionTitle(node, liveNow)}
                  >
                    Duration {formatWorkingTime(completedDurationMs(node))}
                  </span>
                </>
              ) : (
                <span>{formatRelative(node.updatedAt)}</span>
              )}
              <span>
                {node.kind === 'artifact'
                  ? node.artifact?.kind === 'link'
                    ? 'result link'
                    : 'result node'
                  : node.kind === 'thought'
                    ? node.parentId
                      ? '↳ free thought'
                      : 'free thought'
                    : node.kind === 'note'
                      ? node.author === 'agent'
                        ? node.parentId
                          ? '↳ printed note'
                          : 'printed note'
                        : node.parentId
                          ? '↳ human note'
                          : 'human note'
                      : node.parentId
                        ? '↳ child task'
                        : 'root task'}
              </span>
            </span>
          </button>
          {linkArtifact && onInspectTask && (
            <button
              type="button"
              className="mobile-task__inspect"
              aria-label={`Open details for link node ${node.title}`}
              title="Node details"
              onClick={(event) => {
                event.stopPropagation()
                const plate = event.currentTarget
                  .closest('.mobile-task-main')
                  ?.querySelector<HTMLElement>('.mobile-task__plate')
                onInspectTask(node, plate?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect())
              }}
            >
              ⋯
            </button>
          )}
          {showFold && (
            <button
              type="button"
              className={`mobile-task__fold${folded ? ' is-folded' : ''}`}
              aria-expanded={!folded}
              aria-label={
                isGroup
                  ? folded
                    ? `Expand ${descendants} grouped note${descendants === 1 ? '' : 's'}`
                    : `Collapse ${descendants} grouped note${descendants === 1 ? '' : 's'}`
                  : folded
                    ? `Expand ${descendants} descendant${descendants === 1 ? '' : 's'}`
                    : `Collapse ${descendants} descendant${descendants === 1 ? '' : 's'}`
              }
              title={
                isGroup
                  ? folded
                    ? `Expand ${descendants} grouped note${descendants === 1 ? '' : 's'}`
                    : `Collapse ${descendants} grouped note${descendants === 1 ? '' : 's'}`
                  : folded
                    ? `Expand ${descendants} descendant${descendants === 1 ? '' : 's'}`
                    : `Collapse ${descendants} descendant${descendants === 1 ? '' : 's'}`
              }
              onClick={(event) => {
                event.stopPropagation()
                onToggleFold(node.id)
              }}
            >
              {folded ? `+${descendants}` : '−'}
            </button>
          )}
          <button
            type="button"
            className={`mobile-task__focus${filter.focusRootId === node.id ? ' is-active' : ''}`}
            aria-label={
              filter.focusRootId === node.id
                ? `Exit subtree focus for ${node.title}`
                : `Focus subtree rooted at ${node.title}`
            }
            aria-pressed={filter.focusRootId === node.id}
            title={filter.focusRootId === node.id ? 'Exit subtree focus' : 'Focus subtree'}
            onClick={(event) => {
              event.stopPropagation()
              onFocusSubtree(node)
            }}
          >
            <SubtreeIcon size={12} />
          </button>
          <button
            type="button"
            className="mobile-task__add"
            aria-label={`Add child node under ${node.title}`}
            title="Add child node"
            onClick={(event) => {
              event.stopPropagation()
              setAddingId((current) => (current === node.id ? null : node.id))
            }}
          >
            <PlusIcon size={12} />
          </button>
        </div>
        {addingId === node.id && (
          <NodeComposer
            className="node-composer--mobile"
            parentNode={node}
            onCreate={(content, mode) => onCreateChild(node, content, mode)}
            onClose={() => setAddingId(null)}
          />
        )}
      </div>
    )
  }

  return (
    <main ref={forestRef} className={`mobile-forest ${blurred ? 'is-blurred' : ''}`}>
      <nav className="mobile-tabs" aria-label="Views">
        <button
          type="button"
          className={`mobile-tab ${selectedSessionId === null ? 'is-active' : ''}`}
          onClick={() => onSelectSession(null)}
        >
          {activeCount > 0 && (
            <span className="status-dot mobile-tab__dot is-live" aria-hidden="true" />
          )}
          Forest <span>{state.nodes.length}</span>
        </button>
        <button
          type="button"
          className="mobile-tab mobile-tab--mindmap"
          onClick={onMindmap}
          aria-haspopup="dialog"
        >
          <TreeIcon size={13} />
          Mindmap
        </button>
        <button
          type="button"
          className="mobile-tab mobile-tab--activity"
          onClick={onActivity}
          aria-haspopup="dialog"
        >
          <span
            className={`status-dot mobile-tab__dot ${activeCount > 0 ? 'is-live' : ''}`}
            aria-hidden="true"
          />
          Activity
          {activeCount > 0 && <span>{activeCount}</span>}
        </button>
        {sessions.map((session) => {
          const count = state.nodes.filter((node) => node.sessionId === session.id).length
          const latest = latestBySession.get(session.id)
          return (
            <button
              key={session.id}
              type="button"
              className={`mobile-tab ${selectedSessionId === session.id ? 'is-active' : ''}`}
              onClick={() => onSelectSession(session.id)}
            >
              {latest &&
                (latest.status === 'running' ||
                  latest.status === 'queued' ||
                  latest.status === 'error') && (
                  <span
                    className={`status-dot mobile-tab__dot ${statusDotClass(latest.status)}`}
                    aria-hidden="true"
                  />
                )}
              {session.title} <span>{count}</span>
            </button>
          )
        })}
      </nav>

      {active ? (
        <section className="mobile-tree" aria-label={active.title}>
          <header className="mobile-tree__head">
            <div>
              <div className="eyebrow">TREE {String(activeIndex + 1).padStart(2, '0')}</div>
              <h1>{active.title}</h1>
            </div>
            <div className="mobile-tree__actions">
              <div className="mobile-tree__count">
                {filterActive ? `${visibleTasks.length} of ${scopedTasks.length}` : tasks.length}{' '}
                {scopedTasks.length === 1 ? 'node' : 'nodes'}
              </div>
              <div className="mobile-tree__action-row">
                <button
                  type="button"
                  className="mobile-tree__rename"
                  onClick={() => onRenameSession(active)}
                  aria-label={`Rename tree ${active.title}`}
                  title="Rename tree"
                >
                  <EditIcon size={13} />
                  Rename
                </button>
                <button
                  type="button"
                  className="mobile-tree__archive"
                  onClick={() => onArchiveSession(active)}
                  aria-label={`Archive tree ${active.title}`}
                  title="Archive tree"
                >
                  <ArchiveIcon size={13} />
                  Archive
                </button>
              </div>
            </div>
          </header>
          {tasks.length > 0 && (
            <>
              <div className="mobile-perspectives">
                <PerspectiveTabs value={perspective} onChange={onPerspectiveChange} />
              </div>
              <div className="mobile-filter-row">
                {focusRootNode && (
                  <SubtreeFocusChip
                    title={cardTitle(focusRootNode)}
                    onClear={() => onFilterChange(setFilterFocusRoot(filter, null))}
                  />
                )}
                <FlowFilterToggle
                  active={quickActive}
                  count={quickCount}
                  onToggle={() => onFilterChange(toggleActiveNewQuickFilter(filter))}
                />
                <AgentNotesToggle filter={filter} onChange={onFilterChange} />
                <FilterMenu
                  filter={filter}
                  counts={filterCounts}
                  visibleCount={visibleTasks.length}
                  totalCount={scopedTasks.length}
                  onChange={onFilterChange}
                  onClear={onClearFilter}
                />
              </div>
              {!perspectiveData.isDefault && (
                <p className="mobile-perspective-hint">{perspectiveData.hint}</p>
              )}
            </>
          )}
          {tasks.length === 0 ? (
            <p className="mobile-empty">No nodes yet. Start one below.</p>
          ) : filterActive && visibleTasks.length === 0 ? (
            <div className="mobile-node-filter-empty">
              <strong>No nodes match these filters</strong>
              <span>Clear or change a filter to see more of this tree.</span>
              <button type="button" onClick={onClearFilter}>
                Show all nodes
              </button>
            </div>
          ) : perspectiveData.isDefault ? (
            <div
              className="mobile-tasks"
              data-flow-filter-anim={filterAnimation ?? undefined}
              style={scale >= 1.35 ? { gridTemplateColumns: '1fr' } : undefined}
            >
              {visibleTasks.map((node, order) => renderCard(node, order))}
            </div>
          ) : (
            perspectiveData.groups.map((group) => (
              <section
                key={group.id}
                className={`mobile-pgroup tone-${group.tone}`}
                aria-label={`${group.label}, ${group.nodeIds.length} ${
                  group.nodeIds.length === 1 ? 'node' : 'nodes'
                }`}
              >
                <header className="mobile-pgroup__head">
                  <span className="mobile-pgroup__dot" aria-hidden="true" />
                  <span className="mobile-pgroup__label">{group.label}</span>
                  <span className="mobile-pgroup__count">{group.nodeIds.length}</span>
                  {group.hint && group.hint !== group.label && (
                    <span className="mobile-pgroup__hint">{group.hint}</span>
                  )}
                </header>
                <div
                  className="mobile-tasks"
                  data-flow-filter-anim={filterAnimation ?? undefined}
                  style={scale >= 1.35 ? { gridTemplateColumns: '1fr' } : undefined}
                >
                  {group.nodeIds.map((id, order) => {
                    const node = nodeById.get(id)
                    return node ? renderCard(node, order) : null
                  })}
                </div>
              </section>
            ))
          )}
        </section>
      ) : (
        <section className="mobile-forest__index" aria-label="Forest index">
          {sessions.length === 0 ? (
            <div className="mobile-empty-block">
              <div className="eyebrow">EMPTY FOREST</div>
              <h1>Grow the first tree.</h1>
              <p>Write a task below. A tree is one DSH session shared by prompts, human notes, and agent results.</p>
              {archivedCount > 0 && (
                <button
                  type="button"
                  className="mobile-archived-button"
                  onClick={onShowArchived}
                  aria-label={`Archived trees, ${archivedCount} archived`}
                >
                  <ArchiveIcon size={13} />
                  Archived trees
                  <span className="mobile-archived-button__count">{archivedCount}</span>
                </button>
              )}
            </div>
          ) : (
            <>
              <header className="mobile-tree__head">
                <div>
                  <div className="eyebrow">FOREST INDEX</div>
                  <h1>{sessions.length} {sessions.length === 1 ? 'tree' : 'trees'}</h1>
                </div>
                <div className="mobile-tree__actions">
                  <div className="mobile-tree__count">{state.nodes.length} nodes</div>
                  <button
                    type="button"
                    className="mobile-archived-button"
                    onClick={onShowArchived}
                    aria-label={`Archived trees, ${archivedCount} archived`}
                  >
                    <ArchiveIcon size={13} />
                    Archived
                    {archivedCount > 0 && (
                      <span className="mobile-archived-button__count">{archivedCount}</span>
                    )}
                  </button>
                </div>
              </header>
              <div className="mobile-forest__stats" aria-hidden="true">
                <span>
                  <span className="status-dot is-live" aria-hidden="true" /> {counts.running} working
                </span>
                <span>
                  <span className="status-dot is-warn" aria-hidden="true" /> {counts.queued} queued
                </span>
                <span>{counts.done} done</span>
                {counts.error > 0 && <span className="is-error">{counts.error} failed</span>}
              </div>
              <div className="mobile-session-list">
                {sessions.map((session, index) => {
                  const nodes = state.nodes.filter((node) => node.sessionId === session.id)
                  const latest = latestBySession.get(session.id)
                  const activeNode = latest?.status === 'running' || latest?.status === 'queued'
                  const snippet = latest
                    ? activeNode || latest.kind === 'thought'
                      ? stripMarkdown(latest.prompt)
                      : taskPreview(latest).text
                    : 'No nodes yet'
                  return (
                    <div key={session.id} className="mobile-session-row-wrap">
                      <button
                        type="button"
                        className="mobile-session-row"
                        onClick={() => onSelectSession(session.id)}
                      >
                        <span className="mobile-session-row__index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="mobile-session-row__body">
                          <span className="mobile-session-row__title">{session.title}</span>
                          <span className="mobile-session-row__meta">
                            {nodes.length} {nodes.length === 1 ? 'node' : 'nodes'} · {formatRelative(session.updatedAt)}
                          </span>
                          <span className="mobile-session-row__summary">
                            {latest ? (
                              <>
                                <span
                                  className={`status-dot ${statusDotClass(latest.status)}`}
                                  aria-hidden="true"
                                />
                                <span
                                  className={`mobile-session-row__summary-label mobile-session-row__summary-label--${latest.status}`}
                                >
                                  {statusLabel(latest.status)}
                                </span>
                                {latest.status === 'running' && (
                                  <>
                                    <span className="mobile-session-row__timing">
                                      work {formatWorkingTime(workingElapsedMs(latest, liveNow))}
                                    </span>
                                    <span className="mobile-session-row__timing mobile-session-row__timing--response">
                                      last {formatResponseAge(latestResponseAgeMs(latest, liveNow))}
                                    </span>
                                  </>
                                )}
                                <span className="mobile-session-row__snippet">{snippet}</span>
                              </>
                            ) : (
                              <span className="mobile-session-row__snippet">No nodes yet</span>
                            )}
                          </span>
                        </span>
                        <span className="mobile-session-row__arrow" aria-hidden="true">→</span>
                      </button>
                      <button
                        type="button"
                        className="mobile-session-rename"
                        onClick={() => onRenameSession(session)}
                        aria-label={`Rename tree ${session.title}`}
                        title="Rename tree"
                      >
                        <EditIcon size={14} />
                      </button>
                      <button
                        type="button"
                        className="mobile-session-archive"
                        onClick={() => onArchiveSession(session)}
                        aria-label={`Archive tree ${session.title}`}
                        title="Archive tree"
                      >
                        <ArchiveIcon size={14} />
                      </button>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </section>
      )}
    </main>
  )
}
