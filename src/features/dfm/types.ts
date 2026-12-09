import type { Annotation3dVector } from '@/types'

/**
 * Sidebar / canvas DFM status filter. `active` = everything not resolved;
 * `resolved` = only resolved. (Owned by the dfm slice; the sidebar re-exports it
 * for back-compat with existing imports.)
 */
export type DfmStatusFilter = 'active' | 'resolved'

/** A 2D pin draft position (drawing-percent coordinates). */
export interface Pin2dDraft {
  x: number
  y: number
}

/** A 3D pin draft: the surface hit point + outward normal, in model space. */
export interface Pin3dDraft {
  position: Annotation3dVector
  normal: Annotation3dVector
}
