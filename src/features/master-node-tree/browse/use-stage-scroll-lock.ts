import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

import { SIDE_CARD_OVERLAY_WIDTH } from './browse-controller-support'
import type { MasterNodeTreeBrowseActions } from './browse-controller.types'

/** The plane the camera moves; everything drawn on the canvas is one of its children. */
const CAMERA_PLANE = '.k-mnt-stage__camera'

/** The card, list node or open levels box holding `element`: the plane's child it sits in. */
function planeItemOf(element: Element, plane: Element): HTMLElement | null {
  let item: Element | null = element
  while (item && item.parentElement !== plane) item = item.parentElement
  return item instanceof HTMLElement ? item : null
}

/**
 * The stage never scrolls itself (card 5.30): only the camera moves the view.
 *
 * The stage clips its canvas (`overflow: hidden`), but a clipped box is still a
 * scroll container, so the browser scrolls it to bring a focused element into
 * view, and `scrollIntoView` inside it does the same. The camera does not know
 * about that offset, so the drawing and the camera disagree (213 px after a
 * card under the docked side card took focus, 5.22 call 3). Any such scroll is
 * put back to 0 before the frame is painted (the scroll event runs ahead of
 * paint).
 *
 * The browser's job of showing the focused item goes to the camera instead: a
 * card, list node or levels box that takes focus is brought into full view by
 * the canvas's own reveal (the one a selection made off the stage uses),
 * whichever edge it is past. The browser could only ever scroll right and down.
 * In the narrow layout the side card lies over the stage's right edge, and the
 * reveal keeps clear of it, as the selection's reveal does. A focus made by
 * pressing on the stage is the hand's own pick and leaves the camera where the
 * hand put it, as a pick on the stage does.
 */
export function useMasterNodeTreeStageScrollLock({
  actions,
  isNarrow = false,
  stageRef,
}: {
  actions: Pick<MasterNodeTreeBrowseActions, 'revealBox'>
  /** The narrow layout, where the side card is an overlay on the stage. */
  isNarrow?: boolean
  stageRef: RefObject<HTMLElement | null>
}): void {
  const actionsRef = useRef(actions)
  const pressRef = useRef(false)

  // Bound on every render against the element the ref holds now, as the
  // stage wheel is: the recovery and first-use screens swap the element.
  useEffect(() => {
    actionsRef.current = actions
    const stage = stageRef.current
    if (!stage) return undefined
    const unscroll = () => {
      if (stage.scrollLeft !== 0) stage.scrollLeft = 0
      if (stage.scrollTop !== 0) stage.scrollTop = 0
    }
    // A press's own focus lands with its mousedown (a touch's, just after the
    // release), before its click. A key, the click, or a cancel ends the
    // press, so a focus the app makes after the click (a levels box opening)
    // and every keyboard focus are revealed.
    const press = () => { pressRef.current = true }
    const release = () => { pressRef.current = false }
    const focusIn = (event: FocusEvent) => {
      if (pressRef.current || !(event.target instanceof Element)) return
      const plane = stage.querySelector(CAMERA_PLANE)
      if (!plane?.contains(event.target)) return
      const item = planeItemOf(event.target, plane)
      // The plane is positioned, so an item's offsets are plane units,
      // untouched by the camera's transform and by the stage's scroll.
      if (!item) return
      actionsRef.current.revealBox({
        x: item.offsetLeft,
        y: item.offsetTop,
        width: item.offsetWidth,
        height: item.offsetHeight,
      }, isNarrow ? SIDE_CARD_OVERLAY_WIDTH : 0)
    }

    unscroll()
    stage.addEventListener('scroll', unscroll)
    stage.addEventListener('pointerdown', press, true)
    stage.addEventListener('focusin', focusIn)
    window.addEventListener('click', release, true)
    window.addEventListener('keydown', release, true)
    window.addEventListener('pointercancel', release, true)
    return () => {
      stage.removeEventListener('scroll', unscroll)
      stage.removeEventListener('pointerdown', press, true)
      stage.removeEventListener('focusin', focusIn)
      window.removeEventListener('click', release, true)
      window.removeEventListener('keydown', release, true)
      window.removeEventListener('pointercancel', release, true)
    }
  })
}
