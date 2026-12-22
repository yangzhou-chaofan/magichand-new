import { useEffect, useRef, type RefObject } from 'react'
import {
  CARD_NAV_PAN_EASE,
  cardNavPanDistance,
  cardNavPanDuration,
} from '../lib/card-nav-motion'
import {
  cardNavigationDirection,
  pickCardInDirection,
  pickInitialCard,
  type CardNavigationPoint,
} from '../lib/card-navigation'
import { prefersReducedMotion } from '../lib/motion'

export interface CardKeyboardNavigationOptions {
  enabled: boolean
  /** Element whose `[data-task-id]` cards participate in arrow-key navigation. */
  containerRef: RefObject<HTMLElement | null>
  /** Card to focus first when arrow keys are pressed with no card focused. */
  preferredId?: string | null
  /**
   * Optional stable card centers. Flow cards are positioned by the bloom
   * layout, so passing layout coordinates keeps navigation stable during
   * entrance/hover animations. When omitted, DOM centers are used.
   */
  getPoint?: (id: string, element: HTMLElement) => { x: number; y: number } | null
  /** Called when keyboard navigation focuses a card. */
  onReveal?: (id: string) => void
  /** Prevent native scroll on focus; desktop Flow handles camera panning itself. */
  preventScroll?: boolean
}

interface NavigationItem {
  point: CardNavigationPoint
  element: HTMLElement
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]',
    ),
  )
}

function isModalOpen(): boolean {
  return Boolean(
    document.querySelector(
      '.app-shell.is-modal-open, .app-shell.is-activity-open, .app-shell.is-runtime-open, ' +
        '[role="dialog"][aria-modal="true"], .filter-menu__menu, .tree-switcher__menu, ' +
        '.task-add-pop',
    ),
  )
}

/** Arrow keys belong to controls that implement their own arrow navigation. */
function ownsArrowKeys(target: Element): boolean {
  return Boolean(
    target.closest(
      '[role="menu"], [role="listbox"], [role="combobox"], [role="tablist"], ' +
        '[role="radiogroup"], [role="slider"]',
    ),
  )
}

function collectItems(
  container: HTMLElement,
  options: CardKeyboardNavigationOptions,
): NavigationItem[] {
  const byId = new Map<string, NavigationItem>()
  const elements = container.querySelectorAll<HTMLElement>('[data-task-id]')
  for (const element of elements) {
    if (element.closest('.is-exiting, .is-filter-hidden, [aria-hidden="true"]')) continue
    const id = element.dataset.taskId
    if (!id || byId.has(id)) continue
    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const point = options.getPoint?.(id, element) ?? {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    }
    if (!point) continue
    byId.set(id, { point: { id, x: point.x, y: point.y }, element })
  }
  return [...byId.values()]
}

function isFocusVisible(element: HTMLElement): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    // Older engines without :focus-visible: assume keyboard intent.
    return true
  }
}

/**
 * Lets keyboard users move between visible cards with the arrow keys.
 *
 * - When a card button has focus, ArrowUp/Down/Left/Right moves focus to the
 *   nearest card in that direction (focus stays put at the edge).
 * - When nothing is focused (body/canvas), the first arrow key focuses the
 *   tree's current card, then subsequent presses navigate from there. Forms,
 *   editable controls, and open modals are left untouched.
 * - Escape blurs a focused card. Enter/Space remain native button activation.
 */
export function useCardKeyboardNavigation(options: CardKeyboardNavigationOptions): void {
  const optionsRef = useRef(options)
  optionsRef.current = options

  const { enabled, containerRef } = options

  useEffect(() => {
    if (!enabled) return
    const container = containerRef.current
    if (!container) return

    // Camera pans triggered by focus changes are animated here rather than via
    // the shared `.world-pan.is-locating` CSS transition. The controller can
    // start from the currently painted transform, so the first arrow press is
    // animated too and rapid presses retarget mid-flight without a jump.
    interface ActivePan {
      pan: HTMLElement
      animation: Animation
      originalTransition: string
    }
    let activePan: ActivePan | null = null

    const settleActivePan = () => {
      const active = activePan
      if (!active) return
      activePan = null
      active.animation.cancel()
      active.pan.style.transition = active.originalTransition
    }

    const reveal = (id: string) => {
      const current = optionsRef.current
      const pan = current.containerRef.current?.querySelector<HTMLElement>('.world-pan') ?? null

      if (!pan || typeof pan.animate !== 'function' || prefersReducedMotion()) {
        settleActivePan()
        current.onReveal?.(id)
        return
      }

      // Capture what is currently painted before ForestCanvas writes the new
      // target transform. This includes any in-flight CSS or WAAPI animation.
      const from = getComputedStyle(pan).transform
      const previousTarget = pan.style.transform
      if (activePan && activePan.pan !== pan) settleActivePan()
      const originalTransition = activePan?.originalTransition ?? pan.style.transition

      // Own the transform transition for this move; otherwise the panel's
      // shared locate CSS transition can race with the JS animation.
      pan.style.transition = 'none'
      current.onReveal?.(id)
      const target = pan.style.transform

      if (target === previousTarget) {
        // The card was already safe: keep any ongoing glide, or hand the
        // transition straight back when nothing is moving.
        pan.style.transition = activePan ? 'none' : originalTransition
        return
      }

      if (activePan) {
        const previous = activePan
        activePan = null
        previous.animation.cancel()
      }

      const animation = pan.animate(
        [
          { transform: from === 'none' ? 'translate3d(0px, 0px, 0px)' : from },
          { transform: target },
        ],
        {
          duration: cardNavPanDuration(cardNavPanDistance(from, target)),
          easing: CARD_NAV_PAN_EASE,
          fill: 'none',
        },
      )
      const state: ActivePan = { pan, animation, originalTransition }
      activePan = state
      animation.finished
        .then(() => {
          if (activePan !== state) return
          activePan = null
          pan.style.transition = originalTransition
        })
        .catch(() => {
          // Cancellation is expected when a newer key press or gesture wins.
        })
    }

    // A drag or wheel gesture takes over the camera immediately.
    const cancelPanForGesture = () => settleActivePan()

    const onFocusIn = (event: FocusEvent) => {
      const current = optionsRef.current
      if (!current.enabled) return
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (!current.containerRef.current?.contains(target)) return
      if (!target.matches('[data-task-id]')) return
      if (target.closest('.is-exiting, .is-filter-hidden, [aria-hidden="true"]')) return
      const id = target.dataset.taskId
      if (!id) return
      // Moving focus with Tab should bring the card into view; a mouse click
      // opens the detail sheet and should not pan the camera first.
      if (isFocusVisible(target)) reveal(id)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const current = optionsRef.current
      if (!current.enabled) return
      if (event.defaultPrevented) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isModalOpen()) return
      const root = current.containerRef.current
      if (!root) return

      const active = document.activeElement
      const activeCard =
        active instanceof HTMLElement && root.contains(active)
          ? (active.matches('[data-task-id]')
              ? active
              : (active
                  .closest('.task-anchor')
                  ?.querySelector<HTMLElement>('[data-task-id]') ?? null))
          : null

      if (!activeCard) {
        if (isEditableTarget(active)) return
        if (active instanceof Element && ownsArrowKeys(active)) return
        // Any non-editable focus (for example a top bar button, filter trigger
        // or the card controls left focused after a dialog closes) can start
        // keyboard card navigation; only text fields and open menus keep the
        // arrow keys for themselves.
        const direction = cardNavigationDirection(event.key)
        if (!direction) return
        const items = collectItems(root, current)
        if (!items.length) return
        const start = pickInitialCard(
          items.map((item) => item.point),
          current.preferredId,
        )
        if (!start) return
        const match = items.find((item) => item.point.id === start.id)
        if (!match) return
        event.preventDefault()
        match.element.focus({ preventScroll: current.preventScroll ?? true })
        reveal(start.id)
        return
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        activeCard.blur()
        return
      }

      const direction = cardNavigationDirection(event.key)
      if (!direction) return

      const items = collectItems(root, current)
      const currentId = activeCard.dataset.taskId
      if (!currentId) return
      let currentPoint = items.find((item) => item.point.id === currentId)?.point
      if (!currentPoint) {
        const rect = activeCard.getBoundingClientRect()
        currentPoint = {
          id: currentId,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        }
      }

      const next = pickCardInDirection(
        currentPoint,
        items.map((item) => item.point),
        direction,
      )
      // Consume arrow keys at the edge as well so the page never scrolls.
      event.preventDefault()
      if (!next) return
      const match = items.find((item) => item.point.id === next.id)
      if (!match) return
      match.element.focus({ preventScroll: current.preventScroll ?? true })
      reveal(next.id)
    }

    container.addEventListener('focusin', onFocusIn)
    window.addEventListener('keydown', onKeyDown)
    container.addEventListener('pointerdown', cancelPanForGesture, true)
    container.addEventListener('wheel', cancelPanForGesture, { capture: true, passive: true })
    return () => {
      settleActivePan()
      container.removeEventListener('focusin', onFocusIn)
      window.removeEventListener('keydown', onKeyDown)
      container.removeEventListener('pointerdown', cancelPanForGesture, true)
      container.removeEventListener('wheel', cancelPanForGesture, true)
    }
  }, [containerRef, enabled])
}
