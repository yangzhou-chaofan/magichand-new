import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import type { NodeCreateMode, SessionRecord, TaskNode } from '../../shared/types'
import { latestTask } from '../lib/format'
import { isHoverPointer } from '../lib/pointer'
import { growForWidth } from '../lib/motion'
import { useNewNodeIds } from '../hooks/useNewNodeIds'
import type { BuiltPerspective } from '../lib/perspective'
import type { PerspectiveCardLayout, PerspectiveLayout } from '../lib/perspective-layout'
import { BloomLink, type LinkTone } from './BloomLink'
import { NodeComposer } from './NodeComposer'
import { TaskCard, type RelaxTarget } from './TaskCard'

interface PerspectiveLayerProps {
  session: SessionRecord
  nodes: TaskNode[]
  perspective: BuiltPerspective
  layout: PerspectiveLayout
  scale: number
  onOpen: (node: TaskNode, rect: DOMRect) => void
  onInspect?: (node: TaskNode, rect: DOMRect) => void
  onFocusSubtree?: (node: TaskNode) => void
  focusRootId?: string | null
  onCreateChild: (parent: TaskNode, content: string, mode: NodeCreateMode) => Promise<boolean>
}

const STILL: RelaxTarget = { dx: 0, dy: 0, grow: 1 }

/**
 * Tree rendering of one tree under a generated perspective. A root pill (the
 * tree title) branches into one pill per group, and each group pill branches
 * into its member cards with the same curled links and card grammar as Flow.
 */
export function PerspectiveLayer({
  session,
  nodes,
  perspective,
  layout,
  scale,
  onOpen,
  onInspect,
  onFocusSubtree,
  focusRootId,
  onCreateChild,
}: PerspectiveLayerProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null)
  const [addingId, setAddingId] = useState<string | null>(null)
  const newNodeIds = useNewNodeIds(nodes)

  useEffect(() => {
    if (addingId && !nodes.some((node) => node.id === addingId)) setAddingId(null)
  }, [addingId, nodes])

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

  useEffect(() => {
    if (hoveredId && !layout.cardById[hoveredId]) setHoveredId(null)
  }, [hoveredId, layout.cardById])

  useEffect(() => {
    if (hoveredGroupId && !layout.groups.some((group) => group.id === hoveredGroupId)) {
      setHoveredGroupId(null)
    }
  }, [hoveredGroupId, layout.groups])

  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const indexById = useMemo(() => new Map(nodes.map((node, index) => [node.id, index])), [nodes])
  const currentId = useMemo(() => latestTask(nodes)?.id ?? null, [nodes])
  const hoveredCard = hoveredId ? layout.cardById[hoveredId] : undefined
  const addingNode = addingId ? nodeById.get(addingId) : undefined
  const addingCard = addingId ? layout.cardById[addingId] : undefined
  const activeGroupId = hoveredId
    ? hoveredCard?.groupId ?? null
    : hoveredGroupId
  const anyFocus = hoveredId !== null || hoveredGroupId !== null

  const groupLinkTone = (groupId: string): LinkTone => {
    if (!anyFocus) return 'cool'
    if (hoveredId && activeGroupId === groupId) return 'warm'
    if (!hoveredId && hoveredGroupId === groupId) return 'hot'
    return 'cool'
  }

  const cardLinkTone = (card: PerspectiveCardLayout): LinkTone => {
    if (hoveredId === card.nodeId) return 'hot'
    if (anyFocus && activeGroupId === card.groupId) return 'warm'
    return 'cool'
  }

  const relaxFor = (card: PerspectiveCardLayout): RelaxTarget => {
    if (!hoveredCard || !hoveredId) return STILL
    if (card.nodeId === hoveredId) {
      return { dx: 0, dy: 0, grow: growForWidth(card.width / scale) }
    }
    if (card.groupId !== hoveredCard.groupId) return STILL
    const dx = card.x - hoveredCard.x
    const dy = card.y - hoveredCard.y
    const distance = Math.hypot(dx, dy) || 1
    const fade = Math.max(0, 1 - distance / (430 * scale))
    if (fade <= 0) return STILL
    const push = 20 * scale * fade * fade
    return { dx: (dx / distance) * push, dy: (dy / distance) * push, grow: 1 }
  }

  const handleLeave = (id: string, related: EventTarget | null) => {
    const stillInCard = related instanceof Element && related.closest('.task-card') !== null
    if (!stillInCard) setHoveredId((current) => (current === id ? null : current))
  }

  const layerStyle = {
    width: layout.width,
    height: layout.height,
  } as CSSProperties
  const root = layout.root

  return (
    <div
      className="perspective-layer"
      style={layerStyle}
      data-layer-session={session.id}
      data-perspective={perspective.id}
    >
      <svg
        className="node-links node-links--perspective"
        width={Math.round(layout.width)}
        height={Math.round(layout.height)}
        aria-hidden="true"
      >
        {root &&
          layout.groups.map((group) => (
            <BloomLink
              key={`root-${group.id}`}
              source={{ x: root.x + root.width, y: root.y + root.height / 2 }}
              target={{ x: group.pill.x, y: group.pill.y + group.pill.height / 2 }}
              rank={group.index}
              tone={groupLinkTone(group.id)}
            />
          ))}
        {root &&
          layout.cards.map((card) => {
            const group = layout.groups[card.groupIndex]
            if (!group) return null
            return (
              <BloomLink
                key={`card-${card.nodeId}`}
                source={{
                  x: group.pill.x + group.pill.width,
                  y: group.pill.y + group.pill.height / 2,
                }}
                target={{ x: card.x - card.width / 2, y: card.y }}
                rank={indexById.get(card.nodeId) ?? 0}
                tone={cardLinkTone(card)}
                quickEnter={newNodeIds.has(card.nodeId)}
              />
            )
          })}
      </svg>

      {root && (
        <div
          className={`perspective-root-pill node-pill${anyFocus ? ' is-hot' : ''}`}
          style={{
            left: root.x,
            top: root.y,
            width: root.width,
            height: root.height,
          }}
          title={session.title}
        >
          <span className="node-pill__label">{session.title}</span>
          <span className="node-pill__count">{nodes.length}</span>
        </div>
      )}

      {layout.groups.map((group) => {
        const showHint = Boolean(group.hint) && group.hint !== group.label
        const hot = anyFocus && activeGroupId === group.id
        return (
          <div
            key={group.id}
            className={`perspective-group-pill tone-${group.tone}${hot ? ' is-hot' : ''}`}
            style={{
              left: group.pill.x,
              top: group.pill.y,
              width: group.pill.width,
              height: group.pill.height,
              '--pill-order': group.index,
            } as CSSProperties}
            title={group.hint || group.label}
            aria-label={`${group.label}, ${group.nodeIds.length} ${
              group.nodeIds.length === 1 ? 'node' : 'nodes'
            }`}
            onPointerEnter={(event) => {
              if (isHoverPointer(event)) setHoveredGroupId(group.id)
            }}
            onPointerLeave={() =>
              setHoveredGroupId((current) => (current === group.id ? null : current))
            }
          >
            <span className="perspective-group-pill__row">
              <span className="perspective-group-pill__dot" aria-hidden="true" />
              <span className="perspective-group-pill__label">{group.label}</span>
              <span className="perspective-group-pill__count">{group.nodeIds.length}</span>
            </span>
            {showHint && (
              <span className="perspective-group-pill__hint">{group.hint}</span>
            )}
          </div>
        )
      })}

      {layout.cards.map((card) => {
        const node = nodeById.get(card.nodeId)
        if (!node) return null
        const position = { x: card.x, y: card.y }
        return (
          <TaskCard
            key={node.id}
            node={node}
            index={indexById.get(node.id) ?? 0}
            width={card.width}
            height={card.height}
            textScale={scale}
            source={position}
            target={position}
            rank={(indexById.get(node.id) ?? 0) % 10}
            hovered={hoveredId === node.id}
            anyHover={hoveredId !== null && Boolean(hoveredCard)}
            relax={relaxFor(card)}
            onHover={setHoveredId}
            onLeave={handleLeave}
            onOpen={onOpen}
            onInspect={onInspect}
            onFocusSubtree={onFocusSubtree}
            subtreeRoot={Boolean(focusRootId) && node.id === focusRootId}
            onAdd={(targetNode) => {
              setAddingId((current) => (current === targetNode.id ? null : targetNode.id))
            }}
            adding={addingId === node.id}
            current={node.id === currentId}
            quickEnter={newNodeIds.has(node.id)}
          />
        )
      })}

      {addingNode && addingCard && (
        <div
          className="task-add-pop perspective-add-pop"
          style={{
            left: addingCard.x,
            top: addingCard.y + addingCard.height / 2 + 12 * scale,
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
