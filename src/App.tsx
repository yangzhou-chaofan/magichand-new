import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ForestState, LinkArtifact, NodeCreateMode, ReferenceFile, SessionRecord, TaskNode } from '../shared/types'
import { ActivityPanel } from './components/ActivityPanel'
import { AnalyticsPanel } from './components/AnalyticsPanel'
import { ArchivePanel } from './components/ArchivePanel'
import { CompletionCenter, CompletionToasts } from './components/CompletionCenter'
import { Composer } from './components/Composer'
import { FocusOverlay } from './components/FocusOverlay'
import { FilePreviewDialog } from './components/FilePreviewDialog'
import { ImportChatDialog } from './components/ImportChatDialog'
import { ForestCanvas } from './components/ForestCanvas'
import { GanttPanel } from './components/GanttPanel'
import { MindmapPanel } from './components/MindmapPanel'
import { MobileForest } from './components/MobileForest'
import { NoticeStack } from './components/NoticeStack'
import { RenameDialog } from './components/RenameDialog'
import { RuntimePopover } from './components/RuntimePopover'
import { TopBar } from './components/TopBar'
import { useCompletions } from './hooks/useCompletions'
import { useBloomDensity } from './hooks/useBloomDensity'
import { useCardSize } from './hooks/useCardSize'
import { useForest } from './hooks/useForest'
import { useLiveClock } from './hooks/useLiveClock'
import { useMediaQuery } from './hooks/useMediaQuery'
import { useTextScale } from './hooks/useTextScale'
import { useTheme } from './hooks/useTheme'
import { partitionForest } from './lib/archive'
import type { CompletionAlert, CompletionItem } from './lib/completions'
import { cardTitle, countTasks } from './lib/format'
import {
  BROWSER_TIME_ZONE,
  FILTER_TIME_ZONE_STORAGE_KEY,
  countNodeFilters,
  filterNodes,
  isNodeTimeFilterActive,
  leavesFilterAfterRead,
  matchesNodeFilter,
  nodeFilterForProject,
  nodeInFocusSubtree,
  parseFilterTimeZonePreference,
  readStoredFilterTimeZone,
  readStoredNodeFiltersByProject,
  resolveFilterTimeZone,
  serializeNodeFiltersByProject,
  setFilterFocusRoot,
  setNodeFilterForProject,
  subtreeIdsForRoot,
  EMPTY_NODE_FILTER,
  NODE_FILTERS_BY_PROJECT_STORAGE_KEY,
  ROOT_FILTER_SCOPE,
  type NodeFilterByProject,
  type NodeFilterState,
} from './lib/node-filter'
import { ancestorsOf } from './lib/layout'
import { isExternalLink, linkArtifactOf } from './lib/artifacts'
import { nextTreeId, type TreeSwitchSignal } from './lib/tree-switch'
import { effectiveFoldedIds } from './lib/note-groups'
import { editResultToast, type NodeEditOptions } from './lib/node-edit'
import { hasUnreadResult } from './lib/read-state'
import { isPerspectiveId, type PerspectiveId } from './lib/perspective'
import { NodeHistoryToolbar } from './components/NodeHistoryToolbar'
import { nodeHistory } from './lib/node-history'
import type { LocateRequest } from './lib/locate'
import { prefersReducedMotion, type Rect } from './lib/motion'

interface FocusState {
  nodeId: string
  origin: Rect
  /** Return keyboard focus to the originating card when the detail closes. */
  restoreFocus: boolean
}

const FOLD_STORAGE_KEY = 'magichand:folded'
const PERSPECTIVE_STORAGE_KEY = 'magichand:perspective'

function readIdsBySession(storageKey: string): Record<string, string[]> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const result: Record<string, string[]> = {}
    for (const [sessionId, ids] of Object.entries(parsed as Record<string, unknown>)) {
      if (!sessionId || !Array.isArray(ids)) continue
      result[sessionId] = ids.filter((id): id is string => typeof id === 'string')
    }
    return result
  } catch {
    return {}
  }
}

function readFoldedBySession(): Record<string, string[]> {
  return readIdsBySession(FOLD_STORAGE_KEY)
}

function readPerspective(): PerspectiveId {
  if (typeof window === 'undefined') return 'flow'
  try {
    const stored = window.localStorage.getItem(PERSPECTIVE_STORAGE_KEY)
    return isPerspectiveId(stored) ? stored : 'flow'
  } catch {
    return 'flow'
  }
}

function readInitialFilterTimeZone(): string {
  if (typeof window === 'undefined') return BROWSER_TIME_ZONE
  try {
    return readStoredFilterTimeZone((key) => window.localStorage.getItem(key))
  } catch {
    return BROWSER_TIME_ZONE
  }
}

function readInitialNodeFilters(): NodeFilterByProject {
  if (typeof window === 'undefined') return {}
  try {
    const storedView = window.localStorage.getItem('magichand:view')
    const legacySessionId =
      storedView === 'root' || !storedView ? ROOT_FILTER_SCOPE : storedView
    return readStoredNodeFiltersByProject(
      (key) => window.localStorage.getItem(key),
      legacySessionId,
    )
  } catch {
    return {}
  }
}

function LoadingScreen({ error }: { error: string | null }) {
  return (
    <div className="loading-screen">
      <div className="loading-brand">
        <span className="brand__name">Magic Hand</span>
        <span className="brand__sub">prompt forest</span>
      </div>
      <div className="loading-line">
        <span className="status-dot is-live" aria-hidden="true" />
        {error ? 'Waiting for the local API…' : 'Assembling the forest…'}
      </div>
      {error && <p className="loading-error">{error}</p>}
      <p className="loading-hint">
        Start the local API with <code>npm run dev</code> or <code>npm run dev:api</code>.
      </p>
    </div>
  )
}

export default function App() {
  const {
    state,
    connection,
    loadError,
    importSession,
    createSession,
    uploadReference,
    createTask,
    createNote,
    createNode,
    updateNodeContent,
    markNodeRead,
    deleteNode,
    retryNode,
    stopNode,
    resumeNode,
    askNode,
    renameSession,
    archiveSession,
    restoreSession,
    decideApproval,
  } = useForest()
  const mobile = useMediaQuery('(max-width: 900px)')
  const {
    scale: textScale,
    setScale: setTextScale,
    stepScale,
    canDecrease: canDecreaseTextSize,
    canIncrease: canIncreaseTextSize,
  } = useTextScale()
  const {
    density: bloomDensity,
    setDensity: setBloomDensity,
    stepDensity: stepBloomDensity,
    canDecrease: canDecreaseBloomDensity,
    canIncrease: canIncreaseBloomDensity,
  } = useBloomDensity()
  const {
    range: cardSizeRange,
    setMinWidth: setCardMinWidth,
    setMaxWidth: setCardMaxWidth,
    setMinHeight: setCardMinHeight,
    setMaxHeight: setCardMaxHeight,
  } = useCardSize()
  const { theme, themePreference, setThemePreference } = useTheme()
  const [selectedSessionId, setSelectedSessionId] = useState<string | null | undefined>(undefined)
  const initialized = useRef(false)
  const [runtimeOpen, setRuntimeOpen] = useState(false)
  const [activityOpen, setActivityOpen] = useState(false)
  const [ganttOpen, setGanttOpen] = useState(false)
  const [completionsOpen, setCompletionsOpen] = useState(false)
  const [mindmapOpen, setMindmapOpen] = useState(false)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [analyticsOpen, setAnalyticsOpen] = useState(false)
  const [importSeed, setImportSeed] = useState<string | null>(null)
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null)
  const [filePreviewPath, setFilePreviewPath] = useState<string | null>(null)
  const [treeSwitch, setTreeSwitch] = useState<TreeSwitchSignal | null>(null)
  const [perspective, setPerspectiveState] = useState<PerspectiveId>(readPerspective)
  const [nodeFiltersByProject, setNodeFiltersByProject] =
    useState<NodeFilterByProject>(readInitialNodeFilters)
  const [filterTimeZonePreference, setFilterTimeZonePreference] = useState<string>(
    readInitialFilterTimeZone,
  )
  const filterScope = selectedSessionId ?? ROOT_FILTER_SCOPE
  const nodeFilter = nodeFiltersByProject[filterScope] ?? EMPTY_NODE_FILTER
  const filterTimeZone = useMemo(
    () => resolveFilterTimeZone(filterTimeZonePreference),
    [filterTimeZonePreference],
  )
  const timeFilterActive = isNodeTimeFilterActive(nodeFilter)
  const liveFilterNow = useLiveClock(timeFilterActive, 30_000)
  const filterNow = timeFilterActive ? liveFilterNow : Date.now()
  const [foldedBySession, setFoldedBySession] = useState<Record<string, string[]>>(
    readFoldedBySession,
  )
  const [focus, setFocus] = useState<FocusState | null>(null)
  const [focusClosing, setFocusClosing] = useState(false)
  // Node whose card should regain keyboard focus once the detail overlay closes.
  const pendingFocusRestoreRef = useRef<string | null>(null)
  const [locateRequest, setLocateRequest] = useState<LocateRequest | null>(null)
  const [historyCursor, setHistoryCursor] = useState<string | null>(null)
  const locateTokenRef = useRef(0)
  const mobileLocateTokenRef = useRef(0)
  const [toast, setToast] = useState<string | null>(null)
  const toastTimer = useRef<number | null>(null)
  const markingReadRef = useRef<Set<string>>(new Set())

  const showToast = useCallback((message: string) => {
    setToast(message)
    if (toastTimer.current) window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 5_000)
  }, [])

  const setPerspective = useCallback((next: PerspectiveId) => {
    setPerspectiveState(next)
    try {
      window.localStorage.setItem(PERSPECTIVE_STORAGE_KEY, next)
    } catch {
      // Persistence is optional.
    }
  }, [])

  const updateNodeFilterForProject = useCallback(
    (sessionId: string | null | undefined, next: NodeFilterState) => {
      setNodeFiltersByProject((previous) => {
        const updated = setNodeFilterForProject(previous, sessionId, next)
        try {
          window.localStorage.setItem(
            NODE_FILTERS_BY_PROJECT_STORAGE_KEY,
            serializeNodeFiltersByProject(updated),
          )
        } catch {
          // Persistence is optional.
        }
        return updated
      })
    },
    [],
  )

  const setNodeFilter = useCallback(
    (next: NodeFilterState) => {
      updateNodeFilterForProject(filterScope, next)
    },
    [filterScope, updateNodeFilterForProject],
  )

  const clearNodeFilter = useCallback(() => {
    updateNodeFilterForProject(filterScope, EMPTY_NODE_FILTER)
  }, [filterScope, updateNodeFilterForProject])

  const updateFilterTimeZone = useCallback((next: string) => {
    const normalized = parseFilterTimeZonePreference(next)
    setFilterTimeZonePreference(normalized)
    try {
      window.localStorage.setItem(FILTER_TIME_ZONE_STORAGE_KEY, normalized)
    } catch {
      // Persistence is optional.
    }
  }, [])

  // Perspective control was removed from the desktop top bar; keep desktop on
  // Flow so an older saved perspective can never strand the tree view.
  useEffect(() => {
    if (!mobile && perspective !== 'flow') setPerspective('flow')
  }, [mobile, perspective, setPerspective])

  const handleTextScaleStep = useCallback(
    (direction: -1 | 1) => {
      const next = stepScale(direction)
      if (next !== textScale) showToast(`Text size: ${Math.round(next * 100)}%`)
    },
    [showToast, stepScale, textScale],
  )

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current)
    }
  }, [])

  useEffect(() => {
    try {
      window.localStorage.setItem(FOLD_STORAGE_KEY, JSON.stringify(foldedBySession))
    } catch {
      // Private browsing or a full quota should never break the map.
    }
  }, [foldedBySession])

  const partition = useMemo(() => (state ? partitionForest(state) : null), [state])
  const visibleState = partition?.activeState ?? null
  const {
    items: completionItems,
    unseenKeys: unseenCompletionKeys,
    alerts: completionAlerts,
    markAllCompletionsSeen,
    markNodeCompletionsSeen,
    dismissCompletionAlert,
    clearCompletionAlerts,
  } = useCompletions(visibleState)

  useEffect(() => {
    if (!state || initialized.current) return
    initialized.current = true
    const active = state.sessions.filter((session) => !session.archivedAt)
    let next: string | null
    const stored = window.localStorage.getItem('magichand:view')
    if (stored === 'root') {
      next = null
    } else if (stored && active.some((session) => session.id === stored)) {
      next = stored
    } else {
      next = active[0]?.id ?? null
    }
    setSelectedSessionId(next)
  }, [state])

  // The id selected by an import response can arrive one render before the
  // new session exists in state; keep that pending id instead of snapping
  // back to an older tree while the state update settles.
  const pendingSessionIdRef = useRef<string | null>(null)

  // If the tree being viewed is archived (here or in another tab), move to
  // another active tree instead of leaving the canvas on an empty selection.
  useEffect(() => {
    if (!state || selectedSessionId === undefined || selectedSessionId === null) return
    const current = state.sessions.find((session) => session.id === selectedSessionId)
    if (current && !current.archivedAt) {
      if (pendingSessionIdRef.current === selectedSessionId) pendingSessionIdRef.current = null
      return
    }
    if (!current && pendingSessionIdRef.current === selectedSessionId) return
    const next = state.sessions.find((session) => !session.archivedAt)?.id ?? null
    setSelectedSessionId(next)
    try {
      window.localStorage.setItem('magichand:view', next ?? 'root')
    } catch {
      // Persistence is optional.
    }
  }, [state, selectedSessionId])

  const selectSession = useCallback((id: string | null) => {
    setHistoryCursor(null)
    setSelectedSessionId(id)
    setRuntimeOpen(false)
    setActivityOpen(false)
    setGanttOpen(false)
    setCompletionsOpen(false)
    setMindmapOpen(false)
    setArchivedOpen(false)
    setAnalyticsOpen(false)
    setImportSeed(null)
    window.localStorage.setItem('magichand:view', id ?? 'root')
  }, [])

  const handleImportedSession = useCallback(
    (session: SessionRecord) => {
      pendingSessionIdRef.current = session.id
      selectSession(session.id)
      showToast(`Tree created from Cohub chat “${session.title}” — continue below.`)
    },
    [selectSession, showToast],
  )

  const handleCreateEmptyTree = useCallback(async () => {
    try {
      const response = await createSession()
      pendingSessionIdRef.current = response.session.id
      selectSession(response.session.id)
      showToast('New empty tree created — nothing runs until you add a task.')
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Could not create a new tree.')
      return false
    }
  }, [createSession, selectSession, showToast])

  const activeSession = useMemo(
    () =>
      selectedSessionId
        ? visibleState?.sessions.find((session) => session.id === selectedSessionId)
        : undefined,
    [selectedSessionId, visibleState?.sessions],
  )
  const activeNodes = useMemo(
    () =>
      selectedSessionId
        ? (visibleState?.nodes.filter((node) => node.sessionId === selectedSessionId) ?? [])
        : [],
    [selectedSessionId, visibleState?.nodes],
  )
  // The filter dropdown summarizes the current tree, or the whole forest when
  // the forest index is selected. When a subtree root is focused, the scope is
  // that branch only so counts and filters match the tree on screen.
  const filterScopeNodes = useMemo(() => {
    const base = selectedSessionId ? activeNodes : visibleState?.nodes ?? []
    const rootId = nodeFilter.focusRootId
    if (!selectedSessionId || !rootId) return base
    const ids = subtreeIdsForRoot(base, rootId)
    return ids ? base.filter((node) => ids.has(node.id)) : base
  }, [activeNodes, nodeFilter.focusRootId, selectedSessionId, visibleState?.nodes])
  // Drop a saved focus root once that node disappears (deleted or removed on
  // another device) instead of leaving an empty or stale branch filter behind.
  useEffect(() => {
    if (!selectedSessionId) return
    const currentFilter = nodeFiltersByProject[selectedSessionId]
    const rootId = currentFilter?.focusRootId
    if (!rootId) return
    if (activeNodes.some((node) => node.id === rootId)) return
    updateNodeFilterForProject(selectedSessionId, setFilterFocusRoot(currentFilter, null))
  }, [activeNodes, nodeFiltersByProject, selectedSessionId, updateNodeFilterForProject])
  const filterOptions = { now: filterNow, timeZone: filterTimeZone }
  const filterCounts = countNodeFilters(filterScopeNodes, filterOptions)
  const matchingNodes = filterNodes(filterScopeNodes, nodeFilter, filterOptions)
  const filterVisibleCount = matchingNodes.length
  const taskCounts = useMemo(() => countTasks(visibleState?.nodes ?? []), [visibleState?.nodes])
  const activeFoldedIds = useMemo(
    () =>
      effectiveFoldedIds(
        activeNodes,
        new Set(selectedSessionId ? foldedBySession[selectedSessionId] ?? [] : []),
      ),
    [activeNodes, foldedBySession, selectedSessionId],
  )

  const focusNode = focus
    ? visibleState?.nodes.find((node) => node.id === focus.nodeId)
    : undefined
  const focusSession = focusNode
    ? visibleState?.sessions.find((session) => session.id === focusNode.sessionId)
    : undefined
  const focusNodes = focusNode
    ? visibleState?.nodes.filter((node) => node.sessionId === focusNode.sessionId) ?? []
    : []
  const focusIndex = focusNodes.findIndex((node) => node.id === focusNode?.id)
  const focusChildCount = useMemo(
    () => (focusNode ? focusNodes.filter((item) => item.parentId === focusNode.id).length : 0),
    [focusNode, focusNodes],
  )
  const renamingSession = renamingSessionId
    ? state?.sessions.find((session) => session.id === renamingSessionId)
    : undefined

  useEffect(() => {
    if (focus && state && !focusNode) {
      setFocus(null)
      setFocusClosing(false)
    }
  }, [focus, focusNode, state])

  // Opening a card's detail moves focus into the overlay. Returning from it
  // puts keyboard focus back on the same card so the yellow selection ring and
  // arrow-key navigation continue from where the user left off.
  useEffect(() => {
    if (focus !== null) return
    const nodeId = pendingFocusRestoreRef.current
    if (!nodeId) return
    pendingFocusRestoreRef.current = null
    const card = Array.from(document.querySelectorAll<HTMLElement>('[data-task-id]')).find(
      (element) =>
        element.dataset.taskId === nodeId &&
        !element.closest('.is-exiting, .is-filter-hidden, [aria-hidden="true"]'),
    )
    card?.focus({ preventScroll: true })
  }, [focus])

  // Opening a node also acknowledges its row in the cross-tree Done inbox.
  const focusedNodeId = focusNode?.id
  useEffect(() => {
    if (focusedNodeId) markNodeCompletionsSeen(focusedNodeId)
  }, [focusedNodeId, markNodeCompletionsSeen])

  // Explicit acknowledgement: opening a node or selecting its Activity row.
  // Nothing else clears the unread marker, so a NEW highlight never fades on
  // its own while the panel is open, refreshed, or reopened.
  const markNodeAsRead = useCallback(
    (node: TaskNode) => {
      if (!hasUnreadResult(node) || markingReadRef.current.has(node.id)) return
      const nodeId = node.id
      markingReadRef.current.add(nodeId)
      markNodeRead(nodeId)
        .catch(() => {
          // Leave the marker in place so a later open or click can retry.
        })
        .finally(() => {
          markingReadRef.current.delete(nodeId)
        })
    },
    [markNodeRead],
  )

  // Opening a node counts as reading its result. This also covers a result that
  // arrives while its Focus overlay is already open.
  useEffect(() => {
    if (!focus || !focusNode) return
    markNodeAsRead(focusNode)
  }, [focus, focusNode, markNodeAsRead])

  const openLinkArtifact = useCallback((link: LinkArtifact) => {
    const target = link.url.trim()
    if (!target) return
    if (isExternalLink(target)) {
      window.open(target, '_blank', 'noopener,noreferrer')
      return
    }
    setFilePreviewPath(target)
  }, [])

  const openTaskDetails = useCallback(
    (node: TaskNode, rect: DOMRect) => {
      pendingFocusRestoreRef.current = null
      const active = document.activeElement
      let restoreFocus = false
      if (active instanceof HTMLElement && active.matches('[data-task-id]')) {
        try {
          restoreFocus = active.matches(':focus-visible')
        } catch {
          restoreFocus = true
        }
      }
      selectSession(node.sessionId)
      setHistoryCursor(node.id)
      setFocusClosing(false)
      setFocus({
        nodeId: node.id,
        origin: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        restoreFocus,
      })
    },
    [selectSession],
  )

  /** Link result nodes open their target directly; everything else opens Focus. */
  const openTask = useCallback(
    (node: TaskNode, rect: DOMRect) => {
      const link = linkArtifactOf(node)
      if (link) {
        openLinkArtifact(link)
        markNodeAsRead(node)
        markNodeCompletionsSeen(node.id)
        return
      }
      openTaskDetails(node, rect)
    },
    [markNodeAsRead, markNodeCompletionsSeen, openLinkArtifact, openTaskDetails],
  )

  // Focusing a node from Activity moves the camera and highlights the card;
  // it never opens the detail overlay. Ancestors are unfolded so the card is
  // actually rendered in the Flow tree.
  const locateNode = useCallback(
    (node: TaskNode, options?: { force?: boolean }) => {
      // Use the target project's own saved filter: opening a node in another
      // tree must not clear or inspect the tree we are leaving.
      const rawFilter = nodeFilterForProject(nodeFiltersByProject, node.sessionId)
      // Clicking an Activity row also marks the node read, so a NEW result can
      // drop out of the current filter right away. Keep that filter on and let
      // the card leave instead of revealing the full tree or moving the camera
      // to a card that is about to disappear. Notification focus does not mark
      // the result read, so it can always move the camera to the card.
      const targetFilterOptions = { timeZone: filterTimeZone }
      // Keep the filter when the target is already visible; if the filter hides
      // it, drop the subtree focus and then the rules so locating lands on a
      // rendered card.
      let targetFilter = rawFilter
      if (!nodeInFocusSubtree(visibleState?.nodes ?? [], targetFilter, node.id)) {
        targetFilter = setFilterFocusRoot(targetFilter, null)
      }
      if (!matchesNodeFilter(node, targetFilter, targetFilterOptions)) {
        targetFilter = EMPTY_NODE_FILTER
      }
      if (targetFilter !== rawFilter) {
        updateNodeFilterForProject(node.sessionId, targetFilter)
      }
      const leavesFilter = options?.force
        ? false
        : leavesFilterAfterRead(node, targetFilter, targetFilterOptions)
      setFoldedBySession((previous) => {
        const current = previous[node.sessionId]
        if (!current?.length) return previous
        const ancestors = ancestorsOf(visibleState?.nodes ?? [], node.id)
        ancestors.delete(node.id)
        if (![...ancestors].some((id) => current.includes(id))) return previous
        return {
          ...previous,
          [node.sessionId]: current.filter((id) => !ancestors.has(id)),
        }
      })
      selectSession(node.sessionId)
      setFocus(null)
      setFocusClosing(false)
      if (!leavesFilter) {
        setHistoryCursor(node.id)
        locateTokenRef.current += 1
        setLocateRequest({
          nodeId: node.id,
          sessionId: node.sessionId,
          token: locateTokenRef.current,
        })
      }
    },
    [
      filterTimeZone,
      nodeFiltersByProject,
      selectSession,
      updateNodeFilterForProject,
      visibleState?.nodes,
    ],
  )

  // Every newly created node (new task, note, thought or child node) should
  // come into view instead of landing off-screen. Reuse the camera-locate
  // request so desktop pans/centers and mobile scrolls with the same highlight.
  const locateCreatedNode = useCallback(
    (node: TaskNode, nodes: readonly TaskNode[]) => {
      const rawFilter = nodeFilterForProject(nodeFiltersByProject, node.sessionId)
      let targetFilter = rawFilter
      if (!nodeInFocusSubtree([...nodes], targetFilter, node.id)) {
        targetFilter = setFilterFocusRoot(targetFilter, null)
      }
      if (!matchesNodeFilter(node, targetFilter, { timeZone: filterTimeZone })) {
        targetFilter = EMPTY_NODE_FILTER
      }
      if (targetFilter !== rawFilter) {
        updateNodeFilterForProject(node.sessionId, targetFilter)
      }
      setFoldedBySession((previous) => {
        const current = previous[node.sessionId]
        if (!current?.length) return previous
        const ancestors = ancestorsOf([...nodes], node.id)
        ancestors.delete(node.id)
        if (![...ancestors].some((id) => current.includes(id))) return previous
        return {
          ...previous,
          [node.sessionId]: current.filter((id) => !ancestors.has(id)),
        }
      })
      selectSession(node.sessionId)
      setFocus(null)
      setFocusClosing(false)
      setHistoryCursor(node.id)
      locateTokenRef.current += 1
      setLocateRequest({
        nodeId: node.id,
        sessionId: node.sessionId,
        token: locateTokenRef.current,
      })
    },
    [
      filterTimeZone,
      nodeFiltersByProject,
      selectSession,
      updateNodeFilterForProject,
    ],
  )

  // On mobile there is no pannable canvas; scroll the matching card into view
  // and apply the same highlight pulse used by the desktop tree.
  useEffect(() => {
    if (!mobile || !locateRequest) return
    if (selectedSessionId !== locateRequest.sessionId) return
    if (mobileLocateTokenRef.current === locateRequest.token) return
    mobileLocateTokenRef.current = locateRequest.token

    let cancelled = false
    let frame = 0
    let removeTimer = 0
    let cleanup = () => {}
    const started = performance.now()
    const findTarget = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-task-id]')).find(
        (element) => element.dataset.taskId === locateRequest.nodeId,
      )
    const tryLocate = () => {
      if (cancelled) return
      const target = findTarget()
      if (!target) {
        if (performance.now() - started < 2500) frame = requestAnimationFrame(tryLocate)
        return
      }
      target.setAttribute('data-located', 'true')
      target.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'center',
        inline: 'nearest',
      })
      removeTimer = window.setTimeout(() => {
        target.removeAttribute('data-located')
      }, 2600)
    }
    cleanup = () => {
      cancelled = true
      cancelAnimationFrame(frame)
      window.clearTimeout(removeTimer)
      document
        .querySelectorAll<HTMLElement>('[data-located="true"]')
        .forEach((element) => element.removeAttribute('data-located'))
    }
    frame = requestAnimationFrame(tryLocate)
    return cleanup
  }, [locateRequest, mobile, selectedSessionId])

  const openCompletions = useCallback(() => {
    setRuntimeOpen(false)
    setActivityOpen(false)
    setGanttOpen(false)
    setMindmapOpen(false)
    setArchivedOpen(false)
    clearCompletionAlerts()
    setCompletionsOpen(true)
  }, [clearCompletionAlerts])

  const closeCompletions = useCallback(() => {
    setCompletionsOpen(false)
    markAllCompletionsSeen()
  }, [markAllCompletionsSeen])

  const toggleRuntime = useCallback(() => {
    setActivityOpen(false)
    setGanttOpen(false)
    setCompletionsOpen(false)
    setMindmapOpen(false)
    setArchivedOpen(false)
    setRuntimeOpen((open) => !open)
  }, [])

  const toggleActivity = useCallback(() => {
    setRuntimeOpen(false)
    setGanttOpen(false)
    setCompletionsOpen(false)
    setMindmapOpen(false)
    setArchivedOpen(false)
    setActivityOpen((open) => !open)
  }, [])

  const openGanttFromActivity = useCallback(() => {
    setRuntimeOpen(false)
    setActivityOpen(false)
    setCompletionsOpen(false)
    setMindmapOpen(false)
    setArchivedOpen(false)
    setGanttOpen(true)
  }, [])

  const toggleMindmap = useCallback(() => {
    setRuntimeOpen(false)
    setActivityOpen(false)
    setGanttOpen(false)
    setCompletionsOpen(false)
    setArchivedOpen(false)
    setMindmapOpen((open) => !open)
  }, [])

  const toggleArchived = useCallback(() => {
    setRuntimeOpen(false)
    setActivityOpen(false)
    setGanttOpen(false)
    setCompletionsOpen(false)
    setMindmapOpen(false)
    setArchivedOpen((open) => !open)
  }, [])

  const openRenameSession = useCallback((session: SessionRecord) => {
    setRuntimeOpen(false)
    setActivityOpen(false)
    setGanttOpen(false)
    setCompletionsOpen(false)
    setMindmapOpen(false)
    setArchivedOpen(false)
    setRenamingSessionId(session.id)
  }, [])

  const handleOpenCompletion = useCallback(
    (item: CompletionItem, rect: DOMRect) => {
      setCompletionsOpen(false)
      markAllCompletionsSeen()
      openTask(item.node, rect)
    },
    [markAllCompletionsSeen, openTask],
  )

  const handleOpenCompletionAlert = useCallback(
    (alert: CompletionAlert) => {
      dismissCompletionAlert(alert.id)
      if (alert.items.length === 1) {
        const item = alert.items[0]
        const origin =
          typeof DOMRect !== 'undefined'
            ? new DOMRect(window.innerWidth / 2, 84, 0, 0)
            : ({ left: window.innerWidth / 2, top: 84, width: 0, height: 0 } as DOMRect)
        openTask(item.node, origin)
        return
      }
      openCompletions()
    },
    [dismissCompletionAlert, openCompletions, openTask],
  )

  // Focusing from a notification or the finished inbox moves the camera to the
  // node without opening its detail overlay. The result stays unread until the
  // node is actually opened, so it remains highlighted on the map.
  const handleFocusCompletion = useCallback(
    (item: CompletionItem) => {
      markNodeCompletionsSeen(item.node.id)
      locateNode(item.node, { force: true })
    },
    [locateNode, markNodeCompletionsSeen],
  )

  const handleFocusCompletionAlert = useCallback(
    (alert: CompletionAlert) => {
      dismissCompletionAlert(alert.id)
      const item = alert.items[0]
      if (!item) return
      handleFocusCompletion(item)
    },
    [dismissCompletionAlert, handleFocusCompletion],
  )

  const handleToggleFold = useCallback((sessionId: string, nodeId: string) => {
    setFoldedBySession((previous) => {
      const current = previous[sessionId] ?? []
      const next = current.includes(nodeId)
        ? current.filter((id) => id !== nodeId)
        : [...current, nodeId]
      return { ...previous, [sessionId]: next }
    })
  }, [])

  const handleSetFolded = useCallback((sessionId: string, nodeIds: string[]) => {
    setFoldedBySession((previous) => ({
      ...previous,
      [sessionId]: [...new Set(nodeIds)],
    }))
  }, [])

  const handleToggleActiveFold = useCallback(
    (nodeId: string) => {
      if (selectedSessionId) handleToggleFold(selectedSessionId, nodeId)
    },
    [handleToggleFold, selectedSessionId],
  )

  // Focus a card as the root of a temporary tree: the node and its descendants
  // become the filter scope for this project. Clicking the same focused root
  // again (or the chip's clear button) returns to the full tree.
  const handleFocusSubtree = useCallback(
    (node: TaskNode) => {
      const currentFilter = nodeFilterForProject(nodeFiltersByProject, node.sessionId)
      const nextRoot = currentFilter.focusRootId === node.id ? null : node.id
      updateNodeFilterForProject(node.sessionId, setFilterFocusRoot(currentFilter, nextRoot))
      selectSession(node.sessionId)
      if (!nextRoot) {
        showToast('Subtree focus cleared — showing the full tree.')
        return
      }
      if (mobile) {
        locateTokenRef.current += 1
        setLocateRequest({
          nodeId: node.id,
          sessionId: node.sessionId,
          token: locateTokenRef.current,
        })
      }
      showToast(`Focused on “${cardTitle(node)}” — showing only this branch.`)
    },
    [mobile, nodeFiltersByProject, selectSession, showToast, updateNodeFilterForProject],
  )

  const handleUploadReference = useCallback(
    async (file: File): Promise<ReferenceFile> => {
      try {
        return await uploadReference(file)
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not upload the reference file.')
        throw error
      }
    },
    [showToast, uploadReference],
  )

  const handleCreate = useCallback(
    async (prompt: string, mode: 'inherit' | 'new', references: ReferenceFile[] = []) => {
      if (!state) return false
      try {
        const response = await createTask({
          prompt,
          mode,
          sessionId: mode === 'inherit' ? activeSession?.id ?? null : null,
          ...(references.length > 0 ? { references } : {}),
        })
        locateCreatedNode(response.node, response.state.nodes)
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not create the task.')
        return false
      }
    },
    [activeSession?.id, createTask, locateCreatedNode, showToast, state],
  )

  const handleCreateNote = useCallback(
    async (content: string, references: ReferenceFile[] = []) => {
      if (!activeSession) {
        showToast('Select a tree before adding a note.')
        return false
      }
      try {
        const response = await createNote({
          sessionId: activeSession.id,
          content,
          ...(references.length > 0 ? { references } : {}),
        })
        locateCreatedNode(response.node, response.state.nodes)
        showToast('Note queued — the agent will read it and decide what to do.')
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not add the note.')
        return false
      }
    },
    [activeSession, createNote, locateCreatedNode, showToast],
  )

  const handleCreateChild = useCallback(
    async (parent: TaskNode, content: string, mode: NodeCreateMode) => {
      try {
        const response = await createNode({
          sessionId: parent.sessionId,
          parentId: parent.id,
          content,
          mode,
        })
        locateCreatedNode(response.node, response.state.nodes)
        showToast(
          mode === 'agent'
            ? 'Child node sent to the agent with its tree position.'
            : 'Thought added to the map.',
        )
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not add the child node.')
        return false
      }
    },
    [createNode, locateCreatedNode, showToast],
  )

  const handleRetryNode = useCallback(
    async (node: TaskNode) => {
      try {
        await retryNode(node.id)
        showToast(
          node.finishReason === 'interrupted'
            ? 'Continue queued — the agent will pick up from saved progress.'
            : 'Retry queued — the agent will run this node again.',
        )
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not retry the failed task.')
        return false
      }
    },
    [retryNode, showToast],
  )

  const handleStopNode = useCallback(
    async (node: TaskNode) => {
      try {
        await stopNode(node.id)
        showToast('Task stopped — saved progress is kept. Resume it any time.')
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not stop this task.')
        return false
      }
    },
    [showToast, stopNode],
  )

  const handleResumeNode = useCallback(
    async (node: TaskNode) => {
      try {
        await resumeNode(node.id)
        showToast('Resume queued — the agent will continue from saved progress.')
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not resume this task.')
        return false
      }
    },
    [resumeNode, showToast],
  )

  const handleDeleteNode = useCallback(
    async (node: TaskNode) => {
      try {
        const response = await deleteNode(node.id)
        const removed = new Set(response.removedIds)
        if (focus && removed.has(focus.nodeId)) {
          setFocus(null)
          setFocusClosing(false)
        }
        if (pendingFocusRestoreRef.current && removed.has(pendingFocusRestoreRef.current)) {
          pendingFocusRestoreRef.current = null
        }
        const filterForNode = nodeFilterForProject(nodeFiltersByProject, node.sessionId)
        if (filterForNode.focusRootId && removed.has(filterForNode.focusRootId)) {
          updateNodeFilterForProject(node.sessionId, setFilterFocusRoot(filterForNode, null))
        }
        const kept = response.reparentedIds.length
        showToast(
          kept > 0
            ? `Node deleted — ${kept} ${kept === 1 ? 'child was' : 'children were'} kept.`
            : 'Node deleted.',
        )
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not delete this node.')
        return false
      }
    },
    [deleteNode, focus, nodeFiltersByProject, showToast, updateNodeFilterForProject],
  )

  const handleAskNode = useCallback(
    async (node: TaskNode) => {
      try {
        await askNode(node.id)
        showToast('Sent to the agent — it will read this node in its tree position.')
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not send this node to the agent.')
        return false
      }
    },
    [askNode, showToast],
  )

  const handleEditNode = useCallback(
    async (node: TaskNode, content: string, options?: NodeEditOptions) => {
      try {
        const reevaluate = options?.reevaluate === true
        const response = await updateNodeContent(node.id, content, reevaluate)
        showToast(editResultToast(response.node, reevaluate))
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not update the node.')
        return false
      }
    },
    [showToast, updateNodeContent],
  )

  const handleArchiveSession = useCallback(
    async (session: SessionRecord) => {
      try {
        const response = await archiveSession(session.id)
        if (selectedSessionId === session.id) {
          const next = response.state.sessions.find((item) => !item.archivedAt)?.id ?? null
          setSelectedSessionId(next)
          try {
            window.localStorage.setItem('magichand:view', next ?? 'root')
          } catch {
            // Persistence is optional.
          }
        }
        showToast(`Archived "${session.title}". Restore it from Archived trees.`)
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not archive this tree.')
        return false
      }
    },
    [archiveSession, selectedSessionId, showToast],
  )

  const handleRestoreSession = useCallback(
    async (session: SessionRecord) => {
      try {
        await restoreSession(session.id)
        showToast(`Restored "${session.title}" to the active forest.`)
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not restore this tree.')
        return false
      }
    },
    [restoreSession, showToast],
  )

  const handleRenameSession = useCallback(
    async (session: SessionRecord, title: string) => {
      try {
        const response = await renameSession(session.id, title)
        showToast(`Renamed tree to "${response.session.title}".`)
        return true
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not rename this tree.')
        return false
      }
    },
    [renameSession, showToast],
  )

  const handleDecide = useCallback(
    async (id: string, decision: 'allowed-once' | 'always' | 'rejected' | 'cancelled') => {
      try {
        await decideApproval(id, decision)
      } catch (error) {
        showToast(error instanceof Error ? error.message : 'Could not answer the approval request.')
      }
    },
    [decideApproval, showToast],
  )

  // Cmd/Ctrl + ArrowUp/ArrowDown switches between active trees without
  // stealing the shortcut from text fields or open dialogs.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.shiftKey) return
      if (!(event.metaKey || event.ctrlKey)) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      const target = event.target
      if (target instanceof HTMLElement) {
        if (
          target.isContentEditable ||
          target.closest(
            'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]',
          )
        ) {
          return
        }
      }
      if (
        focus !== null ||
        ganttOpen ||
        completionsOpen ||
        mindmapOpen ||
        archivedOpen ||
        analyticsOpen ||
        importSeed !== null ||
        renamingSessionId !== null ||
        filePreviewPath !== null
      ) {
        return
      }
      if (!visibleState) return
      const direction = event.key === 'ArrowDown' ? 'down' : 'up'
      const nextId = nextTreeId(visibleState.sessions, selectedSessionId ?? null, direction)
      if (!nextId || nextId === selectedSessionId) return
      event.preventDefault()
      selectSession(nextId)
      setTreeSwitch((previous) => ({ token: (previous?.token ?? 0) + 1, direction }))
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    visibleState,
    selectedSessionId,
    focus,
    ganttOpen,
    completionsOpen,
    mindmapOpen,
    archivedOpen,
    analyticsOpen,
    importSeed,
    renamingSessionId,
    filePreviewPath,
    selectSession,
  ])

  if (!state || !visibleState || !partition || selectedSessionId === undefined) {
    return <LoadingScreen error={connection === 'reconnecting' ? 'Reconnecting to the local API…' : loadError} />
  }

  const focusOpen = focus !== null && focusNode !== undefined
  // Runtime and Activity are lightweight popovers, not modal sheets. Keep the
  // top bar visible so its controls stay reachable while either is open.
  const modalOpen =
    focusOpen ||
    ganttOpen ||
    completionsOpen ||
    mindmapOpen ||
    archivedOpen ||
    analyticsOpen ||
    importSeed !== null ||
    Boolean(renamingSession) ||
    Boolean(filePreviewPath)
  const { latest, previous } = nodeHistory(selectedSessionId ? matchingNodes : [], historyCursor)
  const readableState: ForestState = visibleState
  const activeCount = taskCounts.running + taskCounts.queued
  const metaParts = [
    `${readableState.sessions.length} ${readableState.sessions.length === 1 ? 'tree' : 'trees'}`,
    `${readableState.nodes.length} ${readableState.nodes.length === 1 ? 'node' : 'nodes'}`,
    ...(taskCounts.running ? [`${taskCounts.running} working`] : []),
    ...(taskCounts.queued ? [`${taskCounts.queued} queued`] : []),
    ...(taskCounts.done ? [`${taskCounts.done} done`] : []),
    ...(taskCounts.error ? [`${taskCounts.error} failed`] : []),
    ...(taskCounts.cancelled ? [`${taskCounts.cancelled} stopped`] : []),
  ]

  return (
    <div
      className={`app-shell ${focusOpen ? 'is-focus-open' : ''} ${
        focusClosing ? 'is-focus-closing' : ''
      } ${textScale >= 1.35 ? 'is-text-large' : ''} ${runtimeOpen ? 'is-runtime-open' : ''} ${
        activityOpen ? 'is-activity-open' : ''
      } ${modalOpen ? 'is-modal-open' : ''}`}
    >
      <TopBar
        runtime={readableState.runtime}
        connection={connection}
        sessions={readableState.sessions}
        nodes={readableState.nodes}
        selectedSessionId={selectedSessionId}
        activeCount={activeCount}
        archivedCount={partition.archivedSessions.length}
        onRuntime={toggleRuntime}
        onActivity={toggleActivity}
        onSelectSession={selectSession}
        onRenameSession={openRenameSession}
        onArchiveSession={handleArchiveSession}
        onShowArchived={toggleArchived}
        showFilter={!mobile && readableState.nodes.length > 0}
        filter={nodeFilter}
        filterCounts={filterCounts}
        filterVisibleCount={filterVisibleCount}
        filterTotalCount={filterScopeNodes.length}
        onFilterChange={setNodeFilter}
        onClearFilter={clearNodeFilter}
        showTreeSwitcher={!mobile}
        treeSwitch={treeSwitch}
      />

      {mobile ? (
        <MobileForest
          state={readableState}
          selectedSessionId={selectedSessionId}
          onSelectSession={selectSession}
          onOpenTask={openTask}
          onInspectTask={openTaskDetails}
          onFocusSubtree={handleFocusSubtree}
          onActivity={toggleActivity}
          onMindmap={toggleMindmap}
          onCreateChild={handleCreateChild}
          scale={textScale}
          blurred={focusOpen}
          perspective={perspective}
          onPerspectiveChange={setPerspective}
          filter={nodeFilter}
          filterTimeZone={filterTimeZone}
          filterNow={filterNow}
          onFilterChange={setNodeFilter}
          onClearFilter={clearNodeFilter}
          archivedCount={partition.archivedSessions.length}
          onArchiveSession={handleArchiveSession}
          onRenameSession={openRenameSession}
          onShowArchived={toggleArchived}
          foldedIds={activeFoldedIds}
          onToggleFold={handleToggleActiveFold}
        />
      ) : (
        <ForestCanvas
          state={readableState}
          selectedSessionId={selectedSessionId}
          onSelectSession={selectSession}
          onOpenTask={openTask}
          onInspectTask={openTaskDetails}
          onFocusSubtree={handleFocusSubtree}
          onCreateChild={handleCreateChild}
          foldedIds={activeFoldedIds}
          onToggleFold={handleToggleActiveFold}
          scale={textScale}
          density={bloomDensity}
          cardSize={cardSizeRange}
          perspective={perspective}
          filter={nodeFilter}
          filterTimeZone={filterTimeZone}
          filterNow={filterNow}
          onClearFilter={clearNodeFilter}
          archivedCount={partition.archivedSessions.length}
          onArchiveSession={handleArchiveSession}
          onRenameSession={openRenameSession}
          onShowArchived={toggleArchived}
          locateRequest={locateRequest}
        />
      )}

      {latest && !modalOpen && !runtimeOpen && !activityOpen && (
        <NodeHistoryToolbar>
          <button type="button" aria-label="Locate latest node" title={`Latest: ${latest.title}`}
            onClick={() => locateNode(latest, { force: true })}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5l6 5 6-5M4 10l6 5 6-5" /></svg>
            <span>Latest</span>
          </button>
          <button type="button" aria-label="Locate previous node" disabled={!previous}
            title={previous ? `Previous: ${previous.title}` : 'Oldest node reached'}
            onClick={() => previous && locateNode(previous, { force: true })}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 13l6-6 6 6" /></svg>
            <span>Previous</span>
          </button>
        </NodeHistoryToolbar>
      )}

      <div className="page-meta" aria-hidden="true">
        <span
          key={`title:${selectedSessionId ?? 'root'}:${
            selectedSessionId ? activeSession?.title ?? '' : ''
          }`}
          className="page-meta__item"
        >
          {selectedSessionId ? activeSession?.title ?? 'Session' : 'Forest index'}
        </span>
        <span key={`meta:${metaParts.join(' · ')}`} className="page-meta__item">
          {metaParts.join(' · ')}
        </span>
      </div>

      <Composer
        activeSession={activeSession}
        activeNodes={activeNodes}
        onCreate={handleCreate}
        onCreateNote={handleCreateNote}
        onCreateEmptyTree={handleCreateEmptyTree}
        onImportChat={setImportSeed}
        onUploadReference={handleUploadReference}
        onOpenReference={(reference) => setFilePreviewPath(reference.path)}
      />

      <NoticeStack
        runtime={readableState.runtime}
        sessions={state.sessions}
        toast={toast}
        onDismissToast={() => setToast(null)}
        onDecide={handleDecide}
      >
        <CompletionToasts
          alerts={completionAlerts}
          onDismiss={dismissCompletionAlert}
          onOpen={handleOpenCompletionAlert}
          onFocus={handleFocusCompletionAlert}
        />
      </NoticeStack>

      {runtimeOpen && (
        <RuntimePopover
          state={readableState}
          connection={connection}
          selectedSessionId={selectedSessionId}
          onClose={() => setRuntimeOpen(false)}
          onOpenAnalytics={() => {
            setRuntimeOpen(false)
            setAnalyticsOpen(true)
          }}
          textScale={textScale}
          canDecreaseTextSize={canDecreaseTextSize}
          canIncreaseTextSize={canIncreaseTextSize}
          onTextScaleStep={handleTextScaleStep}
          onTextScaleChange={setTextScale}
          bloomDensity={bloomDensity}
          canDecreaseBloomDensity={canDecreaseBloomDensity}
          canIncreaseBloomDensity={canIncreaseBloomDensity}
          onBloomDensityStep={stepBloomDensity}
          onBloomDensityChange={setBloomDensity}
          cardSizeRange={cardSizeRange}
          onCardMinWidthChange={setCardMinWidth}
          onCardMaxWidthChange={setCardMaxWidth}
          onCardMinHeightChange={setCardMinHeight}
          onCardMaxHeightChange={setCardMaxHeight}
          theme={theme}
          themePreference={themePreference}
          onThemePreferenceChange={setThemePreference}
          timeZone={filterTimeZone}
          timeZonePreference={filterTimeZonePreference}
          onTimeZoneChange={updateFilterTimeZone}
        />
      )}

      {analyticsOpen && (
        <AnalyticsPanel
          state={state}
          timeZone={filterTimeZone}
          onClose={() => setAnalyticsOpen(false)}
          onOpenNode={(nodeId) => {
            const node = state?.nodes.find((item) => item.id === nodeId)
            if (!node) return
            setAnalyticsOpen(false)
            locateNode(node)
          }}
        />
      )}

      {activityOpen && (
        <ActivityPanel
          state={readableState}
          selectedSessionId={selectedSessionId}
          onClose={() => setActivityOpen(false)}
          onOpenGantt={openGanttFromActivity}
          onFocusNode={locateNode}
          onMarkRead={markNodeAsRead}
        />
      )}

      {ganttOpen && (
        <GanttPanel
          state={readableState}
          selectedSessionId={selectedSessionId}
          filter={nodeFilter}
          filterTimeZone={filterTimeZone}
          onClose={() => setGanttOpen(false)}
          onFocusNode={locateNode}
        />
      )}

      {completionsOpen && (
        <CompletionCenter
          items={completionItems}
          unseenKeys={unseenCompletionKeys}
          selectedSessionId={selectedSessionId}
          onClose={closeCompletions}
          onOpenNode={handleOpenCompletion}
          onFocusNode={handleFocusCompletion}
        />
      )}

      {mindmapOpen && (
        <MindmapPanel
          state={readableState}
          selectedSessionId={selectedSessionId}
          foldedBySession={foldedBySession}
          onToggleFold={handleToggleFold}
          onSetFolded={handleSetFolded}
          onClose={() => setMindmapOpen(false)}
          onOpenTask={openTask}
          onCreateChild={handleCreateChild}
          onEditNode={handleEditNode}
          perspective={perspective}
          onPerspectiveChange={setPerspective}
        />
      )}

      {archivedOpen && (
        <ArchivePanel
          state={state}
          onClose={() => setArchivedOpen(false)}
          onRestore={handleRestoreSession}
          onRename={openRenameSession}
        />
      )}

      {importSeed !== null && (
        <ImportChatDialog
          key={importSeed}
          initialQuery={importSeed}
          onImport={(chat) => importSession({ chat })}
          onClose={() => setImportSeed(null)}
          onImported={handleImportedSession}
        />
      )}

      {renamingSession && (
        <RenameDialog
          session={renamingSession}
          onClose={() => setRenamingSessionId(null)}
          onRename={(title) => handleRenameSession(renamingSession, title)}
        />
      )}

      {focusOpen && focus && focusNode && (
        <FocusOverlay
          node={focusNode}
          sessionNodes={focusNodes}
          resultArtifacts={focusNodes.flatMap(item =>
            item.parentId === focusNode.id && item.kind === 'artifact' && item.artifact ? [item.artifact] : [],
          )}
          session={focusSession}
          index={focusIndex}
          originRect={focus.origin}
          onClosingStart={() => setFocusClosing(true)}
          onClosed={() => {
            pendingFocusRestoreRef.current = focus.restoreFocus ? focus.nodeId : null
            setFocus(null)
            setFocusClosing(false)
          }}
          onCreateChild={handleCreateChild}
          onAskNode={handleAskNode}
          onEditNode={handleEditNode}
          onDeleteNode={handleDeleteNode}
          deleteChildCount={focusChildCount}
          onRetryNode={handleRetryNode}
          onStopNode={handleStopNode}
          onResumeNode={handleResumeNode}
          onOpenFile={setFilePreviewPath}
          onOpenLink={openLinkArtifact}
          onFocusSubtree={handleFocusSubtree}
          subtreeFocused={Boolean(nodeFilter.focusRootId) && focus.nodeId === nodeFilter.focusRootId}
          scale={textScale}
        />
      )}

      {filePreviewPath && (
        <FilePreviewDialog
          path={filePreviewPath}
          onClose={() => setFilePreviewPath(null)}
        />
      )}
    </div>
  )
}
