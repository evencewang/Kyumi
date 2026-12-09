import * as THREE from 'three'

import type { Annotation3dVector } from '@/types'

export function toAnnotationVector(vector: THREE.Vector3): Annotation3dVector {
  return { x: vector.x, y: vector.y, z: vector.z }
}
