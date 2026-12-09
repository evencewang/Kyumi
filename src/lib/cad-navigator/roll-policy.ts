import * as THREE from 'three'

const _side = new THREE.Vector3()
const _candidateRight = new THREE.Vector3()
const _canonicalRight = new THREE.Vector3()
const _normal = new THREE.Vector3()
const _referenceRight = new THREE.Vector3()
const _referenceUp = new THREE.Vector3()
const _worldY = new THREE.Vector3(0, 1, 0)
const _worldZ = new THREE.Vector3(0, 0, 1)

function projectOntoViewPlane(vector: THREE.Vector3, viewDir: THREE.Vector3, out: THREE.Vector3): boolean {
  out.copy(vector).addScaledVector(viewDir, -vector.dot(viewDir))
  if (out.lengthSq() < 1e-10) return false
  out.normalize()
  return true
}

/**
 * Compute a roll-free camera.up for the given view direction.
 *
 * Projects world Y onto the plane perpendicular to viewDir (Gram-Schmidt).
 * At the poles (viewDir ≈ ±Y), world Y is degenerate; falls back to
 * cross(viewDir, worldZ) which keeps the camera from spinning.
 *
 * If referenceUp is provided, the returned vector is kept in the same
 * hemisphere as that reference. This prevents top/bottom pole crossings from
 * flipping the up vector by 180° between adjacent drag frames.
 *
 * Returns a new normalized Vector3. Never mutates the input.
 */
export function rollFreeUp(viewDir: THREE.Vector3, referenceUp?: THREE.Vector3): THREE.Vector3 {
  // Gram-Schmidt: up = worldY - (worldY · viewDir) * viewDir
  const projected = _worldY.clone().addScaledVector(viewDir, -_worldY.dot(viewDir))

  if (projected.lengthSq() < 1e-10) {
    // Degenerate: looking straight along Y. Use cross(viewDir, worldZ).
    _side.crossVectors(viewDir, _worldZ)
    if (_side.lengthSq() < 1e-10) {
      // Extremely unlikely: viewDir is also parallel to Z. Use X.
      _side.set(1, 0, 0)
    }
    _side.normalize()
    const fallback = new THREE.Vector3().crossVectors(_side, viewDir).normalize()
    if (referenceUp && fallback.dot(referenceUp) < 0) fallback.negate()
    return fallback
  }

  projected.normalize()
  if (referenceUp && projected.dot(referenceUp) < 0) projected.negate()
  return projected
}

/**
 * For a fixed view direction, choose the closest of the four 90° in-plane up
 * vectors to the previous camera basis. Used after gizmo face snaps so the
 * selected face stays selected without always forcing the gizmo label-upright
 * orientation.
 */
export function nearestQuarterTurnUp(
  viewDir: THREE.Vector3,
  referenceUp: THREE.Vector3,
  referenceRight?: THREE.Vector3,
): THREE.Vector3 {
  _normal.copy(viewDir).normalize()

  const canonicalUp = rollFreeUp(_normal)
  _canonicalRight.crossVectors(_normal, canonicalUp)
  if (_canonicalRight.lengthSq() < 1e-10) return canonicalUp
  _canonicalRight.normalize()

  const hasReferenceUp = projectOntoViewPlane(referenceUp, _normal, _referenceUp)
  const hasReferenceRight = referenceRight
    ? projectOntoViewPlane(referenceRight, _normal, _referenceRight)
    : false

  if (!hasReferenceUp && !hasReferenceRight) return canonicalUp

  const candidates = [
    canonicalUp,
    _canonicalRight.clone(),
    canonicalUp.clone().negate(),
    _canonicalRight.clone().negate(),
  ]

  let best = candidates[0]
  let bestScore = -Infinity

  for (const candidate of candidates) {
    let score = 0
    if (hasReferenceUp) score += candidate.dot(_referenceUp)
    if (hasReferenceRight) {
      _candidateRight.crossVectors(_normal, candidate).normalize()
      score += _candidateRight.dot(_referenceRight)
    }
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }

  return best.clone()
}

/**
 * Apply roll prevention to a camera in place.
 * Sets camera.up to the roll-free up vector for the current view direction.
 */
export function preventRoll(camera: THREE.Camera, target: THREE.Vector3): void {
  const viewDir = new THREE.Vector3().subVectors(target, camera.position).normalize()
  camera.up.copy(rollFreeUp(viewDir))
}
