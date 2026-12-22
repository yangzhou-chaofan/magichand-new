import { CloseIcon, SubtreeIcon } from './Icons'
import '../subtree-focus.css'

interface SubtreeFocusChipProps {
  title: string
  onClear: () => void
}

/** Removable filter chip shown while a subtree is focused as the active tree. */
export function SubtreeFocusChip({ title, onClear }: SubtreeFocusChipProps) {
  return (
    <div className="subtree-focus-chip" role="status" title={`Focused subtree: ${title}`}>
      <SubtreeIcon size={12} />
      <span className="subtree-focus-chip__label">
        <span className="subtree-focus-chip__prefix">Focus</span>
        {title}
      </span>
      <button
        type="button"
        className="subtree-focus-chip__clear"
        onClick={onClear}
        aria-label={`Clear subtree focus: ${title}`}
        title="Show full tree"
      >
        <CloseIcon size={11} />
      </button>
    </div>
  )
}
