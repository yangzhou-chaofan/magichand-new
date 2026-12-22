import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import type { NodeCreateMode, SessionRecord, TaskNode } from '../../shared/types'
import {
  ancestorsOf,
  layoutBloomNodes,
  rankNodesByDistance,
  worldSizeForBounds,
  type BloomSlot,
} from '../lib/layout'
import type { CardSizeRange } from '../lib/card-size'
import { latestTask } from '../lib/format'
import { filterNodes, isNodeFilterActive, type NodeFilterState } from '../lib/node-filter'
import { descendantCounts, foldedDescendants } from '../lib/mindmap'
import { isPrintedNote } from '../../shared/node-kind'
import { growForWidth, prefersReducedMotion, type Vec2 } from '../lib/motion'
import { useNewNodeIds } from '../hooks/useNewNodeIds'
import { createBloomLayoutCache, type BloomLayoutCache } from '../lib/layout-cache'
import { BloomLink, type LinkTone } from './BloomLink'
import { NodeComposer } from './NodeComposer'
import { TaskCard, type RelaxTarget } from './TaskCard'

interface BloomLayerProps {
  session: SessionRecord
  nodes: TaskNode[]
  sessionX: number
  sessionY: number
  sessionPillWidth: number
  scale: number
  density: number
  cardSize: CardSizeRange
  exiting: boolean
  /** Direct locate navigation opens this tree already settled instead of replaying the bloom. */
  skipEntrance?: boolean
  filter: NodeFilterState
  filterTimeZone: string
  filterNow: number
  onOpen: (node: TaskNode, rect: DOMRect) => void
  onInspect?: (node: TaskNode, rect: DOMRect) => void
  onFocusSubtree?: (node: TaskNode) => void
  onCreateChild: (parent: TaskNode, content: string, mode: NodeCreateMode) => Promise<boolean>
  foldedIds: Set<string>
  foldsEnabled?: boolean
  onToggleFold: (nodeId: string) => void
}

interface ScaledSlot extends BloomSlot {
  x: number
  y: number
}

interface BloomGeometry {
  filterIds: Set<string> | null
  mountedNodes: TaskNode[]
  visibleSet: Set<string>
  visibleNodes: TaskNode[]
  nodeById: Map<string, TaskNode>
  origin: Vec2
  slots: Map<string, ScaledSlot>
  fullLayout: ReturnType<typeof layoutBloomNodes>
  ranks: Record<string, number>
  fullRanks: Record<string, number>
}

type Point = { x: number; y: number }

const EMPTY_IDS = new Set<string>()
const EMPTY_COUNTS = new Map<string, number>()
const STILL_RELAX: RelaxTarget = { dx: 0, dy: 0, grow: 1 }
/** Keep hover avoidance local on very large trees instead of moving every card. */
const MAX_HOVER_NEIGHBORS = 24
const NODE_STAGGER_MS = 14
const NODE_STAGGER_MAX_STEPS = 10
/** Links reappear once gliding cards have essentially settled. */
const LINK_REVEAL_DELAY_MS = 540
const LINK_REVEAL_DURATION_MS = 180

/** Staggered delay shared by card moves and their collapse/expand fades. */
function nodeDelayMs(geometry: BloomGeometry, id: string, hidden: boolean): number {
  const rank = hidden ? geometry.fullRanks[id] ?? 0 : geometry.ranks[id] ?? 0
  return Math.min(Math.max(rank, 0), NODE_STAGGER_MAX_STEPS) * NODE_STAGGER_MS
}

/**
 * TaskCard owns springs and hover state, and hidden cards stay mounted so they
 * can fade back in. Comparing props by value keeps the 70+ already-placed
 * cards from re-rendering on every filter toggle; only the cards whose slot or
 * visibility actually changed are reconciled.
 */
const MemoTaskCard = memo(
  TaskCard,
  (previous, next) =>
    previous.node === next.node &&
    previous.index === next.index &&
    previous.width === next.width &&
    previous.height === next.height &&
    previous.textScale === next.textScale &&
    previous.source.x === next.source.x &&
    previous.source.y === next.source.y &&
    previous.target.x === next.target.x &&
    previous.target.y === next.target.y &&
    previous.rank === next.rank &&
    previous.hovered === next.hovered &&
    previous.anyHover === next.anyHover &&
    previous.relax.dx === next.relax.dx &&
    previous.relax.dy === next.relax.dy &&
    previous.relax.grow === next.relax.grow &&
    previous.adding === next.adding &&
    previous.current === next.current &&
    previous.quickEnter === next.quickEnter &&
    previous.skipEntrance === next.skipEntrance &&
    previous.fold?.folded === next.fold?.folded &&
    previous.fold?.count === next.fold?.count &&
    previous.fold?.pinned === next.fold?.pinned &&
    previous.onFocusSubtree === next.onFocusSubtree &&
    previous.subtreeRoot === next.subtreeRoot,
)

function linkToneFor(
  node: TaskNode,
  hoveredId: string | null,
  ancestors: Set<string>,
): LinkTone {
  if (!hoveredId) return 'cool'
  if (node.id === hoveredId) return 'hot'
  if (ancestors.has(node.id)) return 'warm'
  if (node.parentId === hoveredId) return 'warm'
  return 'cool'
}

function BloomLayerComponent({
  session,
  nodes,
  sessionX,
  sessionY,
  sessionPillWidth,
  scale,
  density,
  cardSize,
  exiting,
  skipEntrance = false,
  filter,
  filterTimeZone,
  filterNow,
  onOpen,
  onInspect,
  onFocusSubtree,
  onCreateChild,
  foldedIds,
  foldsEnabled = true,
  onToggleFold,
}: BloomLayerProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [addingId, setAddingId] = useState<string | null>(null)
  const nodeRefs = useRef(new Map<string, HTMLDivElement>())
  const nodeAnimations = useRef(new Map<string, Animation>())
  const previousSlots = useRef(new Map<string, Point>())
  const linksSvgRef = useRef<SVGSVGElement>(null)
  const linkRevealTimerRef = useRef<number | null>(null)
  const linkRevealMountedRef = useRef(false)
  const previousLinkLayoutKeyRef = useRef<string | null>(null)
  const layoutCacheRef = useRef<BloomLayoutCache | null>(null)
  if (layoutCacheRef.current === null) layoutCacheRef.current = createBloomLayoutCache()
  const newNodeIds = useNewNodeIds(nodes)

  const foldHiddenIds = useMemo(
    () =>
      foldsEnabled && foldedIds.size > 0
        ? foldedDescendants(nodes, foldedIds)
        : EMPTY_IDS,
    [foldedIds, foldsEnabled, nodes],
  )

  /**
   * Filtered Flow view keeps every card mounted: active/new cards slide into
   * the compact layout while the rest shrink away in place. Keeping the hidden
   * cards in the DOM means toggling the filter back on can expand them smoothly
   * without replaying their original entrance bloom.
   */
  const bloomGeometry = useMemo<BloomGeometry>(() => {
    const filterActive = isNodeFilterActive(filter)
    const filteredNodes = filterActive
      ? filterNodes(nodes, filter, { now: filterNow, timeZone: filterTimeZone })
      : nodes
    const filterIds = filterActive ? new Set(filteredNodes.map((node) => node.id)) : null
    const cache = layoutCacheRef.current as BloomLayoutCache
    const fullLayout = cache.get(nodes, density, cardSize)
    const compactLayout = filterActive
      ? cache.get(filteredNodes, density, cardSize)
      : null
    const mountedNodes = filterActive
      ? nodes
      : nodes.filter((node) => !foldHiddenIds.has(node.id))
    const visibleSet = filterIds ?? new Set(mountedNodes.map((node) => node.id))
    const origin = { x: sessionX + sessionPillWidth + 2, y: sessionY }

    const slots = new Map<string, ScaledSlot>()
    for (const node of mountedNodes) {
      const placement =
        compactLayout && filterIds?.has(node.id)
          ? compactLayout.byId.get(node.id)
          : fullLayout.byId.get(node.id)
      if (!placement) continue
      slots.set(node.id, {
        x: placement.x * scale,
        y: sessionY + placement.y * scale,
        w: placement.w * scale,
        h: placement.h * scale,
      })
    }

    const visibleNodes = nodes.filter((node) => visibleSet.has(node.id))
    const positions: Record<string, Point> = {}
    for (const node of visibleNodes) {
      const slot = slots.get(node.id)
      if (slot) positions[node.id] = { x: slot.x, y: slot.y }
    }
    const ranks = rankNodesByDistance(visibleNodes, positions, origin)

    const fullPositions: Record<string, Point> = {}
    for (const node of mountedNodes) {
      const placement = fullLayout.byId.get(node.id)
      if (!placement) continue
      fullPositions[node.id] = {
        x: placement.x * scale,
        y: sessionY + placement.y * scale,
      }
    }
    const fullRanks = rankNodesByDistance(mountedNodes, fullPositions, origin)
    const nodeById = new Map(nodes.map((node) => [node.id, node]))

    return {
      filterIds,
      mountedNodes,
      visibleSet,
      visibleNodes,
      nodeById,
      origin,
      slots,
      fullLayout,
      ranks,
      fullRanks,
    }
  }, [
    cardSize,
    density,
    foldHiddenIds,
    filter,
    filterNow,
    filterTimeZone,
    nodes,
    scale,
    sessionPillWidth,
    sessionX,
    sessionY,
  ])

  // Hide links while a filter change repositions cards, then fade them back in
  // once the gliding cards have settled. Keeping the SVG mounted preserves the
  // links' entrance springs while avoiding per-frame path repaints during the
  // reflow.
  const linkLayoutKey = bloomGeometry.filterIds
    ? `${[...bloomGeometry.filterIds].join('|')}@${scale}`
    : `all@${scale}`

  useLayoutEffect(() => {
    const svg = linksSvgRef.current
    if (!linkRevealMountedRef.current) {
      linkRevealMountedRef.current = true
      previousLinkLayoutKeyRef.current = linkLayoutKey
      return
    }
    if (previousLinkLayoutKeyRef.current === linkLayoutKey) return
    previousLinkLayoutKeyRef.current = linkLayoutKey
    if (!svg) return
    if (linkRevealTimerRef.current !== null) {
      window.clearTimeout(linkRevealTimerRef.current)
      linkRevealTimerRef.current = null
    }
    svg.style.transition = 'none'
    svg.style.opacity = '0'
    const reveal = window.setTimeout(() => {
      const current = linksSvgRef.current
      if (!current) return
      current.style.transition = `opacity ${LINK_REVEAL_DURATION_MS}ms ease`
      current.style.opacity = '1'
      linkRevealTimerRef.current = window.setTimeout(() => {
        const settled = linksSvgRef.current
        if (settled) {
          settled.style.transition = ''
          settled.style.opacity = ''
        }
        linkRevealTimerRef.current = null
      }, LINK_REVEAL_DURATION_MS + 40)
    }, LINK_REVEAL_DELAY_MS)
    linkRevealTimerRef.current = reveal
  }, [linkLayoutKey])

  const invisibleIds = useMemo(() => {
    if (!bloomGeometry.filterIds) return foldHiddenIds
    const next = new Set(foldHiddenIds)
    for (const node of nodes) {
      if (!bloomGeometry.filterIds.has(node.id)) next.add(node.id)
    }
    return next
  }, [bloomGeometry.filterIds, foldHiddenIds, nodes])

  useEffect(() => {
    if (hoveredId && invisibleIds.has(hoveredId)) setHoveredId(null)
    if (addingId && invisibleIds.has(addingId)) setAddingId(null)
  }, [addingId, hoveredId, invisibleIds])

  // Keep filtered-out cards out of keyboard tab order. Direct tabIndex updates
  // avoid re-rendering every hidden TaskCard just to toggle a button attribute.
  useEffect(() => {
    const active = document.activeElement
    for (const [id, wrapper] of nodeRefs.current) {
      const hidden = invisibleIds.has(id)
      if (hidden && active instanceof Node && wrapper.contains(active)) {
        ;(active as HTMLElement).blur()
      }
      wrapper.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
        button.tabIndex = hidden ? -1 : 0
      })
    }
  }, [invisibleIds])

  useEffect(() => {
    if (!addingId) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (target?.closest('.task-add-pop') || target?.closest('.task-add')) return
      setAddingId(null)
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [addingId])

  // Cards whose layout slot moved (filter toggle, text scale) glide from their
  // previous position. Hidden cards animate in place through CSS transitions.
  useLayoutEffect(() => {
    const next = new Map<string, Point>()
    const reduced = prefersReducedMotion()
    for (const node of bloomGeometry.mountedNodes) {
      const slot = bloomGeometry.slots.get(node.id)
      if (!slot) continue
      next.set(node.id, { x: slot.x, y: slot.y })
      const previous = previousSlots.current.get(node.id)
      if (!previous || reduced) continue
      const dx = previous.x - slot.x
      const dy = previous.y - slot.y
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
      const element = nodeRefs.current.get(node.id)
      if (!element) continue
      const hidden =
        bloomGeometry.filterIds !== null && !bloomGeometry.visibleSet.has(node.id)
      const delay = nodeDelayMs(bloomGeometry, node.id, hidden)
      nodeAnimations.current.get(node.id)?.cancel()
      const animation = element.animate(
        [{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
        {
          duration: 480,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          delay,
          fill: 'backwards',
        },
      )
      nodeAnimations.current.set(node.id, animation)
      animation.addEventListener('finish', () => {
        if (nodeAnimations.current.get(node.id) === animation) {
          nodeAnimations.current.delete(node.id)
          animation.cancel()
        }
      })
    }
    for (const [id, animation] of nodeAnimations.current) {
      if (next.has(id)) continue
      animation.cancel()
      nodeAnimations.current.delete(id)
    }
    previousSlots.current = next
  }, [bloomGeometry])

  useEffect(
    () => () => {
      for (const animation of nodeAnimations.current.values()) animation.cancel()
      nodeAnimations.current.clear()
      if (linkRevealTimerRef.current !== null) {
        window.clearTimeout(linkRevealTimerRef.current)
        linkRevealTimerRef.current = null
      }
    },
    [],
  )

  const indexById = useMemo(
    () => new Map(nodes.map((node, index) => [node.id, index])),
    [nodes],
  )
  const currentId = useMemo(
    () => latestTask(bloomGeometry.visibleNodes)?.id ?? null,
    [bloomGeometry.visibleNodes],
  )
  const foldableIds = useMemo(
    () =>
      new Set(
        nodes
          .map((node) => node.parentId)
          .filter((parentId): parentId is string => Boolean(parentId)),
      ),
    [nodes],
  )
  const descendantCountById = useMemo(
    () =>
      foldsEnabled && foldableIds.size > 0
        ? descendantCounts(nodes)
        : EMPTY_COUNTS,
    [foldableIds, foldsEnabled, nodes],
  )

  const isFilterHidden = (node: TaskNode): boolean =>
    bloomGeometry.filterIds !== null && !bloomGeometry.filterIds.has(node.id)
  const hoveredVisible = hoveredId !== null && !invisibleIds.has(hoveredId)
  const anyHover = hoveredVisible && bloomGeometry.nodeById.has(hoveredId)
  const ancestors = useMemo(
    () => (hoveredVisible ? ancestorsOf(nodes, hoveredId) : new Set<string>()),
    [nodes, hoveredId, hoveredVisible],
  )
  const hoveredSlot = hoveredId ? bloomGeometry.slots.get(hoveredId) : undefined
  const addingNode = addingId ? bloomGeometry.nodeById.get(addingId) : undefined
  const addingSlot = addingId ? bloomGeometry.slots.get(addingId) : undefined

  // Neighbor pushes are calculated once per hovered card and capped to the
  // nearest handful on large trees. Previously every card in a dense cloud got
  // a tiny transform update for one hover, invalidating paint for the whole map.
  const hoverNeighbors = useMemo(() => {
    if (!anyHover || !hoveredId || !hoveredSlot) return null
    const candidates: Array<{ id: string; dx: number; dy: number; distance: number }> = []
    for (const node of bloomGeometry.visibleNodes) {
      if (node.id === hoveredId) continue
      const slot = bloomGeometry.slots.get(node.id)
      if (!slot) continue
      const dx = slot.x - hoveredSlot.x
      const dy = slot.y - hoveredSlot.y
      const distance = Math.hypot(dx, dy) || 1
      const fade = Math.max(0, 1 - distance / (620 * scale))
      const push = 30 * scale * fade * fade
      if (push < 0.25) continue
      candidates.push({
        id: node.id,
        dx: (dx / distance) * push,
        dy: (dy / distance) * push,
        distance,
      })
    }
    candidates.sort((left, right) => left.distance - right.distance)
    const limit =
      bloomGeometry.visibleNodes.length > 40
        ? Math.min(MAX_HOVER_NEIGHBORS, candidates.length)
        : candidates.length
    const pushes = new Map<string, { dx: number; dy: number }>()
    for (const candidate of candidates.slice(0, limit)) {
      pushes.set(candidate.id, { dx: candidate.dx, dy: candidate.dy })
    }
    return pushes
  }, [
    anyHover,
    bloomGeometry.slots,
    bloomGeometry.visibleNodes,
    hoveredId,
    hoveredSlot,
    scale,
  ])

  const relaxFor = (node: TaskNode, slot: ScaledSlot): RelaxTarget => {
    if (!anyHover || !hoveredId) return STILL_RELAX
    if (node.id === hoveredId) {
      return { dx: 0, dy: 0, grow: growForWidth(slot.w / scale) }
    }
    const push = hoverNeighbors?.get(node.id)
    if (!push) return STILL_RELAX
    return { dx: push.dx, dy: push.dy, grow: 1 }
  }

  const handleLeave = useCallback((id: string, related: EventTarget | null) => {
    const stillInCard =
      related instanceof Element && related.closest('.task-card') !== null
    if (!stillInCard) setHoveredId((current) => (current === id ? null : current))
  }, [])

  const handleAdd = useCallback((targetNode: TaskNode) => {
    setAddingId((current) =>
      current === targetNode.id ? null : targetNode.id,
    )
  }, [])

  const nodeRefSetters = useRef(
    new Map<string, (element: HTMLDivElement | null) => void>(),
  )
  const nodeRefSetterFor = (id: string) => {
    const setters = nodeRefSetters.current
    let setter = setters.get(id)
    if (!setter) {
      setter = (element) => {
        if (element) nodeRefs.current.set(id, element)
        else nodeRefs.current.delete(id)
      }
      setters.set(id, setter)
    }
    return setter
  }

  const linkCanvas = useMemo(
    () => worldSizeForBounds(bloomGeometry.fullLayout.bounds, scale, sessionY),
    [bloomGeometry.fullLayout.bounds, scale, sessionY],
  )

  const layerStyle = {
    transformOrigin: `${bloomGeometry.origin.x}px ${bloomGeometry.origin.y}px`,
  } as CSSProperties

  return (
    <div
      className={`bloom-layer ${exiting ? 'is-exiting' : ''}`}
      style={layerStyle}
      data-layer-session={session.id}
      aria-hidden={exiting || undefined}
    >
      <svg
        ref={linksSvgRef}
        className="node-links node-links--bloom"
        width={linkCanvas.width}
        height={linkCanvas.height}
        aria-hidden="true"
      >
        {bloomGeometry.mountedNodes.map((node) => {
          const slot = bloomGeometry.slots.get(node.id)
          if (!slot) return null
          const hidden = isFilterHidden(node)
          const fullPlacement = bloomGeometry.fullLayout.byId.get(node.id)
          const fullParent = node.parentId
            ? bloomGeometry.fullLayout.byId.get(node.parentId)
            : undefined
          const parent = node.parentId ? bloomGeometry.nodeById.get(node.parentId) : undefined
          const parentSlot = parent ? bloomGeometry.slots.get(parent.id) : undefined
          let source: Vec2
          let target: Vec2
          if (hidden && fullPlacement) {
            // Hidden links stay anchored to the full layout while they fade.
            target = {
              x: fullPlacement.x * scale,
              y: sessionY + fullPlacement.y * scale,
            }
            source = fullParent
              ? { x: fullParent.x * scale, y: sessionY + fullParent.y * scale }
              : bloomGeometry.origin
          } else {
            target = { x: slot.x, y: slot.y }
            source =
              parent && parentSlot && bloomGeometry.visibleSet.has(parent.id)
                ? { x: parentSlot.x, y: parentSlot.y }
                : bloomGeometry.origin
          }
          const delay = nodeDelayMs(bloomGeometry, node.id, hidden)
          return (
            <g
              key={`link-${node.id}`}
              className={`bloom-link-group${hidden ? ' is-filter-hidden' : ''}`}
              style={{ '--flow-node-delay': `${delay}ms` } as CSSProperties}
            >
              <BloomLink
                source={source}
                target={target}
                rank={bloomGeometry.fullRanks[node.id] ?? 0}
                tone={linkToneFor(node, hoveredVisible ? hoveredId : null, ancestors)}
                quickEnter={newNodeIds.has(node.id)}
                skipEntrance={skipEntrance}
              />
            </g>
          )
        })}
      </svg>

      {bloomGeometry.mountedNodes.map((node) => {
        const slot = bloomGeometry.slots.get(node.id)
        if (!slot) return null
        const hidden = isFilterHidden(node)
        const delay = nodeDelayMs(bloomGeometry, node.id, hidden)
        const parent = node.parentId ? bloomGeometry.nodeById.get(node.parentId) : undefined
        const parentSlot =
          parent && bloomGeometry.visibleSet.has(parent.id)
            ? bloomGeometry.slots.get(parent.id)
            : undefined
        // Hidden cards stay mounted at their full-layout slot. Anchor their
        // source to the full layout too so filtering does not change their
        // props and force 70+ hidden cards through React reconciliation.
        const fullParent = node.parentId
          ? bloomGeometry.fullLayout.byId.get(node.parentId)
          : undefined
        const sourceAbs = hidden
          ? fullParent
            ? {
                x: fullParent.x * scale,
                y: sessionY + fullParent.y * scale,
              }
            : bloomGeometry.origin
          : parentSlot ?? bloomGeometry.origin
        // TaskCard renders inside a zero-size wrapper placed at the card's
        // center. Giving it wrapper-relative coordinates keeps its existing
        // parent-to-slot bloom entrance unchanged.
        const source: Vec2 = { x: sourceAbs.x - slot.x, y: sourceAbs.y - slot.y }
        const descendants =
          foldsEnabled && foldableIds.has(node.id)
            ? descendantCountById.get(node.id) ?? 0
            : 0
        const hovered = hoveredVisible && hoveredId === node.id
        const relax = relaxFor(node, slot)
        // Only cards that actually move need the push spring configuration.
        // Passing `anyHover` to every card re-rendered all 100+ cards whenever
        // one card was hovered, even when their displacement stayed zero.
        const cardAnyHover =
          anyHover && (hovered || relax.dx !== 0 || relax.dy !== 0)
        return (
          <div
            key={node.id}
            ref={nodeRefSetterFor(node.id)}
            className={`bloom-node${hidden ? ' is-filter-hidden' : ''}${
              hovered ? ' is-hovered' : ''
            }`}
            style={
              {
                left: slot.x,
                top: slot.y,
                zIndex: hidden ? 0 : hovered ? 20 : 1,
                '--flow-node-delay': `${delay}ms`,
                '--bloom-card-w': `${slot.w}px`,
                '--bloom-card-h': `${slot.h}px`,
              } as CSSProperties
            }
            aria-hidden={hidden || undefined}
            data-bloom-node={node.id}
            data-filter-hidden={hidden ? 'true' : undefined}
          >
            <MemoTaskCard
              node={node}
              index={indexById.get(node.id) ?? 0}
              width={slot.w}
              height={slot.h}
              textScale={scale}
              source={source}
              target={{ x: 0, y: 0 }}
              rank={bloomGeometry.fullRanks[node.id] ?? 0}
              hovered={hovered}
              anyHover={cardAnyHover}
              relax={relax}
              onHover={setHoveredId}
              onLeave={handleLeave}
              onOpen={onOpen}
              onInspect={onInspect}
              onFocusSubtree={onFocusSubtree}
              subtreeRoot={Boolean(filter.focusRootId) && node.id === filter.focusRootId}
              onAdd={handleAdd}
              adding={addingId === node.id}
              current={node.id === currentId}
              quickEnter={newNodeIds.has(node.id)}
              skipEntrance={skipEntrance}
              fold={
                descendants > 0
                  ? {
                      folded: foldedIds.has(node.id),
                      count: descendants,
                      pinned: isPrintedNote(node),
                      onToggle: () => onToggleFold(node.id),
                    }
                  : undefined
              }
            />
          </div>
        )
      })}

      {addingNode && addingSlot && (
        <div
          className="task-add-pop"
          style={{
            left: addingSlot.x,
            top: addingSlot.y + addingSlot.h / 2 + 12,
          }}
        >
          <NodeComposer
            parentNode={addingNode}
            onCreate={(content, mode) => onCreateChild(addingNode, content, mode)}
            onClose={() => setAddingId(null)}
          />
        </div>
      )}
    </div>
  )
}

/**
 * Shallow prop comparison lets the whole layer skip rendering when another
 * tree changes in the same SSE snapshot. Within the layer, MemoTaskCard keeps
 * individual cards out of the commit unless their own data or geometry moved.
 */
export const BloomLayer = memo(BloomLayerComponent)
