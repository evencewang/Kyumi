/**
 * The pin a New issue publishes, from the lab's draft (card 5.3; D7 "The record"): the lab's pin as `finalizePin` writes
 * it, in the lab's source frame. `position` and `normal` are required; `labelOffset`, `headOffset3d`, `anchor` and
 * `savedCut` travel as the lab made them; `cameraState` keeps today's shape (position, target, up and zoom when set).
 * No `drawings` on a new pin (7.2 saves strokes on a saved pin). It is the app's model pin geometry plus the lab's keys,
 * so the app's New issue publication sends it as it sends a pin today (`issuePinWireGeometry` passes every key through).
 */
import { pinCameraWire, sendableCalloutId, type PinCameraWire } from '@/features/cad-viewer-pins'
import type { PinDraft, XYZ } from '@kyumi-ai/cad-engine'

export interface CadPinDraftGeometry {
  fileVersionId: string
  position: XYZ
  normal: XYZ
  labelOffset: { x: number; y: number }
  headOffset3d: XYZ | null
  anchor: PinDraft['anchor']
  savedCut: PinDraft['savedCut']
  cameraState?: PinCameraWire
  /**
   * The GD&T callout a Raise issue draft came from (card 5.13, batch-1 R6 13A; the lab's `pindraft.calloutId`, 2.46):
   * sent inside the pin's `position` and kept there by the pin routes (3.11f). Absent on every other draft.
   */
  calloutId?: string
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const point = (value: XYZ | null | undefined): XYZ | null =>
  value && finite(value.x) && finite(value.y) && finite(value.z) ? { x: value.x, y: value.y, z: value.z } : null

/**
 * The geometry for the shown file version, or null when the draft has no usable spot (no position or no normal: the
 * pin command requires both, D7). `calloutId`: the `pindraft` event's own (5.13), kept only in its canonical form.
 */
export function pinGeometryFromDraft(
  draft: PinDraft,
  fileVersionId: string,
  calloutId?: unknown,
): CadPinDraftGeometry | null {
  const position = point(draft.position)
  const normal = point(draft.normal)
  if (!position || !normal) return null
  // The one camera mapping every pin write shares (5.21b): position and target, up and zoom when set, no projection.
  const cameraState = pinCameraWire(draft.cameraState)
  const link = sendableCalloutId(calloutId)
  return {
    fileVersionId,
    position,
    normal,
    labelOffset: draft.labelOffset && finite(draft.labelOffset.x) && finite(draft.labelOffset.y)
      ? { x: draft.labelOffset.x, y: draft.labelOffset.y }
      : { x: 0, y: 0 },
    headOffset3d: point(draft.headOffset3d),
    anchor: draft.anchor,
    savedCut: draft.savedCut ?? null,
    ...(cameraState ? { cameraState } : {}),
    ...(link ? { calloutId: link } : {}),
  }
}
