import type { ManualStructureOperationItem } from '../manual-reuse-runtime-client'

export interface PlacementLifecycleTarget {
  partId: string
  partName: string
  partKind: 'part' | 'assembly'
  parentPartId: string
  parentName: string
  usageId: string
  usageRowVersion: number
  /** Exact root-to-row Usage path; never a Part ID or an arbitrary match. */
  occurrencePath: readonly string[]
}

/** Where Move can put a place: the master or a component (R77, R248). */
export interface PlacementLifecycleDestination {
  partId: string
  name: string
  partNumber?: string
  /** The components it sits in, for the row's meta line. */
  parentNames: readonly string[]
  isRoot?: boolean
}

type PlacementRequestBase = {
  disabledReason?: string
  /** The latest tree read no longer holds the place: it went, or sits elsewhere now. */
  missing?: 'gone' | 'moved'
}

/** Move and Remove, the two placement verbs the rail row and the card offer. */
export type PlacementLifecycleRequest =
  | (PlacementRequestBase & {
      kind: 'move-to-assembly'
      target: PlacementLifecycleTarget
      destinations: readonly PlacementLifecycleDestination[]
    })
  | (PlacementRequestBase & {
      kind: 'remove-from-assembly'
      target: PlacementLifecycleTarget
      /** The node's other places, from the read; the preview says whether this is its last. */
      otherPlaces: number
    })

export interface PlacementLifecycleOperationInput {
  title: string
  items: ManualStructureOperationItem[]
  occurrenceContext?: string[]
}

export interface PlacementLifecycleAuthoredInput {
  request: PlacementLifecycleRequest
  destinationPartId: string
}

export function exactPlacementTargetReason(target: PlacementLifecycleTarget) {
  if (target.occurrencePath.length === 0) {
    return 'The master is not placed.'
  }
  if (target.occurrencePath.at(-1) !== target.usageId) {
    return 'That place moved. Refresh and try again.'
  }
  if (!Number.isInteger(target.usageRowVersion) || target.usageRowVersion < 1) {
    return 'That place moved. Refresh and try again.'
  }
  return undefined
}

export function placementLifecycleBlockedReason({
  request,
  destinationPartId,
}: PlacementLifecycleAuthoredInput) {
  if (request.disabledReason) return request.disabledReason
  const targetReason = exactPlacementTargetReason(request.target)
  if (targetReason) return targetReason
  if (request.kind === 'move-to-assembly'
    && (destinationPartId === request.target.parentPartId
      || !request.destinations.some((candidate) => candidate.partId === destinationPartId))) {
    return 'Pick where it goes.'
  }
  return undefined
}

/** One dialog per place: a re-read that moves its row version keeps it open. */
export function placementLifecycleRequestKey(request: PlacementLifecycleRequest) {
  return [request.kind, request.target.usageId, ...request.target.occurrencePath].join(':')
}

export function buildPlacementLifecycleOperation(
  authored: PlacementLifecycleAuthoredInput,
): { input: PlacementLifecycleOperationInput } | { error: string } {
  const { request, destinationPartId } = authored
  const blocked = placementLifecycleBlockedReason({ request, destinationPartId })
  if (blocked) return { error: blocked }

  const occurrenceContext = [...request.target.occurrencePath]
  switch (request.kind) {
    case 'move-to-assembly': {
      const destination = request.destinations.find(
        (candidate) => candidate.partId === destinationPartId,
      )!
      return {
        input: {
          title: `Move ${request.target.partName} to ${destination.name}`,
          items: [{
            kind: 'move',
            usageId: request.target.usageId,
            destinationParentPartId: destination.partId,
            expectedRowVersion: request.target.usageRowVersion,
          }],
          occurrenceContext,
        },
      }
    }
    case 'remove-from-assembly':
      return {
        input: {
          title: `Remove ${request.target.partName} from ${request.target.parentName}`,
          items: [{
            kind: 'remove',
            usageId: request.target.usageId,
            expectedRowVersion: request.target.usageRowVersion,
          }],
          occurrenceContext,
        },
      }
  }
}
