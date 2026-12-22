import { useCallback, useRef, type CSSProperties, type PointerEvent } from 'react'
import { usesFastModel } from '../../shared/task-model'
import type { TaskNode } from '../../shared/types'
import { useSpringValue } from '../hooks/useSpringValue'
import { useBloomEntrance } from '../hooks/useBloomEntrance'
import {
  SPRING_GROW,
  SPRING_GROW_DOWN,
  type Vec2,
} from '../lib/motion'
import { cardTitle, statusLabel } from '../lib/format'
import { linkArtifactOf } from '../lib/artifacts'
import { isHoverPointer } from '../lib/pointer'
import { hasUnreadResult } from '../lib/read-state'
import { PlusIcon, SubtreeIcon } from './Icons'
import { TaskArt } from './TaskArt'
import { TaskSummary } from './TaskSummary'
import { taskCostText } from './TaskCost'
import '../task-card-bloom.css'

export interface RelaxTarget {
  dx: number
  dy: number
  grow: number
}

interface TaskCardProps {
  node: TaskNode
  index: number
  width: number
  height: number
  textScale: number
  source: Vec2
  target: Vec2
  rank: number
  hovered: boolean
  anyHover: boolean
  relax: RelaxTarget
  onHover: (id: string) => void
  onLeave: (id: string, related: EventTarget | null) => void
  onOpen: (node: TaskNode, rect: DOMRect) => void
  onInspect?: (node: TaskNode, rect: DOMRect) => void
  onFocusSubtree?: (node: TaskNode) => void
  onAdd: (node: TaskNode) => void
  /** True when this card is the root of the active subtree focus view. */
  subtreeRoot?: boolean
  adding: boolean
  /** Marks the tree's current (latest) node with ◆ inside the card group. */
  current?: boolean
  /** True for nodes added after the initial tree: paint settled so they never flash blank. */
  quickEnter?: boolean
  /** True when a direct locate opens the tree: show the card at rest, never blank. */
  skipEntrance?: boolean
  /** Fold control (if any) rendered inside the card anchor so it zooms with the card. */
  fold?: {
    folded: boolean
    count: number
    /** Printed-note groups keep their collapse toggle visible while expanded. */
    pinned?: boolean
    onToggle: () => void
  }
}

/**
 * One task plate. Bloom progress, hover growth and neighboring displacement
 * are three independent springs layered into one transform, exactly matching
 * the reference's separation of concerns.
 */
export function TaskCard({
  node,
  index,
  width,
  height,
  textScale,
  source,
  target,
  rank,
  hovered,
  anyHover,
  relax,
  onHover,
  onLeave,
  onOpen,
  onInspect,
  onFocusSubtree,
  onAdd,
  subtreeRoot = false,
  adding,
  current = false,
  quickEnter = false,
  skipEntrance = false,
  fold,
}: TaskCardProps) {
  const bloomRef = useRef<HTMLDivElement>(null)
  // Bloom progress is written straight to the inner wrapper by the hook; React
  // only re-renders this card for hover growth, not on every entrance frame.
  useBloomEntrance(bloomRef, source, target, rank, { quickEnter, skipEntrance })
  const grow = useSpringValue(relax.grow, hovered ? SPRING_GROW : SPRING_GROW_DOWN, { from: 1 })
  const artIndex = index
  const kind = node.kind ?? 'task'
  const headline = cardTitle(node)
  const cost = taskCostText(node, true)
  const unread = hasUnreadResult(node)
  const linkArtifact = linkArtifactOf(node)

  const handleLeave = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      // Keep the hover only while the pointer stays on this control. Moving to
      // another card (including when a camera pan slides a new card under a
      // stationary cursor) must clear the old hover so no stale magnify/push
      // state survives after a keyboard focus transition.
      const related = event.relatedTarget
      const stillInControl =
        related instanceof Node && event.currentTarget.contains(related)
      onLeave(node.id, stillInControl ? related : null)
    },
    [node.id, onLeave],
  )

  const handleHoverMove = useCallback(
    (event: PointerEvent<HTMLButtonElement>) => {
      // Drive hover from pointer movement rather than pointerenter: keyboard
      // navigation pans the canvas under a stationary cursor, which fires
      // synthetic over/out events on every card that slides past. Those must
      // not start hover zoom / neighbor springs during the selection
      // transition. Real mouse/pen hover always emits pointermove first.
      if (isHoverPointer(event)) onHover(node.id)
    },
    [node.id, onHover],
  )

  // Neighbor displacement uses the independent CSS `translate` property so
  // dozens of cards can glide away/together on the compositor without each
  // running a React spring state update on every frame.
  const style = {
    left: target.x,
    top: target.y,
    width,
    height,
    zIndex: hovered ? 6 : 1,
    translate: `${relax.dx}px ${relax.dy}px`,
    // Hover zoom changes only the anchor scale around the center so it never
    // changes the card's layout box or reflows its contents.
    transform: `translate(-50%, -50%) scale(${grow})`,
    transition: `translate ${anyHover ? 460 : 560}ms cubic-bezier(0.22, 1, 0.36, 1)`,
  } as CSSProperties

  return (
    <div
      className={`task-anchor ${adding ? 'is-adding' : ''}`}
      style={style}
      data-task-anchor={node.id}
      data-current-node={current ? 'true' : undefined}
    >
      <div ref={bloomRef} className="task-bloom">
      <button
        type="button"
        className={`task-card node-kind-${kind} node-author-${node.author ?? 'human'} ${
          hovered ? 'is-hot' : ''
        } status-${node.status} ${unread ? 'has-unread-result' : ''}`}
        aria-label={`${headline} — ${statusLabel(node.status)}. ${
          kind === 'artifact'
            ? linkArtifact
              ? 'Result link, opens directly'
              : 'Result table'
            : kind === 'thought'
              ? node.author === 'agent'
                ? 'Bot-generated thought'
                : 'Free thought'
              : kind === 'note'
                ? node.author === 'agent'
                  ? 'Bot-printed note'
                  : 'Human note'
                : 'Task'
        }${usesFastModel(node) ? ', Fast model' : ''}${cost ? `, estimated cost ${cost}` : ''}${unread ? ', unread result' : ''}, ${
          linkArtifact ? 'open link' : 'open details'
        }.`}
        aria-busy={node.status === 'running'}
        data-task-id={node.id}
        data-node-kind={kind}
        data-node-author={node.author ?? 'human'}
        data-artifact-kind={linkArtifact ? 'link' : undefined}
        data-unread-result={unread ? 'true' : undefined}
        onPointerMove={handleHoverMove}
        onPointerLeave={handleLeave}
        // Keyboard selection focus must not drive the pointer-hover springs:
        // moving focus between cards would otherwise re-render working cards
        // and start zoom/push animations. Focus chrome is handled in CSS.
        onClick={(event) => {
          const plate = event.currentTarget.querySelector('.task-card__plate')
          if (plate) onOpen(node, plate.getBoundingClientRect())
        }}
      >
        <span className="task-card__plate">
          <TaskArt node={node} index={artIndex} variant="card" />
          <TaskSummary
            node={node}
            index={artIndex}
            width={width}
            height={height}
            scale={textScale}
            current={current}
          />
        </span>
        {unread && (
          <span className="unread-badge" title="Result not read yet" aria-hidden="true">
            <span className="unread-badge__dot" />
            New
          </span>
        )}
      </button>
      {linkArtifact && onInspect && (
        <button
          type="button"
          className="task-inspect"
          aria-label={`Open details for link node ${headline}`}
          title="Node details"
          onPointerMove={handleHoverMove}
          onPointerLeave={handleLeave}
          onClick={(event) => {
            event.stopPropagation()
            const plate = event.currentTarget
              .closest('.task-anchor')
              ?.querySelector<HTMLElement>('.task-card__plate')
            onInspect(node, plate?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect())
          }}
        >
          ⋯
        </button>
      )}
      {onFocusSubtree && (
        <button
          type="button"
          className={`task-focus${subtreeRoot ? ' is-active' : ''}`}
          aria-label={
            subtreeRoot
              ? `Exit subtree focus for ${headline}`
              : `Focus subtree rooted at ${headline}`
          }
          aria-pressed={subtreeRoot}
          title={subtreeRoot ? 'Exit subtree focus' : 'Focus subtree'}
          onPointerMove={handleHoverMove}
          onPointerLeave={handleLeave}
          onClick={(event) => {
            event.stopPropagation()
            onFocusSubtree(node)
            if (event.detail > 0) event.currentTarget.blur()
          }}
        >
          <SubtreeIcon size={13} />
        </button>
      )}
      {fold && (
        <button
          type="button"
          className={`mindmap-fold task-card__fold ${fold.folded ? 'is-folded' : ''}${
            fold.pinned ? ' is-pinned' : ''
          }`}
          aria-expanded={!fold.folded}
          aria-label={
            fold.pinned
              ? fold.folded
                ? `Expand ${fold.count} grouped note${fold.count === 1 ? '' : 's'}`
                : `Collapse ${fold.count} grouped note${fold.count === 1 ? '' : 's'}`
              : fold.folded
                ? `Unfold ${fold.count === 1 ? '1 descendant' : `${fold.count} descendants`}`
                : `Fold ${fold.count === 1 ? '1 descendant' : `${fold.count} descendants`}`
          }
          title={
            fold.pinned
              ? fold.folded
                ? `Expand ${fold.count} grouped note${fold.count === 1 ? '' : 's'}`
                : `Collapse ${fold.count} grouped note${fold.count === 1 ? '' : 's'}`
              : fold.folded
                ? `Show ${fold.count === 1 ? '1 descendant' : `${fold.count} descendants`}`
                : `Fold ${fold.count === 1 ? '1 descendant' : `${fold.count} descendants`}`
          }
          onPointerMove={handleHoverMove}
          onPointerLeave={handleLeave}
          onClick={(event) => {
            event.stopPropagation()
            fold.onToggle()
            // A pointer click leaves focus on the control, which would keep the
            // hover-only card buttons visible after the pointer moves away.
            if (event.detail > 0) event.currentTarget.blur()
          }}
        >
          {fold.folded ? `+${fold.count}` : '−'}
        </button>
      )}
      <button
        type="button"
        className="task-add"
        aria-label={`Add child node under ${headline}`}
        title="Add child node"
        onPointerMove={handleHoverMove}
        onPointerLeave={handleLeave}
        onClick={(event) => {
          event.stopPropagation()
          onAdd(node)
        }}
      >
        <PlusIcon size={13} />
      </button>
      </div>
    </div>
  )
}
