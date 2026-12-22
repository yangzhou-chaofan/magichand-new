import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import type { ForestState, NodeCreateMode, SessionRecord, TaskNode } from '../../shared/types'
import { stripMarkdown } from '../../shared/title'
import type { CardSizeRange } from '../lib/card-size'
import { useCardKeyboardNavigation } from '../hooks/useCardKeyboardNavigation'
import { useElementSize } from '../hooks/useElementSize'
import { useLiveClock } from '../hooks/useLiveClock'
import { useViewportSize } from '../hooks/useViewportSize'
import {
  latestTask,
  statusDotClass,
  statusLabel,
  taskPreview,
  todoSummary,
} from '../lib/format'
import {
  SESSION_X_GAP,
  TREE_TOP_MARGIN,
  layoutBloomNodes,
  sessionPillY,
  treeCameraY,
  worldSizeForBounds,
} from '../lib/layout'
import {
  filterNodes,
  isNodeFilterActive,
  isNodeTimeFilterActive,
  serializeNodeFilter,
  type NodeFilterState,
} from '../lib/node-filter'
import { clamp, prefersReducedMotion, rootLinkPath } from '../lib/motion'
import {
  panBoundsToCenterTargets,
  panToFilteredContent,
  panToLocateTarget,
  type LocateRequest,
} from '../lib/locate'
import {
  PAN_MAX_POSITIVE,
  PAN_SAMPLE_RETENTION_MS,
  advancePanAxis,
  bandDerivative,
  bandPanAxis,
  panSlop,
  panVelocity,
  releasePanAxis,
  topRevealPanLimit,
  type PanAxisMotion,
  type PointerSample,
} from '../lib/pan'
import { buildPerspective, type PerspectiveId } from '../lib/perspective'
import { layoutPerspective } from '../lib/perspective-layout'
import { hasTextSelection } from '../lib/selection'
import {
  formatResponseAge,
  formatWorkingTime,
  latestResponseAgeMs,
  timingTitle,
  workingElapsedMs,
} from '../lib/timing'
import { ArchiveIcon, EditIcon } from './Icons'
import { BloomLayer } from './BloomLayer'
import { PerspectiveLayer } from './PerspectiveLayer'

interface Layer {
  key: number
  sessionId: string
  exiting: boolean
  exitAt: number
  /** Direct focus navigation opens this layer already settled instead of blooming from blank. */
  skipEntrance: boolean
}

interface PanMotion {
  x: PanAxisMotion
  y: PanAxisMotion
  last: number
}

interface DragState {
  pointerId: number
  pointerType: string
  slop: number
  startX: number
  startY: number
  anchorX: number
  anchorY: number
  panX: number
  panY: number
  active: boolean
  samples: PointerSample[]
}

/** Sample timestamps stay monotonic and bounded so velocity never spikes. */
function pushSample(state: DragState, x: number, y: number, t: number): void {
  const previous = state.samples[state.samples.length - 1]
  const time = previous ? Math.max(previous.t, t) : t
  state.samples.push({ x, y, t: time })
  const cutoff = time - PAN_SAMPLE_RETENTION_MS
  while (state.samples.length > 2 && state.samples[1].t < cutoff) {
    state.samples.shift()
  }
}

/**
 * Regroup nodes by tree while reusing the previous arrays whenever a tree's
 * node objects and order are unchanged. A change in one tree then leaves the
 * selected tree's array identical, letting memoized BloomLayer skip it.
 */
function groupNodesBySession(
  nodes: readonly TaskNode[],
  previous: Map<string, TaskNode[]> | null,
): Map<string, TaskNode[]> {
  const groups = new Map<string, TaskNode[]>()
  for (const node of nodes) {
    const list = groups.get(node.sessionId)
    if (list) list.push(node)
    else groups.set(node.sessionId, [node])
  }
  if (!previous || previous.size !== groups.size) return groups
  for (const [sessionId, list] of groups) {
    const old = previous.get(sessionId)
    if (!old || old.length !== list.length) return groups
    for (let index = 0; index < list.length; index += 1) {
      if (old[index] !== list[index]) return groups
    }
    groups.set(sessionId, old)
  }
  return previous
}

interface ForestCanvasProps {
  state: ForestState
  selectedSessionId: string | null
  onSelectSession: (sessionId: string | null) => void
  onOpenTask: (node: TaskNode, rect: DOMRect) => void
  onInspectTask?: (node: TaskNode, rect: DOMRect) => void
  onFocusSubtree: (node: TaskNode) => void
  onCreateChild: (parent: TaskNode, content: string, mode: NodeCreateMode) => Promise<boolean>
  foldedIds: Set<string>
  onToggleFold: (nodeId: string) => void
  scale: number
  density: number
  cardSize: CardSizeRange
  perspective: PerspectiveId
  filter: NodeFilterState
  filterTimeZone: string
  filterNow: number
  onClearFilter: () => void
  archivedCount: number
  onArchiveSession: (session: SessionRecord) => void
  onRenameSession: (session: SessionRecord) => void
  onShowArchived: () => void
  locateRequest?: LocateRequest | null
}

const TREE_VIEW_LEFT_SHIFT = 360
const TREE_VIEW_CAMERA_X = 56 - TREE_VIEW_LEFT_SHIFT
const EMPTY_FOLDED_IDS = new Set<string>()

function readTopInset(): number {
  if (typeof document === 'undefined') return 0
  const topbar = document.querySelector<HTMLElement>('.topbar')
  return topbar ? Math.ceil(topbar.offsetHeight) : 0
}

function estimateSessionPillWidth(title: string, count: number, scale = 1): number {
  let text = 0
  for (const character of title) {
    text += /[\u3400-\u9fff]/.test(character) ? 13.5 : 7
  }
  const s = Math.min(scale, 1.5)
  return clamp((30 + text + 8 + String(count).length * 5.7) * s, 210 * s, 300 * s)
}

interface SessionPillProps {
  session: SessionRecord
  count: number
  latest: TaskNode | undefined
  index: number
  x: number
  y: number
  current: boolean
  onSelect: (id: string) => void
  onMeasure: (id: string, width: number) => void
  onArchive: (session: SessionRecord) => void
  onRename: (session: SessionRecord) => void
}

function SessionPill({
  session,
  count,
  latest,
  index,
  x,
  y,
  current,
  onSelect,
  onMeasure,
  onArchive,
  onRename,
}: SessionPillProps) {
  const [ref, size] = useElementSize<HTMLButtonElement>()
  useEffect(() => {
    if (size.width > 0) onMeasure(session.id, size.width)
  }, [onMeasure, session.id, size.width])

  const style = {
    left: x,
    top: y,
    '--pill-order': index + 1,
  } as CSSProperties
  const preview = latest ? taskPreview(latest) : null
  const active = latest?.status === 'running' || latest?.status === 'queued'
  const snippet = latest
    ? active || latest.kind === 'thought'
      ? stripMarkdown(latest.prompt)
      : preview?.text ?? ''
    : 'No nodes yet'
  const progress = latest?.status === 'running' ? todoSummary(latest) : ''
  const runningLatest = latest?.status === 'running'
  const liveNow = useLiveClock(Boolean(runningLatest))
  const liveWorkingMs = runningLatest && latest ? workingElapsedMs(latest, liveNow) : null
  const liveResponseAge =
    runningLatest && latest ? latestResponseAgeMs(latest, liveNow) : null
  const liveTimingTitle = runningLatest && latest ? timingTitle(latest, liveNow) : undefined
  const liveTimingLabel = runningLatest
    ? `, working ${formatWorkingTime(liveWorkingMs)}, last response ${formatResponseAge(liveResponseAge)}`
    : ''

  return (
    <div className="session-pill-wrap" style={style}>
      <button
        ref={ref}
        type="button"
        className={`node-pill session-pill ${current ? 'node-pill--current' : 'node-pill--dim'}`}
        data-session-id={session.id}
        onClick={() => onSelect(session.id)}
        aria-current={current ? 'true' : undefined}
        aria-label={`${session.title}, ${count} ${count === 1 ? 'node' : 'nodes'}, ${
          latest ? statusLabel(latest.status) : 'no nodes'
        }${liveTimingLabel}`}
        title={session.title}
      >
        <span className="session-pill__top">
          <span className="node-pill__label">{session.title}</span>
          <span className="node-pill__count">{count}</span>
        </span>
        <span className="session-pill__meta">
          {latest ? (
            <>
              <span className={`status-dot ${statusDotClass(latest.status)}`} aria-hidden="true" />
              <span className={`session-pill__status-label session-pill__status-label--${latest.status}`}>
                {statusLabel(latest.status)}
              </span>
              {progress && <span className="session-pill__progress">{progress}</span>}
              {runningLatest && (
                <>
                  <span className="session-pill__progress" title={liveTimingTitle}>
                    {formatWorkingTime(liveWorkingMs)}
                  </span>
                  <span
                    className="session-pill__progress session-pill__progress--response"
                    title={liveTimingTitle}
                  >
                    last {formatResponseAge(liveResponseAge)}
                  </span>
                </>
              )}
              <span className="session-pill__snippet">{snippet}</span>
            </>
          ) : (
            <span className="session-pill__snippet">No nodes yet</span>
          )}
        </span>
      </button>
      <button
        type="button"
        className="session-pill__rename"
        onClick={(event) => {
          event.stopPropagation()
          onRename(session)
        }}
        aria-label={`Rename tree ${session.title}`}
        title="Rename tree"
      >
        <EditIcon size={12} />
      </button>
      <button
        type="button"
        className="session-pill__archive"
        onClick={(event) => {
          event.stopPropagation()
          onArchive(session)
        }}
        aria-label={`Archive tree ${session.title}`}
        title="Archive tree"
      >
        <ArchiveIcon size={12} />
      </button>
    </div>
  )
}

export function ForestCanvas({
  state,
  selectedSessionId,
  onSelectSession,
  onOpenTask,
  onInspectTask,
  onFocusSubtree,
  onCreateChild,
  foldedIds,
  onToggleFold,
  scale,
  density,
  cardSize,
  perspective,
  filter,
  filterTimeZone,
  filterNow,
  onClearFilter,
  archivedCount,
  onArchiveSession,
  onRenameSession,
  onShowArchived,
  locateRequest = null,
}: ForestCanvasProps) {
  const viewport = useViewportSize()
  const [rootRef, rootSize] = useElementSize<HTMLButtonElement>()
  const [pillWidths, setPillWidths] = useState<Record<string, number>>({})
  const canvasRef = useRef<HTMLDivElement>(null)
  const worldPanRef = useRef<HTMLDivElement>(null)
  // The camera lives in a ref and is written straight to the DOM every frame;
  // React state is only bumped when a gesture settles so dragging never
  // re-renders the whole card tree on an iPad.
  const panRef = useRef({ x: 0, y: 0 })
  const [, setPanFrame] = useState({ x: 0, y: 0 })
  const [cameraAnimating, setCameraAnimating] = useState(false)
  const [topInset, setTopInset] = useState(readTopInset)
  const locateTimerRef = useRef<number | null>(null)
  const highlightCleanupRef = useRef<(() => void) | null>(null)
  const handledLocateRef = useRef<number | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const panMotionRef = useRef<PanMotion | null>(null)
  const panRafRef = useRef<number | null>(null)
  const limitsRef = useRef({
    panLimitX: 0,
    panLimitY: 0,
    panMaxX: PAN_MAX_POSITIVE,
    panMaxY: PAN_MAX_POSITIVE,
  })
  const suppressClickRef = useRef(false)
  const clickResetTimerRef = useRef<number | null>(null)

  const rootWidth = rootSize.width || 92
  const sessionX = rootWidth + SESSION_X_GAP * Math.min(scale, 1.6)
  const previousGroupsRef = useRef<Map<string, TaskNode[]> | null>(null)
  const nodesBySession = useMemo(() => {
    const groups = groupNodesBySession(state.nodes, previousGroupsRef.current)
    previousGroupsRef.current = groups
    return groups
  }, [state.nodes])
  const countBySession = useMemo(() => {
    const counts = new Map<string, number>()
    for (const [sessionId, nodes] of nodesBySession) counts.set(sessionId, nodes.length)
    return counts
  }, [nodesBySession])
  const latestBySession = useMemo(() => {
    const latest = new Map<string, TaskNode>()
    for (const [sessionId, nodes] of nodesBySession) {
      const node = latestTask(nodes)
      if (node) latest.set(sessionId, node)
    }
    return latest
  }, [nodesBySession])

  const selectedNodes = useMemo(
    () => (selectedSessionId ? nodesBySession.get(selectedSessionId) ?? [] : []),
    [nodesBySession, selectedSessionId],
  )
  const filterActive = isNodeFilterActive(filter)
  const filterTimeActive = isNodeTimeFilterActive(filter)
  // When no time rule is active the clock/time zone are irrelevant to matching.
  // Passing a fresh Date.now() into the memo used to rebuild Flow on every App
  // render (modal open, theme toggle, unrelated SSE update) for big trees.
  const effectiveFilterNow = filterTimeActive ? filterNow : 0
  const effectiveFilterTimeZone = filterTimeActive ? filterTimeZone : ''
  const flowNodes = useMemo(
    () =>
      filterActive
        ? filterNodes(selectedNodes, filter, {
            now: effectiveFilterNow,
            timeZone: effectiveFilterTimeZone,
          })
        : selectedNodes,
    [
      effectiveFilterNow,
      effectiveFilterTimeZone,
      filter,
      filterActive,
      selectedNodes,
    ],
  )
  const selectedSession = useMemo(
    () => (selectedSessionId ? state.sessions.find((session) => session.id === selectedSessionId) : undefined),
    [selectedSessionId, state.sessions],
  )
  const usingBoard = perspective !== 'flow' && selectedSessionId !== null
  const inTree = selectedSessionId !== null
  const selectedSessionIndex = selectedSessionId
    ? state.sessions.findIndex((session) => session.id === selectedSessionId)
    : -1
  const selectedSessionY =
    selectedSessionIndex >= 0 ? sessionPillY(selectedSessionIndex, scale) : 0

  // The top bar floats over the canvas. Re-measure it when the text scale or
  // viewport changes so the camera and pan bounds always keep cards clear of it.
  useLayoutEffect(() => {
    const topbar = document.querySelector<HTMLElement>('.topbar')
    if (!topbar) return
    const update = () => setTopInset(Math.ceil(topbar.offsetHeight))
    update()
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    observer?.observe(topbar)
    window.addEventListener('resize', update)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [scale])
  const activePerspective = useMemo(
    () => buildPerspective(perspective, flowNodes),
    [flowNodes, perspective],
  )
  const perspectiveLayout = useMemo(
    () =>
      usingBoard
        ? layoutPerspective(activePerspective.groups, {
            viewportWidth: viewport.width,
            scale,
          })
        : null,
    [activePerspective.groups, scale, usingBoard, viewport.width],
  )
  const flowLayout = useMemo(
    () => layoutBloomNodes(flowNodes, density, cardSize),
    [flowNodes, density, cardSize],
  )
  // Parent-first placement can open additional rows as a tree grows, so the
  // camera pan range follows the actual flow layout instead of a fixed box.
  const bloomBounds = useMemo(() => {
    if (!selectedSessionId || flowNodes.length === 0) return null
    const { bounds } = flowLayout
    return {
      minX: bounds.minX * scale,
      maxX: bounds.maxX * scale,
      minY: bounds.minY * scale,
      maxY: bounds.maxY * scale,
    }
  }, [flowLayout, flowNodes.length, scale, selectedSessionId])
  // Grow the world box with the bloom cloud (and the board layout) instead of
  // keeping a fixed canvas that made large trees look crowded.
  const worldSize = useMemo(() => {
    const base = worldSizeForBounds(
      selectedSessionId && flowNodes.length > 0 ? flowLayout.bounds : null,
      scale,
      selectedSessionId ? selectedSessionY : 0,
    )
    if (!usingBoard || !perspectiveLayout) return base
    return {
      width: Math.max(base.width, Math.ceil(perspectiveLayout.width + 480)),
      height: Math.max(base.height, Math.ceil(perspectiveLayout.height + 480)),
    }
  }, [
    flowLayout.bounds,
    flowNodes.length,
    perspectiveLayout,
    scale,
    selectedSessionId,
    selectedSessionY,
    usingBoard,
  ])
  const worldWidth = worldSize.width
  const worldHeight = worldSize.height
  // Inside a single tree the forest root and the tree list are hidden so they
  // can never sit on top of the bloom. The bloom shifts left to use that space,
  // and TreeSwitcher takes over tree navigation.
  const cameraX = usingBoard
    ? 0
    : inTree
      ? TREE_VIEW_CAMERA_X
      : Math.max(56, viewport.width * 0.41)
  const cameraY = usingBoard
    ? 0
    : treeCameraY(viewport.height, topInset, inTree ? selectedSessionY : 0)
  const basePanLimitX =
    usingBoard && perspectiveLayout
      ? Math.max(300, perspectiveLayout.width - viewport.width + 200)
      : Math.max(
          1500 * Math.max(1, scale),
          (bloomBounds?.maxX ?? 0) + TREE_VIEW_CAMERA_X - viewport.width * 0.5,
        )
  const basePanLimitY =
    usingBoard && perspectiveLayout
      ? Math.max(300, perspectiveLayout.height - viewport.height + 160)
      : Math.max(
          950 * Math.max(1, scale),
          // Leave enough headroom to bring the deepest card to the viewport
          // center when focusing a node from Activity.
          (bloomBounds?.maxY ?? 0) - viewport.height * 0.05,
        )
  // Positive Y pan (dragging content down) must be able to reveal the topmost
  // card below the fixed top bar, even when a tree is scaled up.
  const basePanMaxY =
    usingBoard || !inTree
      ? PAN_MAX_POSITIVE
      : topRevealPanLimit({
          cameraY,
          // Bloom slots are stored relative to the tree's origin pill, which
          // sits at selectedSessionY in world-pan coordinates.
          minY: selectedSessionY + (bloomBounds?.minY ?? 0),
          topInset,
          margin: TREE_TOP_MARGIN,
        })
  // Every card can be focused (Activity, new node, keyboard navigation). Make
  // sure the pan bounds allow the camera to put that card at the exact center
  // of the viewport instead of stopping at an edge or reveal-only bound.
  const focusTargets = useMemo(() => {
    if (usingBoard) {
      return perspectiveLayout
        ? perspectiveLayout.cards.map((card) => ({ x: card.x, y: card.y }))
        : []
    }
    if (!inTree) return []
    return flowLayout.placements.map((placement) => ({
      x: placement.x * scale,
      y: selectedSessionY + placement.y * scale,
    }))
  }, [flowLayout, inTree, perspectiveLayout, scale, selectedSessionY, usingBoard])
  const {
    panLimitX,
    panLimitY,
    maxPositivePanX: panMaxX,
    maxPositivePanY: panMaxY,
  } = useMemo(
    () =>
      panBoundsToCenterTargets({
        targets: focusTargets,
        cameraX,
        cameraY,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        panLimitX: basePanLimitX,
        panLimitY: basePanLimitY,
        maxPositivePanX: PAN_MAX_POSITIVE,
        maxPositivePanY: basePanMaxY,
      }),
    [
      basePanLimitX,
      basePanLimitY,
      basePanMaxY,
      cameraX,
      cameraY,
      focusTargets,
      viewport.height,
      viewport.width,
    ],
  )
  limitsRef.current = { panLimitX, panLimitY, panMaxX, panMaxY }

  const applyPan = useCallback((next: { x: number; y: number }) => {
    panRef.current = next
    const node = worldPanRef.current
    if (node) {
      node.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`
    }
  }, [])

  const setGrabbing = useCallback((active: boolean) => {
    canvasRef.current?.classList.toggle('is-panning', active)
  }, [])

  const cancelPanMotion = useCallback(() => {
    if (panRafRef.current !== null) {
      cancelAnimationFrame(panRafRef.current)
      panRafRef.current = null
    }
    panMotionRef.current = null
    setGrabbing(false)
  }, [setGrabbing])

  const finishPanMotion = useCallback(() => {
    cancelPanMotion()
    setPanFrame({ x: panRef.current.x, y: panRef.current.y })
  }, [cancelPanMotion])

  const stepPanMotion = useCallback(
    (now: number) => {
      panRafRef.current = null
      const motion = panMotionRef.current
      if (!motion) return
      const dt = clamp((now - motion.last) / 1000, 0.001, 0.032)
      motion.last = now
      const limits = limitsRef.current
      const x = advancePanAxis(motion.x, -limits.panLimitX, limits.panMaxX, dt, now)
      const y = advancePanAxis(motion.y, -limits.panLimitY, limits.panMaxY, dt, now)
      motion.x = x
      motion.y = y
      applyPan({ x: x.position, y: y.position })
      if (x.mode === 'idle' && y.mode === 'idle') {
        panMotionRef.current = null
        finishPanMotion()
        return
      }
      panRafRef.current = requestAnimationFrame(stepPanMotion)
    },
    [applyPan, finishPanMotion],
  )

  // Keyboard card focus: bring the focused card as close to the center of the
  // view as the layout and pan bounds allow, matching Activity focus.
  const revealCardInView = useCallback(
    (nodeId: string) => {
      if (usingBoard) return
      const placement = flowLayout.byId.get(nodeId)
      if (!placement) return
      const nextPan = panToLocateTarget({
        targetX: placement.x * scale,
        targetY: selectedSessionY + placement.y * scale,
        cameraX: TREE_VIEW_CAMERA_X,
        cameraY: treeCameraY(viewport.height, topInset, selectedSessionY),
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        panLimitX,
        panLimitY,
        maxPositivePan: panMaxX,
        maxPositivePanY: panMaxY,
      })
      if (
        Math.abs(nextPan.x - panRef.current.x) < 0.5 &&
        Math.abs(nextPan.y - panRef.current.y) < 0.5
      ) {
        return
      }
      if (locateTimerRef.current) {
        window.clearTimeout(locateTimerRef.current)
        locateTimerRef.current = null
      }
      dragRef.current = null
      cancelPanMotion()
      setCameraAnimating(true)
      applyPan(nextPan)
      locateTimerRef.current = window.setTimeout(() => {
        setCameraAnimating(false)
        locateTimerRef.current = null
      }, 650)
    },
    [
      applyPan,
      cancelPanMotion,
      flowLayout,
      panLimitX,
      panLimitY,
      panMaxX,
      panMaxY,
      scale,
      selectedSessionY,
      topInset,
      usingBoard,
      viewport.height,
      viewport.width,
    ],
  )

  const getCardNavigationPoint = useCallback(
    (id: string) => {
      const placement = flowLayout.byId.get(id)
      if (!placement) return null
      return {
        x: placement.x * scale,
        y: selectedSessionY + placement.y * scale,
      }
    },
    [flowLayout, scale, selectedSessionY],
  )
  useCardKeyboardNavigation({
    enabled: inTree && !usingBoard && flowNodes.length > 0,
    containerRef: canvasRef,
    preferredId: flowNodes.length ? latestTask(flowNodes)?.id ?? null : null,
    getPoint: getCardNavigationPoint,
    onReveal: revealCardInView,
    preventScroll: true,
  })

  // Track the selected tree even while empty. The render guard below mounts
  // BloomLayer when its first node arrives, without another tree switch.
  const [layers, setLayers] = useState<Layer[]>(() =>
    selectedSessionId !== null
      ? [
          {
            key: 0,
            sessionId: selectedSessionId,
            exiting: false,
            exitAt: 0,
            skipEntrance: false,
          },
        ]
      : [],
  )
  const activeSessionRef = useRef<string | null>(selectedSessionId)
  const nextLayerKey = useRef(1)

  useEffect(() => {
    if (selectedSessionId === activeSessionRef.current) return
    activeSessionRef.current = selectedSessionId
    dragRef.current = null
    cancelPanMotion()
    setCameraAnimating(false)
    applyPan({ x: 0, y: 0 })
    const now = Date.now()
    // Locating a card from Activity/Gantt/notifications switches straight to
    // the target card. Skip the bloom replay for that layer so the focused
    // card is visible immediately instead of flashing blank and reloading.
    const skipEntrance =
      locateRequest !== null &&
      locateRequest.sessionId === selectedSessionId &&
      handledLocateRef.current !== locateRequest.token
    setLayers((previous) => {
      // An instant locate replaces the old tree outright; letting it fade
      // behind the fully rendered target would briefly ghost both trees.
      const exited = skipEntrance
        ? []
        : previous.map((layer) =>
            layer.exiting ? layer : { ...layer, exiting: true, exitAt: now },
          )
      if (!selectedSessionId) return exited
      return [
        ...exited,
        {
          key: nextLayerKey.current++,
          sessionId: selectedSessionId,
          exiting: false,
          exitAt: 0,
          skipEntrance,
        },
      ]
    })
    // A selection change owns the camera reset; node updates are handled by the live layer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSessionId, locateRequest])

  useEffect(() => {
    dragRef.current = null
    cancelPanMotion()
    setCameraAnimating(false)
    applyPan({ x: 0, y: 0 })
  }, [applyPan, cancelPanMotion, perspective])

  // Changing filters re-packs the visible cards near the tree origin. Bring
  // the camera back to that cloud so a view parked on a distant card by an
  // earlier Activity focus never lands on empty canvas after filtering.
  const filterKey = serializeNodeFilter(filter)
  const previousFilterKeyRef = useRef(filterKey)
  useEffect(() => {
    if (previousFilterKeyRef.current === filterKey) return
    previousFilterKeyRef.current = filterKey
    // The forest index does not filter its tree list, so changing a rule while
    // it is selected must leave the forest camera exactly where it is.
    if (!inTree) return
    if (locateTimerRef.current) {
      window.clearTimeout(locateTimerRef.current)
      locateTimerRef.current = null
    }
    dragRef.current = null
    cancelPanMotion()
    const nextPan = usingBoard
      ? { x: 0, y: 0 }
      : panToFilteredContent({
          bounds: bloomBounds,
          sessionY: selectedSessionY,
          cameraX: TREE_VIEW_CAMERA_X,
          cameraY: treeCameraY(viewport.height, topInset, selectedSessionY),
          viewportWidth: viewport.width,
          viewportHeight: viewport.height,
          panLimitX,
          panLimitY,
          maxPositivePanX: panMaxX,
          maxPositivePanY: panMaxY,
        })
    setCameraAnimating(true)
    // applyPan writes the transform straight to the DOM; bumping pan state
    // here as well would re-render the whole forest mid-transition.
    applyPan(nextPan)
    locateTimerRef.current = window.setTimeout(() => {
      setCameraAnimating(false)
      locateTimerRef.current = null
    }, 650)
  }, [
    applyPan,
    bloomBounds,
    cancelPanMotion,
    filterKey,
    inTree,
    panLimitX,
    panLimitY,
    panMaxX,
    panMaxY,
    selectedSessionY,
    topInset,
    usingBoard,
    viewport.height,
    viewport.width,
  ])

  useEffect(() => {
    const exiting = layers.filter((layer) => layer.exiting)
    if (!exiting.length) return
    const timers = exiting.map((layer) => {
      const remaining = Math.max(0, 500 - (Date.now() - layer.exitAt))
      return window.setTimeout(() => {
        setLayers((previous) =>
          previous.filter(
            (candidate) => !candidate.exiting || Date.now() - candidate.exitAt < 500,
          ),
        )
      }, remaining)
    })
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [layers])

  const reportWidth = useCallback((id: string, width: number) => {
    setPillWidths((previous) => {
      if (previous[id] !== undefined && Math.abs(previous[id] - width) < 0.25) return previous
      return { ...previous, [id]: width }
    })
  }, [])

  useEffect(() => {
    const node = canvasRef.current
    if (!node) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      cancelPanMotion()
      setCameraAnimating(false)
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1
      const dx = (event.deltaX || 0) * factor
      const dy = (event.deltaY || 0) * factor
      const limits = limitsRef.current
      const current = panRef.current
      applyPan({
        x: clamp(current.x - dx, -limits.panLimitX, limits.panMaxX),
        y: clamp(current.y - dy, -limits.panLimitY, limits.panMaxY),
      })
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [applyPan, cancelPanMotion, viewport.height])

  // Focus-from-activity: move the camera to the node's layout position and
  // pulse a highlight on its card, without opening the detail overlay.
  useEffect(() => {
    if (!locateRequest) return
    if (handledLocateRef.current === locateRequest.token) return
    if (!selectedSessionId || selectedSessionId !== locateRequest.sessionId) return

    const sessionIndex = state.sessions.findIndex((item) => item.id === selectedSessionId)
    const targetSessionY = sessionIndex >= 0 ? sessionPillY(sessionIndex, scale) : 0
    let targetX: number
    let targetY: number
    if (usingBoard) {
      const card = perspectiveLayout?.cardById[locateRequest.nodeId]
      if (!card) return
      targetX = card.x
      targetY = card.y
    } else {
      const placement = flowLayout.byId.get(locateRequest.nodeId)
      if (!placement) return
      targetX = placement.x * scale
      targetY = targetSessionY + placement.y * scale
    }

    handledLocateRef.current = locateRequest.token
    const nextPan = panToLocateTarget({
      targetX,
      targetY,
      cameraX: usingBoard ? 0 : TREE_VIEW_CAMERA_X,
      cameraY: usingBoard ? 0 : treeCameraY(viewport.height, topInset, targetSessionY),
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      panLimitX,
      panLimitY,
      maxPositivePan: panMaxX,
      maxPositivePanY: panMaxY,
    })
    if (locateTimerRef.current) window.clearTimeout(locateTimerRef.current)
    dragRef.current = null
    cancelPanMotion()
    setCameraAnimating(true)
    panRef.current = nextPan
    setPanFrame(nextPan)
    locateTimerRef.current = window.setTimeout(() => {
      setCameraAnimating(false)
      locateTimerRef.current = null
    }, 650)

    highlightCleanupRef.current?.()
    let cancelled = false
    let frame = 0
    let removeTimer = 0
    let highlighted: HTMLElement | null = null
    const started = performance.now()
    const findAnchor = () => {
      const canvas = canvasRef.current
      if (!canvas) return null
      return (
        Array.from(canvas.querySelectorAll<HTMLElement>('[data-task-anchor]')).find(
          (element) =>
            element.dataset.taskAnchor === locateRequest.nodeId &&
            !element.closest('.bloom-layer.is-exiting'),
        ) ?? null
      )
    }
    const applyHighlight = () => {
      if (cancelled) return
      const anchor = findAnchor()
      if (!anchor) {
        if (performance.now() - started < 2500) frame = requestAnimationFrame(applyHighlight)
        return
      }
      anchor.setAttribute('data-located', 'true')
      highlighted = anchor
      removeTimer = window.setTimeout(() => {
        anchor.removeAttribute('data-located')
        if (highlighted === anchor) highlighted = null
      }, 2600)
    }
    frame = requestAnimationFrame(applyHighlight)
    highlightCleanupRef.current = () => {
      cancelled = true
      cancelAnimationFrame(frame)
      if (removeTimer) window.clearTimeout(removeTimer)
      highlighted?.removeAttribute('data-located')
      highlighted = null
    }
  }, [
    cancelPanMotion,
    flowLayout,
    locateRequest,
    panLimitX,
    panLimitY,
    panMaxX,
    panMaxY,
    perspectiveLayout,
    scale,
    selectedSessionId,
    state.sessions,
    topInset,
    usingBoard,
    viewport.height,
    viewport.width,
  ])

  useEffect(() => {
    return () => {
      if (locateTimerRef.current) window.clearTimeout(locateTimerRef.current)
      if (clickResetTimerRef.current) window.clearTimeout(clickResetTimerRef.current)
      if (panRafRef.current !== null) cancelAnimationFrame(panRafRef.current)
      panMotionRef.current = null
      dragRef.current = null
      highlightCleanupRef.current?.()
    }
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary || dragRef.current) return
    const target = event.target instanceof Element ? event.target : null
    // Never steal a gesture that begins inside a text field or popover.
    if (
      target?.closest(
        'input, textarea, select, [contenteditable="true"], .node-composer, .task-add-pop',
      )
    ) {
      return
    }
    const pointerType = event.pointerType || 'mouse'
    // Text on cards and pills is selectable: mouse drags select it instead of
    // panning, and touch/pen drags on an existing selection adjust the
    // selection first. Touch drags without a selection still pan the map.
    if (
      pointerType !== 'mouse' &&
      hasTextSelection() &&
      target?.closest(
        '.task-summary, .node-pill, .perspective-root-pill, .perspective-group-pill',
      )
    ) {
      return
    }
    // On touch and pen the whole map is draggable, including cards and pills;
    // a tap still clicks normally because capture waits for movement.
    if (
      pointerType === 'mouse' &&
      target?.closest(
        'button, a, label, .task-card, .perspective-root-pill, .perspective-group-pill, .empty-world-note',
      )
    ) {
      return
    }

    cancelPanMotion()
    setCameraAnimating(false)
    if (clickResetTimerRef.current !== null) {
      window.clearTimeout(clickResetTimerRef.current)
      clickResetTimerRef.current = null
    }
    suppressClickRef.current = false
    const now = performance.now()
    dragRef.current = {
      pointerId: event.pointerId,
      pointerType,
      slop: panSlop(pointerType),
      startX: event.clientX,
      startY: event.clientY,
      anchorX: event.clientX,
      anchorY: event.clientY,
      panX: panRef.current.x,
      panY: panRef.current.y,
      active: false,
      samples: [{ x: event.clientX, y: event.clientY, t: now }],
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    if (current.pointerType === 'mouse' && event.buttons === 0) {
      endDrag(event)
      return
    }

    const native = event.nativeEvent
    const coalesced =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : []
    const baseNow = performance.now()
    if (coalesced.length > 0) {
      const lastStamp = coalesced[coalesced.length - 1].timeStamp
      const hasStamps = Number.isFinite(lastStamp) && lastStamp > 0
      for (const item of coalesced) {
        const age =
          hasStamps && Number.isFinite(item.timeStamp)
            ? Math.max(0, Math.min(64, lastStamp - item.timeStamp))
            : 0
        pushSample(current, item.clientX, item.clientY, baseNow - age)
      }
    } else {
      pushSample(current, event.clientX, event.clientY, baseNow)
    }

    const dx = event.clientX - current.startX
    const dy = event.clientY - current.startY
    if (!current.active) {
      const distance = Math.hypot(dx, dy)
      if (distance <= current.slop) return
      current.active = true
      // Start from the point where the gesture crossed the slop, so panning
      // eases in instead of jumping by the dead zone when it engages.
      const ratio = current.slop / distance
      current.anchorX = current.startX + dx * ratio
      current.anchorY = current.startY + dy * ratio
      current.panX = panRef.current.x
      current.panY = panRef.current.y
      suppressClickRef.current = true
      setGrabbing(true)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // Older Safari builds can throw if the pointer already ended.
      }
    }

    const rawX = current.panX + (event.clientX - current.anchorX)
    const rawY = current.panY + (event.clientY - current.anchorY)
    const limits = limitsRef.current
    applyPan({
      x: bandPanAxis(rawX, -limits.panLimitX, limits.panMaxX),
      y: bandPanAxis(rawY, -limits.panLimitY, limits.panMaxY),
    })
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // The browser may already have released capture on cancel.
      }
    }
    if (!current.active) return

    setGrabbing(false)
    // Swallow the click that follows a drag, then re-enable clicks for any
    // gesture that ended without producing one.
    if (clickResetTimerRef.current !== null) {
      window.clearTimeout(clickResetTimerRef.current)
    }
    clickResetTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false
      clickResetTimerRef.current = null
    }, 0)

    const now = performance.now()
    const limits = limitsRef.current
    const minX = -limits.panLimitX
    const maxX = limits.panMaxX
    const minY = -limits.panLimitY
    const maxY = limits.panMaxY
    const rawX = current.panX + (event.clientX - current.anchorX)
    const rawY = current.panY + (event.clientY - current.anchorY)
    const velocity =
      cancelled || event.type === 'pointercancel'
        ? { x: 0, y: 0 }
        : panVelocity(current.samples, now)
    const vx = velocity.x * bandDerivative(rawX, minX, maxX)
    const vy = velocity.y * bandDerivative(rawY, minY, maxY)

    const reduced = prefersReducedMotion()
    let position = { ...panRef.current }
    if (reduced) {
      position = {
        x: clamp(position.x, minX, maxX),
        y: clamp(position.y, minY, maxY),
      }
      applyPan(position)
    }
    // Mouse dragging stays direct; touch and pen coast like a native map.
    const inertia = current.pointerType !== 'mouse' && !reduced
    const x = releasePanAxis({ position: position.x, velocity: vx, min: minX, max: maxX, now, inertia })
    const y = releasePanAxis({ position: position.y, velocity: vy, min: minY, max: maxY, now, inertia })
    if (x.mode === 'idle' && y.mode === 'idle') {
      finishPanMotion()
      return
    }
    panMotionRef.current = { x, y, last: now }
    panRafRef.current = requestAnimationFrame(stepPanMotion)
  }

  const onClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    if (clickResetTimerRef.current !== null) {
      window.clearTimeout(clickResetTimerRef.current)
      clickResetTimerRef.current = null
    }
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <>
      <div
        ref={canvasRef}
        className="node-archive"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={(event) => endDrag(event, true)}
        onClickCapture={onClickCapture}
        data-selected-session={selectedSessionId ?? 'forest'}
      >
        <div
          className="world-camera"
          style={{
            transform: `translate3d(${cameraX}px, ${cameraY}px, 0)`,
            transition: usingBoard ? 'none' : undefined,
          }}
        >
          <div
            ref={worldPanRef}
            className={`world-pan ${cameraAnimating ? 'is-locating' : ''}`}
            style={{
              width: worldWidth,
              height: worldHeight,
              transform: `translate3d(${panRef.current.x}px, ${panRef.current.y}px, 0)`,
            }}
          >
            {!inTree && (
              <svg
                className="node-links node-links--root"
                width={worldWidth}
                height={worldHeight}
                aria-hidden="true"
              >
                {state.sessions.map((session, index) => {
                  const y = sessionPillY(index, scale)
                  return (
                    <path
                      key={`root-link-${session.id}`}
                      className="node-link node-link--root node-link--dim"
                      d={rootLinkPath({ x: rootWidth, y: 0 }, { x: sessionX, y })}
                      pathLength={1}
                      vectorEffect="non-scaling-stroke"
                      style={{ '--link-order': index } as CSSProperties}
                    />
                  )
                })}
              </svg>
            )}

            {!inTree && (
              <div className="pill-layer">
                <button
                  ref={rootRef}
                  type="button"
                  className="node-pill root-pill node-pill--current"
                  onClick={() => onSelectSession(null)}
                  aria-current="true"
                  aria-label={`Forest, ${state.sessions.length} trees and ${state.nodes.length} nodes`}
                >
                  <span className="node-pill__label">Forest</span>
                  <span className="node-pill__count">{state.nodes.length}</span>
                </button>

                {state.sessions.map((session, index) => (
                  <SessionPill
                    key={session.id}
                    session={session}
                    count={countBySession.get(session.id) ?? 0}
                    latest={latestBySession.get(session.id)}
                    index={index}
                    x={sessionX}
                    y={sessionPillY(index, scale)}
                    current={false}
                    onSelect={onSelectSession}
                    onMeasure={reportWidth}
                    onArchive={onArchiveSession}
                    onRename={onRenameSession}
                  />
                ))}

                {state.sessions.length === 0 && (
                  <div className="empty-world-note" style={{ left: sessionX }}>
                    No trees yet — give Magic Hand a task below.
                  </div>
                )}
              </div>
            )}

            {usingBoard
              ? selectedSession &&
                perspectiveLayout &&
                flowNodes.length > 0 && (
                  <PerspectiveLayer
                    key={`${selectedSession.id}:${perspective}`}
                    session={selectedSession}
                    nodes={flowNodes}
                    perspective={activePerspective}
                    layout={perspectiveLayout}
                    scale={scale}
                    onOpen={onOpenTask}
                    onInspect={onInspectTask}
                    onFocusSubtree={onFocusSubtree}
                    focusRootId={filter.focusRootId ?? null}
                    onCreateChild={onCreateChild}
                  />
                )
              : layers.map((layer) => {
                  const session = state.sessions.find((item) => item.id === layer.sessionId)
                  const nodes = nodesBySession.get(layer.sessionId)
                  if (!session || !nodes?.length) return null
                  return (
                    <BloomLayer
                      key={layer.key}
                      session={session}
                      nodes={nodes}
                      sessionX={sessionX}
                      sessionY={sessionPillY(
                        state.sessions.findIndex((item) => item.id === session.id),
                        scale,
                      )}
                      sessionPillWidth={
                        pillWidths[session.id] ??
                        estimateSessionPillWidth(session.title, nodes.length, scale)
                      }
                      scale={scale}
                      density={density}
                      cardSize={cardSize}
                      exiting={layer.exiting}
                      skipEntrance={layer.skipEntrance}
                      filter={filter}
                      filterTimeZone={effectiveFilterTimeZone}
                      filterNow={effectiveFilterNow}
                      onOpen={onOpenTask}
                      onInspect={onInspectTask}
                      onFocusSubtree={onFocusSubtree}
                      onCreateChild={onCreateChild}
                      foldedIds={filterActive ? EMPTY_FOLDED_IDS : foldedIds}
                      foldsEnabled={!filterActive}
                      onToggleFold={onToggleFold}
                    />
                  )
                })}
          </div>
        </div>

        {filterActive && inTree && selectedNodes.length > 0 && flowNodes.length === 0 && (
          <div className="node-filter-empty" role="status">
            <strong>No nodes match these filters</strong>
            <span>Clear or change a filter to see more of this tree.</span>
            <button type="button" onClick={onClearFilter}>
              Clear filters
            </button>
          </div>
        )}

        <div className="veil veil--left" aria-hidden="true" />
        <div className="veil veil--right" aria-hidden="true" />
        <div className="veil veil--top" aria-hidden="true" />
        <div className="veil veil--bottom" aria-hidden="true" />
      </div>

      {!inTree && (
        <button
          type="button"
          className="forest-archived-button"
          onClick={onShowArchived}
          aria-haspopup="dialog"
          aria-label={`Archived trees, ${archivedCount} archived`}
        >
          <ArchiveIcon size={13} />
          Archived trees
          {archivedCount > 0 && <span className="forest-archived-button__count">{archivedCount}</span>}
        </button>
      )}

    </>
  )
}
