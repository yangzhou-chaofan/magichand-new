/**
 * Text selection helpers for the interface.
 *
 * Most UI copy is selectable. Map cards and pills live inside the pannable
 * canvas, so dragging their text must select it instead of opening the card or
 * letting the click that follows a selection drag activate a control.
 */

export function hasTextSelection(): boolean {
  if (typeof window === 'undefined') return false
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
  return selection.toString().trim().length > 0
}

export function hasTextSelectionWithin(target: EventTarget | null): boolean {
  if (typeof window === 'undefined' || !(target instanceof Element)) return false
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
  if (!selection.toString().trim()) return false
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index)
    if (typeof range.intersectsNode === 'function') {
      if (range.intersectsNode(target)) return true
    } else if (target.contains(range.commonAncestorContainer)) {
      return true
    }
  }
  return false
}

/**
 * Swallow the click produced at the end of a drag-selection so selecting copy
 * on a button, card, pill, or nav item never fires that control's action.
 * A plain click (including clicking selected text to clear/activate it) has no
 * pointer movement and passes through untouched.
 */
export function installTextSelectionClickGuard(): () => void {
  if (typeof document === 'undefined') return () => {}
  let press: { x: number; y: number; pointerId: number } | null = null
  let dragged = false
  let hadSelectionAtPress = false
  let holdTimer: ReturnType<typeof setTimeout> | undefined
  let heldCard: Element | null = null
  const cancelHold = () => clearTimeout(holdTimer)

  const onPointerDown = (event: PointerEvent) => {
    cancelHold()
    heldCard = null
    if (event.button !== 0 || !event.isPrimary) return
    press = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
    dragged = false
    hadSelectionAtPress = hasTextSelection()
    if (event.pointerType !== 'touch' || !(event.target instanceof Element)) return
    const card = event.target.closest('[data-task-id]')
    const text = event.target.closest(
      '.task-summary__prompt, .task-summary__result-text, .task-summary__foot-text, ' +
      '.task-summary__printed-text, .task-summary__artifact-title, .task-summary__link-url, td, th',
    )
    if (!card || !text || !card.contains(text)) return
    // Some touch browsers treat a card as a button and never start word selection.
    holdTimer = setTimeout(() => {
      if (!text.isConnected || !text.textContent?.trim()) return
      heldCard = card
      if (hasTextSelectionWithin(text)) return
      const selection = window.getSelection()
      if (!selection) return
      const range = document.createRange()
      range.selectNodeContents(text)
      selection.removeAllRanges()
      selection.addRange(range)
    }, 550)
  }
  const onPointerMove = (event: PointerEvent) => {
    if (!press || press.pointerId !== event.pointerId) return
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 3) {
      dragged = true
      cancelHold()
    }
  }
  const onPointerEnd = (event: PointerEvent) => {
    if (press && press.pointerId === event.pointerId) {
      cancelHold()
      press = null
    }
  }
  // A compatibility mouse press after touchend would collapse the selection.
  const onMouseDown = (event: MouseEvent) => {
    if (heldCard && event.target instanceof Node && heldCard.contains(event.target)) event.preventDefault()
  }
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented) return
    const held = heldCard && event.detail !== 0 && event.target instanceof Node && heldCard.contains(event.target)
    heldCard = null
    const wasSelectionGesture = held || (hasTextSelectionWithin(event.target) && (dragged || !hadSelectionAtPress))
    dragged = false
    hadSelectionAtPress = false
    if (!wasSelectionGesture) return
    event.preventDefault()
    event.stopPropagation()
  }
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('pointermove', onPointerMove, true)
  document.addEventListener('pointerup', onPointerEnd, true)
  document.addEventListener('pointercancel', onPointerEnd, true)
  document.addEventListener('mousedown', onMouseDown, true)
  document.addEventListener('click', onClick, true)
  return () => {
    cancelHold()
    document.removeEventListener('mousedown', onMouseDown, true)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('pointermove', onPointerMove, true)
    document.removeEventListener('pointerup', onPointerEnd, true)
    document.removeEventListener('pointercancel', onPointerEnd, true)
    document.removeEventListener('click', onClick, true)
  }
}
