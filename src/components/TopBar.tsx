import type { RuntimeInfo, SessionRecord, TaskNode } from '../../shared/types'
import type { ConnectionStatus } from '../hooks/useForest'
import type { TreeSwitchSignal } from '../lib/tree-switch'
import { cardTitle } from '../lib/format'
import {
  ACTIVE_NEW_QUICK_FILTER,
  filterNodes,
  isActiveNewQuickFilter,
  setFilterFocusRoot,
  toggleActiveNewQuickFilter,
  type NodeFilterCounts,
  type NodeFilterState,
} from '../lib/node-filter'
import { FilterMenu } from './FilterMenu'
import { FlowFilterToggle, AgentNotesToggle } from './FlowFilterToggle'
import { TreeSwitcher } from './TreeSwitcher'
import { SubtreeFocusChip } from './SubtreeFocusChip'

interface TopBarProps {
  runtime: RuntimeInfo
  connection: ConnectionStatus
  sessions: SessionRecord[]
  nodes: TaskNode[]
  selectedSessionId: string | null
  activeCount: number
  archivedCount: number
  onRuntime: () => void
  onActivity: () => void
  onSelectSession: (sessionId: string | null) => void
  onRenameSession: (session: SessionRecord) => void
  onArchiveSession: (session: SessionRecord) => void
  onShowArchived: () => void
  showFilter: boolean
  filter: NodeFilterState
  filterCounts: NodeFilterCounts
  filterVisibleCount: number
  filterTotalCount: number
  onFilterChange: (next: NodeFilterState) => void
  onClearFilter: () => void
  showTreeSwitcher: boolean
  treeSwitch?: TreeSwitchSignal | null
}

function runtimeDot(runtime: RuntimeInfo, connection: ConnectionStatus): string {
  if (connection === 'reconnecting') return 'is-warn'
  if (runtime.status === 'error') return 'is-error'
  if (runtime.mode === 'demo') return 'is-demo'
  return 'is-live'
}

export function TopBar({
  runtime,
  connection,
  sessions,
  nodes,
  selectedSessionId,
  activeCount,
  archivedCount,
  onRuntime,
  onActivity,
  onSelectSession,
  onRenameSession,
  onArchiveSession,
  onShowArchived,
  showFilter,
  filter,
  filterCounts,
  filterVisibleCount,
  filterTotalCount,
  onFilterChange,
  onClearFilter,
  showTreeSwitcher,
  treeSwitch,
}: TopBarProps) {
  // Keep the quick toggle scoped the same way as the Filter dropdown: the
  // selected tree, or every visible node when the forest index is shown.
  const quickScope = selectedSessionId
    ? nodes.filter((node) => node.sessionId === selectedSessionId)
    : nodes
  const quickActive = isActiveNewQuickFilter(filter)
  const quickCount = filterNodes(quickScope, {
    ...ACTIVE_NEW_QUICK_FILTER,
    hideAgentNotes: filter.hideAgentNotes,
    ...(filter.focusRootId ? { focusRootId: filter.focusRootId } : {}),
  }).length
  const focusNode = selectedSessionId && filter.focusRootId
    ? nodes.find((node) => node.id === filter.focusRootId)
    : undefined

  return (
    <header className="topbar" aria-label="Primary navigation">
      <div className="topbar__left">
        {showTreeSwitcher && (
          <TreeSwitcher
            sessions={sessions}
            nodes={nodes}
            selectedSessionId={selectedSessionId}
            onSelectSession={onSelectSession}
            archivedCount={archivedCount}
            onArchiveSession={onArchiveSession}
            onRenameSession={onRenameSession}
            onShowArchived={onShowArchived}
            switchSignal={treeSwitch}
          />
        )}
        <button
          type="button"
          className="link-button link-button--runtime"
          onClick={onRuntime}
          aria-haspopup="dialog"
        >
          <span className={`status-dot ${runtimeDot(runtime, connection)}`} aria-hidden="true" />
          Runtime
        </button>
        <button
          type="button"
          className="link-button link-button--activity"
          onClick={onActivity}
          aria-haspopup="dialog"
          aria-label={`Forest activity, ${activeCount} work nodes in flight`}
        >
          <span className={`status-dot ${activeCount > 0 ? 'is-live' : ''}`} aria-hidden="true" />
          Activity
          {activeCount > 0 && <span className="topbar-count">{activeCount}</span>}
        </button>
      </div>

      <nav className="topbar__right" aria-label="Filters">
        {showFilter && (
          <div className="topbar-filter-group">
            {focusNode && (
              <SubtreeFocusChip
                title={cardTitle(focusNode)}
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
              visibleCount={filterVisibleCount}
              totalCount={filterTotalCount}
              onChange={onFilterChange}
              onClear={onClearFilter}
            />
          </div>
        )}
      </nav>
    </header>
  )
}
