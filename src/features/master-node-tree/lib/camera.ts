import type {
  MasterNodeTreeBounds,
  MasterNodeTreeCameraOptions,
  MasterNodeTreeCameraTarget,
  MasterNodeTreeLayout,
  MasterNodeTreePoint,
  MasterNodeTreeViewport,
} from '../types'

/**
 * The scale that fits `bounds` in the viewport less `padding` on each side,
 * never above `maxScale`; an empty extent fits at the ceiling.
 */
function fitScale(
  bounds: MasterNodeTreeBounds,
  viewport: MasterNodeTreeViewport,
  padding: number,
  maxScale: number,
): number {
  const availableWidth = Math.max(1, viewport.width - padding * 2)
  const availableHeight = Math.max(1, viewport.height - padding * 2)
  const widthScale = bounds.width > 0 ? availableWidth / bounds.width : maxScale
  const heightScale = bounds.height > 0 ? availableHeight / bounds.height : maxScale
  return Math.min(maxScale, widthScale, heightScale)
}

/**
 * The fit of everything drawn (spec stage-camera): the whole layout inside
 * the viewport with `padding` on each side, centred, never magnified past
 * `maxScale` and never shrunk below `minScale` (at the floor the stage edge
 * clips the rest). A lone card sits at the left margin rather than the
 * centre, so the first expand fans into the room in front of it. The camera
 * is set from this once, at open and on graph replacement, and again only
 * when the user asks (F, the Fit button). Besides the hand and a reveal, the
 * one other move is a list node, or the parent card a menu hangs under,
 * held still through a tick in its menu (01f-follow, J3): the camera shifts
 * by that object's layout move. A layout change alone never moves it.
 */
export function fitMasterNodeTree(
  layout: MasterNodeTreeLayout,
  viewport: MasterNodeTreeViewport,
  options: MasterNodeTreeCameraOptions,
  coverRight = 0,
): MasterNodeTreeCameraTarget {
  const { padding, minScale, maxScale } = options
  const bounds = layout.bounds
  // Clear of `coverRight` pixels a panel lays over the stage's right edge
  // (the side card as an overlay), as a reveal is (01g review).
  const shown = { width: Math.max(1, viewport.width - coverRight), height: viewport.height }
  const scale = Math.max(minScale, fitScale(bounds, shown, padding, maxScale))
  const lone = Object.keys(layout.cardPositions).length === 1
    && Object.keys(layout.listNodePositions).length === 0
  return {
    x: lone
      ? padding - bounds.minX * scale
      : shown.width / 2 - (bounds.minX + bounds.width / 2) * scale,
    y: viewport.height / 2 - (bounds.minY + bounds.height / 2) * scale,
    scale,
  }
}

/** `camera` after a zoom by `factor` about `about` (viewport pixels), the scale clamped. */
export function zoomMasterNodeTreeCamera(
  camera: MasterNodeTreeCameraTarget,
  factor: number,
  about: MasterNodeTreePoint,
  options: Pick<MasterNodeTreeCameraOptions, 'minHandScale' | 'maxHandScale'>,
): MasterNodeTreeCameraTarget {
  const scale = Math.min(options.maxHandScale, Math.max(options.minHandScale, camera.scale * factor))
  if (scale === camera.scale) return camera
  const ratio = scale / camera.scale
  return {
    x: about.x - (about.x - camera.x) * ratio,
    y: about.y - (about.y - camera.y) * ratio,
    scale,
  }
}

/**
 * `camera` moved at its own scale so the box (stage space) sits in the
 * viewport with `margin` round it, clear of `coverRight` pixels a panel lays
 * over the stage's right edge (the side card as an overlay): the canvas
 * following a selection made off the stage. A box already in full view
 * leaves the camera as it is; otherwise the box is centred in what shows.
 */
export function revealMasterNodeTreeBox(
  camera: MasterNodeTreeCameraTarget,
  box: MasterNodeTreePoint & { width: number; height: number },
  viewport: MasterNodeTreeViewport,
  margin: number,
  coverRight = 0,
): MasterNodeTreeCameraTarget {
  const shown = Math.max(1, viewport.width - coverRight)
  const left = box.x * camera.scale + camera.x
  const top = box.y * camera.scale + camera.y
  const inView = left >= margin
    && top >= margin
    && left + box.width * camera.scale <= shown - margin
    && top + box.height * camera.scale <= viewport.height - margin
  if (inView) return camera
  return {
    x: shown / 2 - (box.x + box.width / 2) * camera.scale,
    y: viewport.height / 2 - (box.y + box.height / 2) * camera.scale,
    scale: camera.scale,
  }
}
