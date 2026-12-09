import type { LabMeasureRequest } from '@kyumi-ai/cad-engine'

/**
 * The warm-up query's request (open-importing-projects design D9): the lab's `references` for face 0 of the
 * converter's first part, in the shape a measure sends. The converter names its parts `/model/solid-{n}` from 1, and
 * an unchanged source keeps its ids (plan §3 A). Any answer will do: the query service loads the bundle's retained
 * pack before it reads the request, which is all the warm-up is for.
 */
const FIRST_PART_ID = '/model/solid-1'

export function warmUpRequest(bundleId: string): LabMeasureRequest {
  return {
    contractVersion: 1,
    bundleId,
    generation: bundleId,
    operation: 'references',
    entities: [{ generation: bundleId, partId: FIRST_PART_ID, kind: 'face', index: 0 }],
  }
}
