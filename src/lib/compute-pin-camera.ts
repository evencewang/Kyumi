import * as THREE from 'three'

import { ALL_VIEW_DIRS } from '@/lib/cad-navigator/view-presets'
import type { ViewId } from '@/lib/cad-navigator'

export interface PinCameraResult {
  viewId: ViewId
  position: THREE.Vector3
  target: THREE.Vector3
}

const _raycaster = new THREE.Raycaster()
const _direction = new THREE.Vector3()

/**
 * Test whether `point` is visible from `cameraPos` through `scene`.
 * Returns true when no geometry occludes the line of sight (or the first
 * intersection is within a scale-relative tolerance of the point).
 *
 * `tolerance` should be derived from model size so the check works for
 * both tiny watch parts and large panels.
 */
function isPointVisible(
  cameraPos: THREE.Vector3,
  point: THREE.Vector3,
  scene: THREE.Object3D,
  tolerance: number,
): boolean {
  _direction.subVectors(point, cameraPos).normalize()
  _raycaster.set(cameraPos, _direction)
  _raycaster.far = cameraPos.distanceTo(point) + tolerance

  const hits = _raycaster.intersectObject(scene, true)
  if (hits.length === 0) return true

  const distToPin = cameraPos.distanceTo(point)
  return hits[0].distance >= distToPin - tolerance
}

/**
 * Compute the best camera position to clearly view a pin on a 3D model.
 *
 * Camera looks at the pin (pin centered in viewport). Candidate camera
 * directions are constrained to the 26 canonical gizmo views (6 faces,
 * 12 edges, 8 corners), then ranked by raycast visibility and alignment
 * to a preferred direction derived from the pin normal.
 */
export function computePinCamera(
  pinPosition: THREE.Vector3,
  pinNormal: THREE.Vector3,
  modelCenter: THREE.Vector3,
  modelSize: THREE.Vector3,
  distance: number,
  scene: THREE.Object3D,
): PinCameraResult {
  const target = pinPosition.clone()

  const maxDim = Math.max(modelSize.x, modelSize.y, modelSize.z)
  const tolerance = Math.max(1e-6, maxDim * 1e-4)

  const safeNormal = pinNormal.lengthSq() > 1e-8
    ? pinNormal.clone().normalize()
    : new THREE.Vector3(0, 0, 1)

  // Blend normal (70%) with center-to-pin (30%) to avoid looking straight
  // into concavities while keeping the pin's surface clearly visible.
  const centerToPin = new THREE.Vector3().subVectors(pinPosition, modelCenter)
  const ctpLength = centerToPin.length()

  let primaryDir: THREE.Vector3

  if (ctpLength < maxDim * 0.05) {
    primaryDir = safeNormal
  } else {
    centerToPin.normalize()
    primaryDir = new THREE.Vector3()
      .addScaledVector(safeNormal, 0.7)
      .addScaledVector(centerToPin, 0.3)
      .normalize()
  }

  let bestVisible: PinCameraResult | null = null
  let bestVisibleDot = -Infinity
  let bestFallback: PinCameraResult | null = null
  let bestFallbackDot = -Infinity

  for (const [viewId, viewDirection] of Object.entries(ALL_VIEW_DIRS) as [ViewId, THREE.Vector3][]) {
    const dir = viewDirection.clone().normalize()
    const pos = new THREE.Vector3().copy(pinPosition).addScaledVector(dir, distance)
    const dot = dir.dot(primaryDir)

    if (dot > bestFallbackDot) {
      bestFallbackDot = dot
      bestFallback = { viewId, position: pos, target }
    }

    if (!isPointVisible(pos, pinPosition, scene, tolerance)) continue

    if (dot > bestVisibleDot) {
      bestVisibleDot = dot
      bestVisible = { viewId, position: pos, target }
    }
  }

  return bestVisible ?? bestFallback ?? {
    viewId: 'front',
    position: new THREE.Vector3().copy(pinPosition).addScaledVector(new THREE.Vector3(0, 0, 1), distance),
    target,
  }
}
