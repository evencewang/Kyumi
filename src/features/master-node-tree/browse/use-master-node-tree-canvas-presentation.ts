import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { fitMasterNodeTree, revealMasterNodeTreeBox, zoomMasterNodeTreeCamera } from '../lib/camera'
import { layoutMasterNodeTree, listNodeKey, listNodeParentId } from '../lib/layout'
import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeLayout,
  MasterNodeTreePoint,
  MasterNodeTreePresentationState,
  MasterNodeTreeProjection,
  MasterNodeTreeViewport,
} from '../types'
import {
  CAMERA_OPTIONS,
  DEFAULT_VIEWPORT,
  LAYOUT_OPTIONS,
  REVEAL_MARGIN,
  ZOOM_STEP,
} from './browse-controller-support'
import type { MasterNodeTreeBrowseActions } from './browse-controller.types'

/** Where a card (by canvas key) or a list node (by list key) sits in `layout`. */
function positionOf(layout: MasterNodeTreeLayout, key: string): MasterNodeTreePoint | null {
  const parentPartId = listNodeParentId(key)
  return (parentPartId === null
    ? layout.cardPositions[key]
    : layout.listNodePositions[parentPartId]) ?? null
}

/** A rail pick's camera move (01f, G3B): 160 ms, ease-out cubic. */
export const CAMERA_GLIDE_MS = 160
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

type CanvasActions = {
  /**
   * The fit of a focused path (01g review): clear of `coverRight` pixels laid
   * over the stage (the overlay side card), and once more if the stage is
   * next measured smaller (the side card docking after the selection the
   * focus makes). Any other measurement, or a hand on the camera, spends it.
   */
  fitCameraClear: (coverRight: number) => void
} & Pick<MasterNodeTreeBrowseActions,
  | 'fitCamera'
  | 'holdOnScreen'
  | 'panCameraBy'
  | 'resetDrawnPositions'
  | 'resetManualPositions'
  | 'restoreCamera'
  | 'restoreManualOffsets'
  | 'revealBox'
  | 'revealCard'
  | 'setManualPosition'
  | 'setViewport'
  | 'zoomAbout'
  | 'zoomIn'
  | 'zoomOut'
>

/**
 * Owns private canvas state; browse transitions coordinate it through commands.
 *
 * The camera is one explicit value (spec stage-camera). On a first visit it
 * is fitted once when the stage opens, refitted once more when the stage's
 * first measurement arrives (the unmeasured fit is never painted); on a
 * return it starts where it was left (01f). After that it changes
 * only through the hand actions below, `fitCamera`, which the browse hook
 * calls on graph replacement and the F key and Fit button call on request,
 * `revealCard`, which the browse hook calls when the selection changes, and
 * `holdOnScreen` (01f-follow, J3): a tick in the "On the stage" menu holds
 * what the menu hangs from (its list node, or its parent's card) still on
 * screen, so the camera shifts by its layout move in the same frame. That is the one exception to the rule that a layout change
 * never moves the camera: it is asked for by the command before the change,
 * and no layout change alone moves the camera.
 */
export function useMasterNodeTreeCanvasPresentation({
  projection,
  rootPartId,
  expandedPartIds,
  initialPresentation,
}: {
  projection: MasterNodeTreeProjection
  rootPartId: string
  /** Parents in the order they were opened: the layout places their groups in it. */
  expandedPartIds: readonly string[]
  /** A stored camera is a return (01f): the stage lands there instead of fitting. */
  initialPresentation: Pick<MasterNodeTreePresentationState, 'manualOffsets'>
    & Partial<Pick<MasterNodeTreePresentationState, 'camera'>>
}): {
  actions: CanvasActions
  camera: MasterNodeTreeCameraTarget
  layout: MasterNodeTreeLayout
  manualOffsets: MasterNodeTreePresentationState['manualOffsets']
} {
  const [manualOffsets, setManualOffsets] = useState(initialPresentation.manualOffsets)
  const [viewport, setViewport] = useState<MasterNodeTreeViewport>(DEFAULT_VIEWPORT)
  const layout = useMemo(() => layoutMasterNodeTree(
    projection,
    rootPartId,
    { ...LAYOUT_OPTIONS, expandedPartIds, manualOffsets },
  ), [expandedPartIds, manualOffsets, projection, rootPartId])
  // Read once: a return lands where the camera was left, a first visit fits.
  const [restoredCamera] = useState(() => initialPresentation.camera ?? null)
  const [camera, setCamera] = useState<MasterNodeTreeCameraTarget>(
    () => restoredCamera ?? fitMasterNodeTree(layout, viewport, CAMERA_OPTIONS),
  )
  // A hand position is kept as the offset from the card's home in the current
  // layout, so a branch travels with its parent and a moved child keeps its
  // place across collapse and reopen. The homes are read at call time, so the
  // actions stay stable while a drag rewrites the layout on every move.
  const cardHomesRef = useRef(layout.cardHomes)
  const listNodeHomesRef = useRef(layout.listNodeHomes)
  const layoutRef = useRef(layout)
  const viewportRef = useRef(viewport)
  useLayoutEffect(() => {
    cardHomesRef.current = layout.cardHomes
    listNodeHomesRef.current = layout.listNodeHomes
    layoutRef.current = layout
  }, [layout])
  useLayoutEffect(() => {
    viewportRef.current = viewport
  }, [viewport])
  // True until the stage has been measured or the hand has moved the camera:
  // the fit taken at the default viewport is provisional, and the first
  // measurement replaces it before anything is painted.
  // A return has no opening fit: its camera is already where it was left.
  const openingRef = useRef(restoredCamera === null)
  // A fit request lands on the commit after the projection change that asked
  // for it, so a replacement fits the graph it drew, not the one it left.
  const [fitRequest, setFitRequest] = useState(0)
  // The pixels the next fit keeps clear on the right, and a path fit's stage
  // size while it waits for the side card to dock (01g review).
  const fitCoverRef = useRef(0)
  const fitDockRef = useRef<{ armed: boolean; width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    // The mount run refits to the mounted layout: a deep link's opened path,
    // made during the first render, is in it. A return skips it.
    if (fitRequest === 0 && restoredCamera !== null) return
    const stage = viewportRef.current
    setCamera(fitMasterNodeTree(layoutRef.current, stage, CAMERA_OPTIONS, fitCoverRef.current))
    if (fitDockRef.current?.armed) fitDockRef.current = { armed: false, width: stage.width, height: stage.height }
  }, [fitRequest, restoredCamera])
  // A path fit taken before the side card docked is taken again on the
  // smaller stage; any other measurement lets it go. Declared before the
  // reveal below, so a reveal reapplied on the same measurement reads it.
  useLayoutEffect(() => {
    const waiting = fitDockRef.current
    if (!waiting || waiting.armed) return
    if (waiting.width === viewport.width && waiting.height === viewport.height) return
    fitDockRef.current = null
    if (viewport.width < waiting.width || viewport.height < waiting.height) {
      setCamera(fitMasterNodeTree(layoutRef.current, viewport, CAMERA_OPTIONS, fitCoverRef.current))
    }
  }, [viewport])
  // A card to bring into view: applied once the layout draws it, and once
  // more only if the stage is next measured smaller in either axis (the side
  // card docking just after a selection); any other measurement, or that
  // second application, spends it. The next hand move lets it go.
  const [reveal, setReveal] = useState<{
    key: string
    request: number
    coverRight: number
    glide: boolean
  } | null>(null)
  // The one camera move that is not instant (01f, G3B): a rail pick glides
  // to its card by writing the camera every frame, so everything that reads
  // the camera (the cards, the dot grid) moves with it. Any hand on the
  // camera, or any key, stops it where it is.
  const cameraRef = useRef(camera)
  useLayoutEffect(() => {
    cameraRef.current = camera
  }, [camera])
  const glideRef = useRef<{
    frame: number
    target: MasterNodeTreeCameraTarget
    onKey: () => void
  } | null>(null)
  const stopGlide = useCallback(() => {
    if (!glideRef.current) return
    cancelAnimationFrame(glideRef.current.frame)
    window.removeEventListener('keydown', glideRef.current.onKey, true)
    glideRef.current = null
  }, [])
  const glideTo = useCallback((target: MasterNodeTreeCameraTarget) => {
    stopGlide()
    const from = cameraRef.current
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      setCamera(target)
      return
    }
    let start: number | null = null
    const step = (now: number) => {
      start ??= now
      const t = Math.min(1, (now - start) / CAMERA_GLIDE_MS)
      const k = easeOutCubic(t)
      setCamera({
        x: from.x + (target.x - from.x) * k,
        y: from.y + (target.y - from.y) * k,
        scale: from.scale + (target.scale - from.scale) * k,
      })
      if (t < 1 && glideRef.current) glideRef.current.frame = requestAnimationFrame(step)
      else stopGlide()
    }
    // A key stops the glide and lets its reveal go, so the side card docking
    // afterwards does not replay it as a second glide (01f review).
    const onKey = () => {
      stopGlide()
      setReveal(null)
    }
    glideRef.current = { frame: requestAnimationFrame(step), target, onKey }
    window.addEventListener('keydown', onKey, true)
  }, [stopGlide])
  useEffect(() => stopGlide, [stopGlide])
  // J3 (01f-follow): a held object keeps its screen position through the
  // layout change that follows the hold. The new layout is read before the
  // browser paints, and the camera shifts by the object's move with no easing,
  // so the move is never seen. A glide in flight and a pending reveal are let
  // go, or either would undo the shift on its next write.
  // The first held key drawn in both layouts is the one kept still: a list
  // node a tick takes off the stage hands the hold to its parent's card.
  const holdRef = useRef<{
    at: readonly { key: string; at: MasterNodeTreePoint }[]
    layout: MasterNodeTreeLayout
  } | null>(null)
  useLayoutEffect(() => {
    const hold = holdRef.current
    if (!hold || hold.layout === layout) return
    holdRef.current = null
    const kept = hold.at.map(({ key, at }) => ({ at, now: positionOf(layout, key) }))
      .find(({ now }) => now !== null)
    if (!kept?.now) return
    const dx = kept.now.x - kept.at.x
    const dy = kept.now.y - kept.at.y
    if (dx === 0 && dy === 0) return
    stopGlide()
    setReveal(null)
    setCamera((current) => ({
      x: current.x - dx * current.scale,
      y: current.y - dy * current.scale,
      scale: current.scale,
    }))
  }, [layout, stopGlide])
  const revealRequests = useRef(0)
  const revealedAt = useRef<{ request: number; width: number; height: number; spent: boolean } | null>(null)
  // The layout and the stage are read from their refs, as the fit reads them;
  // their commits are what ask for the check.
  useLayoutEffect(() => {
    if (!reveal) return
    const position = layoutRef.current.cardPositions[reveal.key]
    if (!position) return
    const stage = viewportRef.current
    const last = revealedAt.current
    if (last?.request === reveal.request) {
      if (last.spent || (last.width === stage.width && last.height === stage.height)) return
      const smaller = stage.width < last.width || stage.height < last.height
      revealedAt.current = { ...last, width: stage.width, height: stage.height, spent: true }
      if (!smaller) return
    } else {
      revealedAt.current = { request: reveal.request, width: stage.width, height: stage.height, spent: false }
    }
    const box = { ...position, width: LAYOUT_OPTIONS.cardWidth, height: LAYOUT_OPTIONS.cardHeight }
    if (reveal.glide) {
      // Read from where a glide in flight is headed, so a second application
      // (the side card docking) retargets it rather than undershooting.
      const from = glideRef.current?.target ?? cameraRef.current
      const target = revealMasterNodeTreeBox(from, box, stage, REVEAL_MARGIN, reveal.coverRight)
      if (target !== from) glideTo(target)
      return
    }
    stopGlide()
    setCamera((current) => revealMasterNodeTreeBox(
      current,
      box,
      stage,
      REVEAL_MARGIN,
      reveal.coverRight,
    ))
  }, [glideTo, layout, reveal, stopGlide, viewport])
  const zoomAbout = useCallback((factor: number, about: { x: number; y: number }) => {
    openingRef.current = false
    fitDockRef.current = null
    stopGlide()
    setReveal(null)
    setCamera((current) => zoomMasterNodeTreeCamera(current, factor, about, CAMERA_OPTIONS))
  }, [stopGlide])
  const viewportCentre = useCallback(() => ({
    x: viewportRef.current.width / 2,
    y: viewportRef.current.height / 2,
  }), [])
  const actions = useMemo<CanvasActions>(() => ({
    holdOnScreen: (key, fallbackKey) => {
      const at = [key, ...(fallbackKey === undefined ? [] : [fallbackKey])].flatMap((candidate) => {
        const point = positionOf(layoutRef.current, candidate)
        return point ? [{ key: candidate, at: point }] : []
      })
      holdRef.current = at.length > 0 ? { at, layout: layoutRef.current } : null
    },
    fitCamera: () => {
      openingRef.current = false
      fitCoverRef.current = 0
      fitDockRef.current = null
      stopGlide()
      setReveal(null)
      setFitRequest((count) => count + 1)
    },
    fitCameraClear: (coverRight) => {
      openingRef.current = false
      fitCoverRef.current = coverRight
      fitDockRef.current = { armed: true, width: 0, height: 0 }
      stopGlide()
      setReveal(null)
      setFitRequest((count) => count + 1)
    },
    panCameraBy: (delta) => {
      openingRef.current = false
      fitDockRef.current = null
      stopGlide()
      setReveal(null)
      setCamera((current) => ({
        x: current.x + delta.x,
        y: current.y + delta.y,
        scale: current.scale,
      }))
    },
    // G re-lays what is on the stage: the layout at the press names the drawn
    // cards and list nodes, and only their offsets go. A card inside a
    // collapsed branch or behind a list node is not in that layout, so its
    // position waits for it. The camera is not touched.
    resetDrawnPositions: () => {
      const drawn = new Set<string>([
        ...Object.keys(layoutRef.current.cardPositions),
        ...Object.keys(layoutRef.current.listNodePositions).map(listNodeKey),
      ])
      setManualOffsets((current) => {
        const kept = Object.entries(current).filter(([key]) => !drawn.has(key))
        return kept.length === Object.keys(current).length
          ? current
          : Object.fromEntries(kept)
      })
    },
    resetManualPositions: () => setManualOffsets({}),
    // Leaving a focused path (01g): the hand moves made while focused go, the
    // ones from before come back.
    restoreManualOffsets: (offsets) => setManualOffsets(offsets),
    restoreCamera: (restoredCamera) => {
      openingRef.current = false
      fitDockRef.current = null
      stopGlide()
      setReveal(null)
      setCamera({ x: restoredCamera.x, y: restoredCamera.y, scale: restoredCamera.scale })
    },
    // A focused box (5.30): read against the camera and stage as they stand
    // when the update applies, so a camera write still waiting to land (the
    // viewer's return restoring it) is revealed from, not overwritten.
    revealBox: (box, coverRight = 0) => {
      stopGlide()
      setCamera((current) => revealMasterNodeTreeBox(current, box, viewportRef.current, REVEAL_MARGIN, coverRight))
    },
    revealCard: (key, coverRight = 0, options) => {
      if (key === null) {
        setReveal(null)
        return
      }
      revealRequests.current += 1
      setReveal({ key, request: revealRequests.current, coverRight, glide: options?.glide ?? false })
    },
    // The key is a card's part id or a list node's own key: both are homed in
    // the layout, so both are stored as an offset from that home.
    setManualPosition: (partId, point) => {
      setReveal(null)
      const parentPartId = listNodeParentId(partId)
      const home = parentPartId === null
        ? cardHomesRef.current[partId]
        : listNodeHomesRef.current[parentPartId]
      if (!home) return
      setManualOffsets((current) => ({
        ...current,
        [partId]: { x: point.x - home.x, y: point.y - home.y },
      }))
    },
    setViewport: (nextViewport) => {
      const width = Math.max(1, nextViewport.width)
      const height = Math.max(1, nextViewport.height)
      setViewport((current) => (
        current.width === width && current.height === height
          ? current
          : { width, height }
      ))
      // The first measurement completes the opening fit; a later resize
      // leaves the camera where the hand put it.
      if (openingRef.current) {
        openingRef.current = false
        setCamera(fitMasterNodeTree(layoutRef.current, { width, height }, CAMERA_OPTIONS))
      }
    },
    zoomAbout,
    zoomIn: () => zoomAbout(ZOOM_STEP, viewportCentre()),
    zoomOut: () => zoomAbout(1 / ZOOM_STEP, viewportCentre()),
  }), [stopGlide, viewportCentre, zoomAbout])

  return { actions, camera, layout, manualOffsets }
}
