import type { MasterNodeTreeSnapshotTarget } from '../types'

/**
 * The no-model state (PK24 A, 49 13A; design D3, card 4.3b): a revision with a drawing and no 3D model still offers
 * 3D. That view is written as the drawing's target in the 3D mode: no module mounts, the app's empty state takes the
 * stage with "Add a STEP file", and the side card lists the drawing's issues.
 */
export function masterNodeTreeTargetHasNoModel(
  target: Pick<MasterNodeTreeSnapshotTarget, 'mode' | 'fileType'>,
): boolean {
  return target.mode === '3d' && target.fileType !== 'cad'
}

/** The 3D view of a drawing whose revision holds no model. */
export function masterNodeTreeNoModelTarget(target: MasterNodeTreeSnapshotTarget): MasterNodeTreeSnapshotTarget {
  return { ...target, mode: '3d' }
}

/** The drawing the no-model view stands on, in its own 2D mode (its issues, pins and publications are the drawing's). */
export function masterNodeTreeDrawingOfNoModel(target: MasterNodeTreeSnapshotTarget): MasterNodeTreeSnapshotTarget {
  return masterNodeTreeTargetHasNoModel(target) ? { ...target, mode: '2d' } : target
}
