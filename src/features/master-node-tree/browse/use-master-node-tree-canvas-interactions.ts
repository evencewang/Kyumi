import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeLayout,
  MasterNodeTreePoint,
  MasterNodeTreeSelection,
} from '../types'
import type { MasterNodeTreeBrowseActions } from './use-master-node-tree-browse'
import { listNodeParentId } from '../lib/layout'
import { LAYOUT_OPTIONS } from './browse-controller-support'
import { computeSnap, type CardRect, type CardSize, type CardSizes, type SnapGuide } from './lib/snap-drag'
import { isMacSecondaryPress, STAGE_OVERLAY } from './lib/stage-menus'

/** Pointer travel, in client pixels, at which a press on a card lifts off into a drag. */
const DRAG_THRESHOLD = 4
/** Stage-space grid an axis lands on when no alignment guide is live for it. */
const LANDING_GRID = 20

/**
 * The card in flight: it rides the pointer with the lift and shadow held.
 * Release lands it and Esc returns it on the same frame (spec stage-drag), so
 * there is no phase after `dragging`.
 */
export interface MasterNodeTreeDragState {
  partId: string
  phase: 'dragging'
}

interface DragSession {
  size: CardSize
  others: CardRect[]
  /** The camera scale at liftoff: pointer travel divides by it to reach stage space. */
  scale: number
  moved: boolean
  originClientX: number
  originClientY: number
  originX: number
  originY: number
  partId: string
  pointerId: number
  /** The pointer-derived position written on the last move. */
  raw: MasterNodeTreePoint
  /** The last move's alignment result; its guides decide the landing per axis. */
  snap: ReturnType<typeof computeSnap>
  /**
   * A list node lifted with its menu open: the menu closed at liftoff and
   * reopens beside where the list node lands, or where Esc returns it (11A).
   */
  reopen: string | null
}

interface PanSession {
  clientX: number
  clientY: number
  moved: boolean
  originClientX: number
  originClientY: number
  pointerId: number
}

interface UseMasterNodeTreeCanvasInteractionsInput {
  actions: Pick<
    MasterNodeTreeBrowseActions,
    'panCameraBy' | 'setListOpen' | 'setManualPosition' | 'setViewport'
  >
  camera: MasterNodeTreeCameraTarget
  /** Every draggable object on the stage: the cards by part id, the list nodes by list key. */
  cardPositions: MasterNodeTreeLayout['cardPositions']
  /** The parents whose list node menu is open: dragging such a list node closes it. */
  openListPartIds: readonly string[]
  onSelectionChange: (selection: MasterNodeTreeSelection) => void
  selection: MasterNodeTreeSelection
  /**
   * The empty canvas's right-click menu (01g): asked on a right-click on the
   * stage's ground or a connector, never inside an overlay, during a drag or
   * during a pan.
   */
  onOpenCanvasMenu?: (anchor: { x: number; y: number }) => void
}

function snapToGrid(value: number): number {
  return Math.round(value / LANDING_GRID) * LANDING_GRID
}

/** The box a key stands for until the DOM has been measured: a card, or a list node. */
function defaultSize(key: string): CardSize {
  return listNodeParentId(key) === null
    ? { width: LAYOUT_OPTIONS.cardWidth, height: LAYOUT_OPTIONS.cardHeight }
    : { width: LAYOUT_OPTIONS.listNodeWidth, height: LAYOUT_OPTIONS.listNodeHeight }
}

/** Per axis: a live guide wins; otherwise that axis lands on the grid. */
function landingFor(drag: DragSession): MasterNodeTreePoint {
  const guided = (orientation: SnapGuide['orientation']) => (
    drag.snap.guides.some((guide) => guide.orientation === orientation)
  )
  return {
    x: guided('vertical') ? drag.snap.position.x : snapToGrid(drag.raw.x),
    y: guided('horizontal') ? drag.snap.position.y : snapToGrid(drag.raw.y),
  }
}

export function useMasterNodeTreeCanvasInteractions({
  actions,
  camera,
  cardPositions,
  openListPartIds,
  onSelectionChange,
  selection,
  onOpenCanvasMenu,
}: UseMasterNodeTreeCanvasInteractionsInput) {
  const stageRef = useRef<HTMLElement | null>(null)
  const dragRef = useRef<DragSession | null>(null)
  const panRef = useRef<PanSession | null>(null)
  const suppressSelectionRef = useRef<string | null>(null)
  const lastMeasuredRef = useRef<{ width: number; height: number } | null>(null)
  const [cardSizes, setCardSizes] = useState<CardSizes>({})
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [dragState, setDragState] = useState<MasterNodeTreeDragState | null>(null)
  const cardIds = Object.keys(cardPositions).join(',')

  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return undefined

    const measure = () => {
      const bounds = stage.getBoundingClientRect()
      if (bounds.width > 0 && bounds.height > 0) {
        // Guard BEFORE dispatch: this effect re-runs whenever the host
        // recomposes its browse actions (structure load, selection churn, the
        // first card-size population) and every ResizeObserver
        // re-subscription fires one initial callback, so an unconditional
        // dispatch would re-emit duplicate setViewport work. This is dedup
        // hygiene, NOT the root fix of the real 1280x720
        // "Maximum update depth exceeded" crash — that root cause was the
        // additive selection upgrade effect re-dispatching under an unstable
        // onSelectionChange identity, guarded in use-master-node-tree-browse.
        // Duplicate bounds dispatch nothing; the first measurement and every
        // real resize still dispatch (and the first measured fit still
        // happens even when the dims equal the default viewport).
        const last = lastMeasuredRef.current
        if (last?.width !== bounds.width || last?.height !== bounds.height) {
          lastMeasuredRef.current = { width: bounds.width, height: bounds.height }
          actions.setViewport({ width: bounds.width, height: bounds.height })
        }
      }
      const sizes: Record<string, CardSize> = {}
      for (const card of stage.querySelectorAll<HTMLElement>('[data-part-id]')) {
        if (card.offsetWidth > 0 && card.offsetHeight > 0) {
          sizes[card.dataset.partId!] = { width: card.offsetWidth, height: card.offsetHeight }
        }
      }
      setCardSizes((current) => (
        Object.keys(current).length === Object.keys(sizes).length
          && Object.entries(sizes).every(([id, size]) => (
            current[id]?.width === size.width && current[id]?.height === size.height
          )) ? current : sizes
      ))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    for (const card of stage.querySelectorAll('[data-part-id]')) observer.observe(card)
    return () => observer.disconnect()
  }, [actions, cardIds])

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const drag = dragRef.current
      if (drag && event.pointerId === drag.pointerId) {
        const deltaX = event.clientX - drag.originClientX
        const deltaY = event.clientY - drag.originClientY
        if (!drag.moved) {
          if (Math.hypot(deltaX, deltaY) < DRAG_THRESHOLD) return
          drag.moved = true
          setDragState({ partId: drag.partId, phase: 'dragging' })
          // A list node's open menu does not ride along: it closes as the
          // list node lifts (01f-follow, 11A).
          const parentPartId = listNodeParentId(drag.partId)
          if (parentPartId !== null && openListPartIds.includes(parentPartId)) {
            drag.reopen = parentPartId
            actions.setListOpen(parentPartId, false)
          }
        }
        // In flight the card sits exactly under the pointer. The guides are
        // computed each move as hints; they only decide the landing on release.
        drag.raw = {
          x: drag.originX + deltaX / drag.scale,
          y: drag.originY + deltaY / drag.scale,
        }
        drag.snap = computeSnap(
          { ...drag.raw, ...drag.size },
          drag.others,
          10 / drag.scale,
        )
        actions.setManualPosition(drag.partId, drag.raw)
        setSnapGuides(drag.snap.guides)
        return
      }
      const pan = panRef.current
      if (!pan || event.pointerId !== pan.pointerId) return
      if (
        Math.abs(event.clientX - pan.originClientX)
          + Math.abs(event.clientY - pan.originClientY) > 3
      ) pan.moved = true
      actions.panCameraBy({
        x: event.clientX - pan.clientX,
        y: event.clientY - pan.clientY,
      })
      pan.clientX = event.clientX
      pan.clientY = event.clientY
    }
    const finishDrag = (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || event.pointerId !== drag.pointerId) return
      if (drag.moved) {
        suppressSelectionRef.current = drag.partId
        // The landing write and the dropped dragging state commit together:
        // the card is on its landing on the next frame.
        actions.setManualPosition(drag.partId, landingFor(drag))
        setDragState(null)
        if (drag.reopen !== null) actions.setListOpen(drag.reopen, true)
      }
      dragRef.current = null
      setSnapGuides([])
    }
    const cancelDrag = (event: KeyboardEvent) => {
      const drag = dragRef.current
      if (event.key !== 'Escape' || !drag?.moved || event.defaultPrevented) return
      // One layer per press (01g): the drag takes this Escape, so the side
      // card and a focused path behind it stay.
      event.preventDefault()
      suppressSelectionRef.current = drag.partId
      // The origin write and the dropped dragging state commit together: the
      // card is back at its origin on the next frame.
      actions.setManualPosition(drag.partId, { x: drag.originX, y: drag.originY })
      setDragState(null)
      if (drag.reopen !== null) actions.setListOpen(drag.reopen, true)
      dragRef.current = null
      setSnapGuides([])
    }
    const finishPan = (event: PointerEvent) => {
      const pan = panRef.current
      if (!pan || pan.pointerId !== event.pointerId) return
      panRef.current = null
      if (!pan.moved && (selection.partId || selection.occurrencePath)) {
        onSelectionChange({ partId: null, occurrencePath: null })
      }
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointerup', finishPan)
    window.addEventListener('pointercancel', finishDrag)
    window.addEventListener('pointercancel', finishPan)
    window.addEventListener('keydown', cancelDrag, true)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointerup', finishPan)
      window.removeEventListener('pointercancel', finishDrag)
      window.removeEventListener('pointercancel', finishPan)
      window.removeEventListener('keydown', cancelDrag, true)
    }
  }, [actions, onSelectionChange, openListPartIds, selection])

  const beginDrag = useCallback((
    partId: string,
    event: ReactPointerEvent<HTMLElement>,
  ) => {
    const origin = cardPositions[partId]
    if (!origin) return
    dragRef.current = {
      size: cardSizes[partId] ?? defaultSize(partId),
      others: Object.entries(cardPositions)
        .filter(([id]) => id !== partId)
        .map(([id, position]) => ({ ...position, ...(cardSizes[id] ?? defaultSize(id)) })),
      scale: Math.max(Number.EPSILON, camera.scale),
      moved: false,
      originClientX: event.clientX,
      originClientY: event.clientY,
      originX: origin.x,
      originY: origin.y,
      partId,
      pointerId: event.pointerId,
      raw: { x: origin.x, y: origin.y },
      snap: { position: { x: origin.x, y: origin.y }, guides: [] },
      reopen: null,
    }
  }, [camera.scale, cardPositions, cardSizes])

  const beginPan = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || isMacSecondaryPress(event)) return
    // The stage's own panels are not the ground: a press on the levels' box
    // is the box's, so a drag there never pans and a click there never reads
    // as a click on empty canvas and clears the node (R125).
    if (event.target instanceof Element && event.target.closest(
      'button, input, [role="treeitem"], [data-testid="master-node-card"], .k-mnt-browse-list,'
      + ' .k-mnt-browse-list__menu, .k-mnt-stage-issues',
    )) return
    panRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      moved: false,
      originClientX: event.clientX,
      originClientY: event.clientY,
      pointerId: event.pointerId,
    }
  }, [])

  // A right-click on the stage's own ground (or a connector) opens the canvas
  // menu; inside an overlay, during a drag or a pan, nothing opens (01g).
  const stageContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!onOpenCanvasMenu) return
    if (event.target instanceof Element && (
      event.target.closest(STAGE_OVERLAY)
      || event.target.closest('button, input, textarea, [data-testid="master-node-card"], .k-mnt-browse-list')
    )) return
    event.preventDefault()
    if (dragRef.current?.moved || panRef.current?.moved) return
    onOpenCanvasMenu({ x: event.clientX, y: event.clientY })
  }, [onOpenCanvasMenu])

  const consumeSuppressedSelection = useCallback((partId: string) => {
    if (suppressSelectionRef.current !== partId) return false
    suppressSelectionRef.current = null
    return true
  }, [])

  return {
    beginDrag,
    beginPan,
    consumeSuppressedSelection,
    cardSizes,
    dragState,
    snapGuides,
    stageContextMenu,
    stageRef,
  }
}
