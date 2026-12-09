import * as THREE from 'three'

import type { ViewId, FaceName, EdgeName, CornerName } from './types'

const _v = new THREE.Vector3()

const S = 1 / Math.sqrt(2)
const T = 1 / Math.sqrt(3)

// Unit direction vectors: where the camera sits, looking toward origin.
// Convention: front = +Z, right = +X, top = +Y.
const FACE_DIRS: Record<FaceName, THREE.Vector3> = {
  front:  new THREE.Vector3(0, 0, 1),
  back:   new THREE.Vector3(0, 0, -1),
  right:  new THREE.Vector3(1, 0, 0),
  left:   new THREE.Vector3(-1, 0, 0),
  top:    new THREE.Vector3(0, 1, 0),
  bottom: new THREE.Vector3(0, -1, 0),
}

const EDGE_DIRS: Record<EdgeName, THREE.Vector3> = {
  'front-top':    new THREE.Vector3(0, S, S),
  'front-bottom': new THREE.Vector3(0, -S, S),
  'front-left':   new THREE.Vector3(-S, 0, S),
  'front-right':  new THREE.Vector3(S, 0, S),
  'back-top':     new THREE.Vector3(0, S, -S),
  'back-bottom':  new THREE.Vector3(0, -S, -S),
  'back-left':    new THREE.Vector3(-S, 0, -S),
  'back-right':   new THREE.Vector3(S, 0, -S),
  'left-top':     new THREE.Vector3(-S, S, 0),
  'left-bottom':  new THREE.Vector3(-S, -S, 0),
  'right-top':    new THREE.Vector3(S, S, 0),
  'right-bottom': new THREE.Vector3(S, -S, 0),
}

const CORNER_DIRS: Record<CornerName, THREE.Vector3> = {
  'front-top-left':     new THREE.Vector3(-T, T, T),
  'front-top-right':    new THREE.Vector3(T, T, T),
  'front-bottom-left':  new THREE.Vector3(-T, -T, T),
  'front-bottom-right': new THREE.Vector3(T, -T, T),
  'back-top-left':      new THREE.Vector3(-T, T, -T),
  'back-top-right':     new THREE.Vector3(T, T, -T),
  'back-bottom-left':   new THREE.Vector3(-T, -T, -T),
  'back-bottom-right':  new THREE.Vector3(T, -T, -T),
}

const ALL_VIEW_DIRS: Record<ViewId, THREE.Vector3> = {
  ...FACE_DIRS,
  ...EDGE_DIRS,
  ...CORNER_DIRS,
}

export interface ViewPreset {
  direction: THREE.Vector3
  up: THREE.Vector3
}

/**
 * Compute a roll-free up vector for a given view direction.
 * For most views, world Y is projected onto the plane perpendicular to the
 * view direction. For top/bottom (view direction ~parallel to Y), we use
 * world -Z / +Z so the front face appears at the bottom/top of screen.
 */
function upForDirection(dir: THREE.Vector3): THREE.Vector3 {
  const worldY = new THREE.Vector3(0, 1, 0)

  if (Math.abs(dir.y) > 0.99) {
    // Looking straight up or down - world Y is degenerate.
    // Top view: camera.up = -Z so front face is at bottom of screen.
    // Bottom view: camera.up = +Z.
    return dir.y > 0
      ? new THREE.Vector3(0, 0, -1)
      : new THREE.Vector3(0, 0, 1)
  }

  // Gram-Schmidt: project worldY onto plane perpendicular to dir.
  const projected = worldY.clone().addScaledVector(dir, -worldY.dot(dir))
  return projected.normalize()
}

export function getViewPreset(viewId: ViewId): ViewPreset {
  const direction = ALL_VIEW_DIRS[viewId]
  if (!direction) throw new Error(`Unknown view ID: ${viewId}`)
  return { direction: direction.clone(), up: upForDirection(direction) }
}

export function getViewDirection(viewId: ViewId): THREE.Vector3 {
  return ALL_VIEW_DIRS[viewId].clone()
}

export function nearestViewDirection(direction: THREE.Vector3): THREE.Vector3 {
  _v.copy(direction).normalize()

  let best = FACE_DIRS.front
  let bestDot = -Infinity

  for (const viewDirection of Object.values(ALL_VIEW_DIRS)) {
    const dot = _v.dot(viewDirection)
    if (dot > bestDot) {
      bestDot = dot
      best = viewDirection
    }
  }

  return best.clone()
}

const FACE_NAMES: FaceName[] = ['front', 'back', 'right', 'left', 'top', 'bottom']

/**
 * Find the face whose canonical direction is closest to the camera's
 * current viewing direction (camera → target, normalized).
 */
export function nearestFace(cameraPosition: THREE.Vector3, target: THREE.Vector3): FaceName {
  _v.subVectors(cameraPosition, target).normalize()

  let best: FaceName = 'front'
  let bestDot = -Infinity

  for (const name of FACE_NAMES) {
    const dot = _v.dot(FACE_DIRS[name])
    if (dot > bestDot) {
      bestDot = dot
      best = name
    }
  }

  return best
}

export function defaultIsoViewId(): ViewId {
  return 'front-top-right'
}

export { FACE_DIRS, ALL_VIEW_DIRS }
