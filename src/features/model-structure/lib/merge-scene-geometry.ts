// Pure three.js helper (no React, unit-tested) that collapses every mesh primitive
// of a loaded GLB scene into ONE BufferGeometry ready for GPU instancing.
//
// Why merging is lossless for OUR GLBs — both producers are backend-owned:
// display GLBs come from OCC's RWGltf_CafWriter, which splits a part into one
// primitive per XCAF color and encodes that color as the material's
// baseColorFactor (other PBR params are writer defaults, uniform across the
// part); proxy GLBs come from trimesh decimation and are a single primitive with
// the part color pre-baked as COLOR_0 vertex colors. Baking each display
// primitive's material color into a vertex-color attribute therefore preserves
// appearance exactly — the shader computes material.color × vertexColor ×
// instanceColor, so a WHITE base material keeps the product unchanged — while
// collapsing a part to one draw call, one frustum-cull pass, and one geometry
// the interaction LOD can swap atomically.

import * as THREE from 'three'
import { deinterleaveGeometry, mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

/** The fixed attribute set that survives the merge. Untextured CAD geometry needs
 * nothing else, and a FIXED set is what makes mergeGeometries infallible here —
 * it returns null when primitives disagree on attribute names. */
const MERGE_ATTRIBUTES = ['position', 'normal', 'color']

export interface MergedSceneGeometry {
  geometry: THREE.BufferGeometry
  /** First primitive's material — a TEMPLATE the caller may clone for PBR params
   * (roughness/metalness/side). Its color is already baked into the geometry. */
  templateMaterial: THREE.Material
}

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

/** Rebuild the geometry's color attribute as uint8-normalized RGB =
 * existingVertexColor (or white) × materialColor, in the working (linear) space —
 * the exact product the shader would have computed from the un-merged primitive.
 * Colors are flat per primitive, so 8-bit quantization is invisible. */
function bakeVertexColors(geometry: THREE.BufferGeometry, materialColor: THREE.Color | null): void {
  const vertexCount = geometry.getAttribute('position').count
  const existing = geometry.getAttribute('color')
  const r = materialColor ? materialColor.r : 1
  const g = materialColor ? materialColor.g : 1
  const b = materialColor ? materialColor.b : 1
  const baked = new Uint8Array(vertexCount * 3)
  for (let i = 0; i < vertexCount; i++) {
    // getX/getY/getZ denormalize uint8 COLOR_0 to 0..1 floats.
    baked[i * 3] = Math.round(clamp01((existing ? existing.getX(i) : 1) * r) * 255)
    baked[i * 3 + 1] = Math.round(clamp01((existing ? existing.getY(i) : 1) * g) * 255)
    baked[i * 3 + 2] = Math.round(clamp01((existing ? existing.getZ(i) : 1) * b) * 255)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(baked, 3, true))
}

/** Normalize one cloned primitive to the fixed merge contract: de-interleaved,
 * normal present, color baked, every other attribute (uv, tangent, …) dropped,
 * no morph targets. */
function normalizeForMerge(
  geometry: THREE.BufferGeometry,
  material: THREE.Material | THREE.Material[],
): THREE.BufferGeometry {
  deinterleaveGeometry(geometry)
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
  const single = Array.isArray(material) ? material[0] : material
  const color = (single as THREE.Material & { color?: unknown }).color
  bakeVertexColors(geometry, color instanceof THREE.Color ? color : null)
  for (const name of Object.keys(geometry.attributes)) {
    if (!MERGE_ATTRIBUTES.includes(name)) geometry.deleteAttribute(name)
  }
  geometry.morphAttributes = {}
  geometry.morphTargetsRelative = false
  return geometry
}

/** Collapse a GLB scene into one instancing-ready BufferGeometry (world transforms
 * baked, colors baked as vertex colors). Returns null when the scene has no mesh
 * primitives or — defensively; our exporters can't produce this — the merge fails. */
export function mergeSceneGeometry(scene: THREE.Object3D): MergedSceneGeometry | null {
  scene.updateMatrixWorld(true)
  const primitives: THREE.BufferGeometry[] = []
  let templateMaterial: THREE.Material | null = null
  scene.traverse((child) => {
    if (!(child as THREE.Mesh).isMesh) return
    const source = child as THREE.Mesh
    const clone = source.geometry.clone()
    clone.applyMatrix4(source.matrixWorld)
    primitives.push(normalizeForMerge(clone, source.material))
    if (!templateMaterial) {
      templateMaterial = Array.isArray(source.material) ? source.material[0] : source.material
    }
  })
  if (primitives.length === 0 || templateMaterial === null) return null
  if (primitives.length === 1) return { geometry: primitives[0], templateMaterial }

  // mergeGeometries requires uniform indexed-ness; expand the indexed ones only
  // in the (exporter-impossible) mixed case.
  const hasIndexed = primitives.some((primitive) => primitive.index !== null)
  const hasUnindexed = primitives.some((primitive) => primitive.index === null)
  const uniform =
    hasIndexed && hasUnindexed
      ? primitives.map((primitive) => (primitive.index !== null ? primitive.toNonIndexed() : primitive))
      : primitives

  const merged = mergeGeometries(uniform, false)
  return merged ? { geometry: merged, templateMaterial } : null
}
