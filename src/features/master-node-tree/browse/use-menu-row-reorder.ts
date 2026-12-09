import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'

/** The house drag threshold: a press that moves less is a click (it ticks). */
const DRAG_THRESHOLD = 4
/** How near the list's top or bottom edge the pointer scrolls it. */
const AUTO_SCROLL_EDGE = 24
/** The most the list scrolls in one frame, at its very edge. */
const AUTO_SCROLL_STEP = 12

/**
 * A row being dragged in the "On the stage" menu (01f-order): which row,
 * where the gap opens among the other visible rows, and where the lifted row
 * is drawn, from the top of the menu (`frameRef`).
 */
export interface MenuRowDrag {
  key: string
  /** The gap's place among the visible rows less the dragged one. */
  gapIndex: number
  /** The lifted row's top, in the menu's own pixels (the menu is drawn at 100%). */
  liftTop: number
  /** The dragged row's height: the gap opens to it. */
  rowHeight: number
}

interface Session {
  key: string
  pointerId: number
  startX: number
  startY: number
  /** Where in the row the press landed, so the row lifts from under the pointer. */
  grabOffset: number
  rowHeight: number
  /** The first row's top in the list's scrolled content. */
  firstTop: number
  clientY: number
  dragging: boolean
  visibleCount: number
  /** The gap as last drawn: the release lands there. */
  gapIndex: number
}

/**
 * Drag to arrange the menu's rows (01f-order), in the house gesture style
 * (`use-master-node-tree-canvas-interactions.ts`): a press anywhere on a row
 * but its checkbox, window listeners, a 4 px threshold under which the press
 * is a plain click, Escape to cancel, and the click that ends a drag
 * swallowed. The row lifts and the other rows part to open a full row gap
 * where it will land, read from the row midpoints; near the list's top or
 * bottom the list scrolls (past thirteen rows). `onPress(key)` when a press
 * starts a session, so the caller can read the rows as they stood then; one
 * `onDrop(key, gapIndex)` on release; nothing on a cancel. No keyboard
 * reorder (9B).
 */
export function useMenuRowReorder({
  enabled,
  frameRef,
  rowsRef,
  visibleCount,
  onPress,
  onDrop,
}: {
  enabled: boolean
  /** The menu: the lifted row is placed from its top. */
  frameRef: RefObject<HTMLElement | null>
  /** The scrolling list of rows. */
  rowsRef: RefObject<HTMLElement | null>
  /** How many rows read now (sort, filter and search applied). */
  visibleCount: number
  /** A press on a row began a session (it may still turn out a click). */
  onPress?: (key: string) => void
  onDrop: (key: string, gapIndex: number) => void
}): {
  drag: MenuRowDrag | null
  onRowPointerDown: (event: ReactPointerEvent<HTMLElement>, key: string) => void
} {
  const [drag, setDrag] = useState<MenuRowDrag | null>(null)
  const sessionRef = useRef<Session | null>(null)
  const teardownRef = useRef<(() => void) | null>(null)
  const onDropRef = useRef(onDrop)
  const onPressRef = useRef(onPress)
  useEffect(() => {
    onDropRef.current = onDrop
    onPressRef.current = onPress
  }, [onDrop, onPress])
  useEffect(() => () => teardownRef.current?.(), [])

  const onRowPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>, key: string) => {
    if (!enabled || event.button !== 0 || sessionRef.current) return
    if (event.target instanceof Element && event.target.closest('.k-checkbox')) return
    const rowBox = event.currentTarget.getBoundingClientRect()
    const rows = rowsRef.current
    const rowsBox = rows?.getBoundingClientRect()
    const first = rows?.querySelector<HTMLElement>('[data-row-key]')?.getBoundingClientRect()
    const session: Session = {
      key,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabOffset: event.clientY - rowBox.top,
      rowHeight: rowBox.height || event.currentTarget.offsetHeight || 32,
      firstTop: first && rowsBox ? first.top - rowsBox.top + (rows?.scrollTop ?? 0) : 0,
      clientY: event.clientY,
      dragging: false,
      visibleCount,
      gapIndex: 0,
    }
    sessionRef.current = session
    onPressRef.current?.(key)
    let frame: number | null = null

    // Where the lifted row is and where the gap opens, from the pointer and
    // the list's scroll; the lifted row stays over the list.
    const place = () => {
      const list = rowsRef.current
      if (!list) return
      const listBox = list.getBoundingClientRect()
      // The lifted row is placed inside the menu's border, as positioned boxes are.
      const menu = frameRef.current
      const frameTop = menu ? menu.getBoundingClientRect().top + menu.clientTop : 0
      const liftClientTop = Math.min(
        Math.max(session.clientY - session.grabOffset, listBox.top - session.rowHeight / 2),
        Math.max(listBox.top, listBox.bottom - session.rowHeight / 2),
      )
      const contentTop = liftClientTop - listBox.top + list.scrollTop - session.firstTop
      session.gapIndex = Math.max(
        0,
        Math.min(session.visibleCount - 1, Math.round(contentTop / session.rowHeight)),
      )
      setDrag({
        key: session.key,
        gapIndex: session.gapIndex,
        liftTop: liftClientTop - frameTop,
        rowHeight: session.rowHeight,
      })
    }
    // Near the list's top or bottom, the list scrolls a little every frame
    // while the pointer stays there.
    const scrollStep = () => {
      frame = null
      const list = rowsRef.current
      if (!list || !session.dragging) return
      const listBox = list.getBoundingClientRect()
      const fromTop = session.clientY - listBox.top
      const fromBottom = listBox.bottom - session.clientY
      let step = 0
      if (fromTop < AUTO_SCROLL_EDGE && list.scrollTop > 0) {
        step = -Math.ceil(AUTO_SCROLL_STEP * (1 - Math.max(0, fromTop) / AUTO_SCROLL_EDGE))
      } else if (fromBottom < AUTO_SCROLL_EDGE
        && list.scrollTop + list.clientHeight < list.scrollHeight) {
        step = Math.ceil(AUTO_SCROLL_STEP * (1 - Math.max(0, fromBottom) / AUTO_SCROLL_EDGE))
      }
      if (step === 0) return
      list.scrollTop += step
      place()
      frame = requestAnimationFrame(scrollStep)
    }
    // The click a drag ends in belongs to the drag, not to a row's tick: the
    // first one is swallowed, and with none the swallow goes on the next turn.
    // After an Escape the button is still down: the swallow waits for that
    // press's release, then goes on the turn after it.
    const disarmSoon = () => {
      window.removeEventListener('pointerup', disarmSoon, true)
      window.removeEventListener('pointercancel', disarmSoon, true)
      setTimeout(disarm, 0)
    }
    const disarm = () => {
      window.removeEventListener('click', swallowClick, true)
      window.removeEventListener('pointerup', disarmSoon, true)
      window.removeEventListener('pointercancel', disarmSoon, true)
    }
    const swallowClick = (clickEvent: MouseEvent) => {
      clickEvent.stopPropagation()
      clickEvent.preventDefault()
      disarm()
    }
    const end = (released = true) => {
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleCancel)
      window.removeEventListener('keydown', handleKey, true)
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      sessionRef.current = null
      teardownRef.current = null
      if (session.dragging) {
        if (released) setTimeout(disarm, 0)
        else {
          window.addEventListener('pointerup', disarmSoon, true)
          window.addEventListener('pointercancel', disarmSoon, true)
          teardownRef.current = disarm
        }
      }
      setDrag(null)
    }
    function handleMove(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== session.pointerId) return
      session.clientY = moveEvent.clientY
      if (!session.dragging) {
        if (Math.hypot(moveEvent.clientX - session.startX, moveEvent.clientY - session.startY)
          < DRAG_THRESHOLD) return
        session.dragging = true
        window.addEventListener('click', swallowClick, true)
      }
      place()
      if (frame === null) frame = requestAnimationFrame(scrollStep)
    }
    function handleUp(upEvent: PointerEvent) {
      if (upEvent.pointerId !== session.pointerId) return
      const dropped = session.dragging
      end()
      if (dropped) onDropRef.current(session.key, session.gapIndex)
    }
    function handleCancel(cancelEvent: PointerEvent) {
      if (cancelEvent.pointerId !== session.pointerId) return
      end()
    }
    // Escape puts the row back where it was. It is marked handled, so the
    // menu, and anything behind it, stays open.
    function handleKey(keyEvent: KeyboardEvent) {
      if (keyEvent.key !== 'Escape' || !session.dragging) return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      end(false)
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', handleCancel)
    window.addEventListener('keydown', handleKey, true)
    teardownRef.current = () => {
      disarm()
      end()
    }
  }, [enabled, frameRef, rowsRef, visibleCount])

  return { drag, onRowPointerDown }
}
