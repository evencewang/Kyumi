import { useEffect, useState, type MouseEvent, type PointerEvent } from 'react'

import { KyumiIcon } from '@/design-system'

export interface MasterNodeTreeBladeProps {
  /** The branch or the levels are open: aria-expanded says so. */
  expanded: boolean
  /** The name the card shows, for the accessible name. */
  name: string
  /** A release on the blade (or Enter / Space on it): open or close it. */
  onToggle: () => void
  /**
   * What this blade opens (R125): the node's branch, or its issues on the
   * stage, which is the door a childless card gets while "Issues on the
   * stage" is on. One flap, two jobs, so a card never grows two.
   */
  opens?: 'branch' | 'issues'
  /** The id of what this blade opens, so it can say so and hand focus back. */
  controls?: string
}

/**
 * The blade (2a-B2 to 2a-B11): the 30px flap on a parent card's right edge that
 * expands and retracts its branch. It lives inside the card article, behind the
 * face, so the node is one hover region; browse-blade.css draws its rest, card
 * hover, blade hover, press, parked and collapse-affordance states. A press or
 * click ends here, so the card's select and drag never fire from it.
 */
export function MasterNodeTreeBlade({
  expanded,
  name,
  onToggle,
  opens = 'branch',
  controls,
}: MasterNodeTreeBladeProps) {
  // 2a-B5a and 2a-B5b: the press tint lives from pointerdown until the pointer
  // is released anywhere; only a release on the blade, the click, toggles, so
  // a release elsewhere cancels with nothing changed.
  const [pressed, setPressed] = useState(false)
  useEffect(() => {
    if (!pressed) return undefined
    const release = () => setPressed(false)
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [pressed])

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    onToggle()
  }
  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (event.button === 0) setPressed(true)
  }

  return (
    <button
      aria-controls={expanded ? controls : undefined}
      aria-expanded={expanded}
      aria-label={opens === 'issues'
        ? `${expanded ? 'Close' : 'Open'} the issues of ${name}`
        : `${expanded ? 'Collapse' : 'Expand'} ${name}`}
      className="k-mnt-browse-blade"
      data-mnt-card-action="blade"
      data-opens={opens === 'issues' ? 'issues' : undefined}
      data-pressed={pressed ? true : undefined}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      type="button"
    >
      <span className="k-mnt-browse-blade__disclosure">
        <KyumiIcon name="chevron" />
      </span>
    </button>
  )
}
