// The single write path from isolation state onto the per-instance GPU channels
// (visibility / opacity) and the per-mesh material flags. Pure and structurally
// typed (InstancedMesh2 satisfies ReflectableMesh) so it unit-tests with fakes.
// The viewer's reflect + style effects are the only production callers — they run
// on state change, never per frame.
//
// Two write paths with one owner each:
//  - reflectSelection: per-instance visibility/opacity on the BASE mesh and
//    per-instance visibility on the selected OVERLAY twin (see ModelStructureViewer —
//    the overlay is drawn in a second pass over a cleared depth buffer so a
//    highlighted part can never be occluded, let alone depth-killed, by the
//    dimmed set in front of it).
//  - applyIsolationStyle: every material-level flag (transparent / alphaHash /
//    depthWrite), per-mesh instance sorting, and the overlay's object visibility.
//    Split out of reflectSelection because the dim style depends on camera
//    motion, not on what is selected — the style flips on orbit start/end
//    without rewriting a single instance channel.

import type { AssemblyIsolationMode } from '../model-structure-selection-store'
import type { InstanceId } from '../types'

/** Reveal mode: non-subtree instances stay visible but recede. */
export const REVEAL_DIM_OPACITY = 0.15

/** How the dimmed (non-selected) set renders in reveal mode.
 *
 * - 'blended' (what the viewer uses, in motion and at rest): classic sorted
 *   alpha blending — smooth glass. depthWrite is OFF: a blended surface that
 *   writes depth z-kills every translucent surface (and any highlighted part)
 *   behind it, which was exactly the angle-dependent dropout this file exists
 *   to prevent. With depth writes off nothing can be DISCARDED — the only
 *   order-dependence left is the blend accumulation itself, and at the 0.15
 *   dim alpha a swapped layer order shifts a stacked pixel by less than a
 *   quantization step, so mid-orbit order flips are not visible.
 * - 'hashed' (kept as an escape hatch, not used by the viewer): alphaHash
 *   screen-door transparency. Fully order-independent — the material stays in
 *   the OPAQUE render list and per-instance opacity rides diffuseColor.a into
 *   three's stock alphahash threshold — but a 0.15 dim renders as a sparse
 *   stipple that reads as grain/"dust" while the camera moves (user-rejected
 *   as the motion style). Reach for it only if a scene ever shows visible
 *   blend-order artifacts that outweigh the grain.
 */
export type RevealDimStyle = 'blended' | 'hashed'

export interface ReflectableMaterial {
  transparent: boolean
  alphaHash: boolean
  depthWrite: boolean
  needsUpdate: boolean
}

export interface ReflectableMesh {
  sortObjects: boolean
  material: ReflectableMaterial | ReflectableMaterial[]
  setVisibilityAt(id: number, visible: boolean): void
  setOpacityAt(id: number, opacity: number): void
}

/** The selected-overlay twin only needs object + per-instance visibility; its
 * material never changes (opaque, depth-tested against the cleared buffer). */
export interface ReflectableOverlay {
  visible: boolean
  setVisibilityAt(id: number, visible: boolean): void
}

export interface ReflectEntry {
  imesh: ReflectableMesh
  overlay: ReflectableOverlay
  /** Local slot i holds instanceIds[i] — manifest order (see ModelStructureMaps). */
  instanceIds: readonly InstanceId[]
}

/** What the previous reflectSelection call applied — the caller must only hand it
 * back for the SAME entries it was recorded against (fresh meshes need the full
 * pass to establish their state). */
export interface ReflectedSelection {
  mode: AssemblyIsolationMode
  selected: ReadonlySet<InstanceId>
}

function writeInstanceState(
  entry: ReflectEntry,
  localIndex: number,
  mode: AssemblyIsolationMode,
  isSelected: boolean,
): void {
  let baseVisible = true
  let opacity = 1
  let onOverlay = false
  switch (mode) {
    case 'reveal':
      // Selected instances move wholesale to the overlay pass; drawing them in
      // the base too would double-shade them through the dimmed transparency.
      onOverlay = isSelected
      baseVisible = !isSelected
      opacity = isSelected ? 1 : REVEAL_DIM_OPACITY
      break
    case 'exclusive':
      baseVisible = isSelected
      break
    default:
      break
    // A future `mode: 'diff'` is one more case here: read the store's
    // `decoration` and set per-instance color by ChangeType — same write path,
    // same channels.
  }
  entry.imesh.setVisibilityAt(localIndex, baseVisible)
  entry.imesh.setOpacityAt(localIndex, opacity)
  entry.overlay.setVisibilityAt(localIndex, onOverlay)
}

function symmetricDifference(
  a: ReadonlySet<InstanceId>,
  b: ReadonlySet<InstanceId>,
): Set<InstanceId> {
  const out = new Set<InstanceId>()
  for (const id of a) if (!b.has(id)) out.add(id)
  for (const id of b) if (!a.has(id)) out.add(id)
  return out
}

/** Applies the store's isolation state to the per-instance channels. When
 * `previous` describes what these same entries already show and the mode is
 * unchanged, only the instances whose state actually changed
 * (previously-selected ∪ newly-selected) are rewritten — the per-instance
 * textures upload partially by row, so an isolation click costs the touched
 * subtree, not the whole scene. Mode changes (and first writes) take the full
 * pass. Material flags live in applyIsolationStyle, not here. */
export function reflectSelection(
  entries: readonly ReflectEntry[],
  mode: AssemblyIsolationMode,
  selected: ReadonlySet<InstanceId>,
  previous: ReflectedSelection | null,
): void {
  if (previous && previous.mode === mode) {
    if (mode === 'default') return
    const changed = symmetricDifference(previous.selected, selected)
    if (changed.size === 0) return
    for (const entry of entries) {
      entry.instanceIds.forEach((instanceId, localIndex) => {
        if (changed.has(instanceId)) {
          writeInstanceState(entry, localIndex, mode, selected.has(instanceId))
        }
      })
    }
    return
  }

  for (const entry of entries) {
    entry.instanceIds.forEach((instanceId, localIndex) => {
      writeInstanceState(entry, localIndex, mode, selected.has(instanceId))
    })
  }
}

/** Applies the material-level rendering style for the current mode + dim style.
 * Idempotent and cheap (flag writes; needsUpdate — a program rebuild — only when
 * a define-affecting flag actually flipped), so the caller may run it on every
 * mode or interaction change without diffing.
 *
 * Reveal is the only mode with a non-opaque base; the two dim styles trade
 * sorted smoothness at rest for order-independence in motion (see
 * RevealDimStyle). Both keep the material's own opacity at 1 — the per-instance
 * opacity channel carries the dim. */
export function applyIsolationStyle(
  entries: readonly ReflectEntry[],
  mode: AssemblyIsolationMode,
  dimStyle: RevealDimStyle,
): void {
  const reveal = mode === 'reveal'
  const blended = reveal && dimStyle === 'blended'
  const hashed = reveal && dimStyle === 'hashed'
  for (const entry of entries) {
    // Per-instance depth sorting only helps the blended pass; alphaHash and the
    // opaque modes are order-independent, so skip the per-frame CPU sort there.
    entry.imesh.sortObjects = blended
    entry.overlay.visible = reveal
    const materials = Array.isArray(entry.imesh.material)
      ? entry.imesh.material
      : [entry.imesh.material]
    for (const material of materials) {
      const programChange = material.transparent !== blended || material.alphaHash !== hashed
      material.transparent = blended
      material.alphaHash = hashed
      // Never write depth from the blended pass: transparent-with-depthWrite is
      // what discarded (not blended) everything behind the frontmost glass and
      // made parts vanish as the sort order flipped with the camera.
      material.depthWrite = !blended
      if (programChange) material.needsUpdate = true
    }
  }
}
