import { useEffect } from 'react'

import type { MasterNodeTreeBrowseActions } from './browse-controller.types'

/**
 * Where a bare key belongs to something other than the stage: a field takes the
 * character (`[contenteditable]` covers the `="true"` form), and the side card,
 * a dialog or an open menu owns its own keys. The side card is an `<aside>`
 * carrying no explicit role and so is the rail, so the tag alone would be too
 * broad: the card is named by its own class beside the role.
 */
const STAGE_KEY_EXEMPT = [
  'input',
  'textarea',
  'select',
  '[contenteditable]',
  '[role="complementary"]',
  '.k-mnt-side-card',
  '[role="dialog"]',
  '[role="menu"]',
].join(', ')

/**
 * F fits everything drawn (spec stage-camera), the same fit the Fit button
 * makes, G returns the drawn nodes to their layout homes, and `/` puts the
 * caret in the rail's search field (spec rail-search). All three are bare
 * keys: a modifier means some other shortcut, and an event already handled
 * elsewhere is left alone. The slash is swallowed so it is not typed into the
 * field it just opened. G is ignored while a card is in flight: the drag names
 * where that card lands, and it is the hand's turn until the pointer is up.
 *
 * All three belong to the tree on screen: `stageShown`, read at the press,
 * answers false while a viewer or a route stands in the tree's place. On a 3D
 * screen every letter is the lab viewer's and the app keeps only its
 * pass-through keys (4.5a; 25.8C, 17.3A, R2-3A), so F fits the model, not the
 * hidden tree, and `/` is no longer swallowed.
 */
export function useMasterNodeTreeStageKeys({
  actions,
  isDragging = false,
  onFocusSearch,
  stageShown,
}: {
  actions: Pick<MasterNodeTreeBrowseActions, 'fitCamera' | 'resetDrawnPositions'>
  isDragging?: boolean
  onFocusSearch?: () => void
  stageShown?: () => boolean
}): void {
  const { fitCamera, resetDrawnPositions } = actions
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'f' && event.key !== 'F'
        && event.key !== 'g' && event.key !== 'G'
        && event.key !== '/'
      ) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.defaultPrevented) return
      if (stageShown && !stageShown()) return
      if (event.target instanceof Element && event.target.closest(STAGE_KEY_EXEMPT)) return
      if (event.key === '/') {
        if (!onFocusSearch) return
        event.preventDefault()
        onFocusSearch()
        return
      }
      if (event.key === 'g' || event.key === 'G') {
        if (isDragging) return
        resetDrawnPositions()
        return
      }
      fitCamera()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [fitCamera, isDragging, onFocusSearch, resetDrawnPositions, stageShown])
}
