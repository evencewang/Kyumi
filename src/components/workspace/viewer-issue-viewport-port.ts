import type { IssuePinSeverityWire, IssueProjectionWire } from '@/features/_shared'
import type { MasterNodeTreePinGeometry } from '@/features/master-node-tree'
import type { LabelOffset } from '@/types'

/** Captured at the start of a viewer action; the host rejects an old scope. */
export interface ViewerPinScope {
  contextKey: string
  operationEpoch: number
  fileVersionId: string
}

export interface ViewerPinIdentity {
  issueId: string
  annotationId: string
}

export type ViewerPinFocusRequest = ViewerPinScope & ViewerPinIdentity & {
  requestId: number
  /** Saved authoritative pin place, even when a list filter hides the pin. */
  geometry: MasterNodeTreePinGeometry
}

export type ViewerViewportPin = ViewerPinIdentity & {
  title: string
  severity: IssuePinSeverityWire | null
  geometry: MasterNodeTreePinGeometry
  labelOffset?: LabelOffset
  issueUpdatedAt: IssueProjectionWire['updated_at']
}

/** G8's read-only drawing leaf. Later gesture callbacks extend this port. */
export interface ViewerIssuePagePort {
  scope: ViewerPinScope
  /** Complete exact-file, status/filter-eligible collection across all pages. */
  pins: readonly ViewerViewportPin[]
  selectedIssueId: string | null
  focusRequest?: ViewerPinFocusRequest | null
}

export interface ViewerIssuePlacement {
  kind: 'new' | 'existing'
  issueId: string | null
  held: MasterNodeTreePinGeometry | null
  severity: IssuePinSeverityWire | null
  title?: string
  instruction: string
  invalidHitMessage?: string | null
}

export interface ViewerIssueMovement extends ViewerPinIdentity {
  kind: 'marker' | 'anchor'
  phase: 'ready' | 'saving' | 'unresolved' | 'failed'
  instruction: string
  invalidHitMessage?: string | null
}

export interface ViewerIssueMovementCapability {
  movement: ViewerIssueMovement | null
  onMarkerCommit(event: ViewerPinScope & ViewerPinIdentity & { labelOffset: LabelOffset }): void
  onAnchorCommit(event: ViewerPinScope & ViewerPinIdentity & { geometry: MasterNodeTreePinGeometry }): void
  onCancelMove(event: ViewerPinScope & ViewerPinIdentity): void
}

export type ViewerIssuePageOnlyPort = ViewerIssuePagePort & {
  placement?: never
  onSelectPin?: never
  onValidHit?: never
  onInvalidHit?: never
  onCancelPlacement?: never
  movement?: never
  onMarkerCommit?: never
  onAnchorCommit?: never
  onCancelMove?: never
}

export interface ViewerIssuePlacementCapabilityPort extends ViewerIssuePagePort {
  /** Present as the capability discriminant; null means currently idle. */
  placement: ViewerIssuePlacement | null

  onSelectPin(event: ViewerPinScope & ViewerPinIdentity): void

  onValidHit(event: ViewerPinScope & {
    issueId: string | null
    annotationId: string | null
    geometry: MasterNodeTreePinGeometry
  }): void

  onInvalidHit(event: ViewerPinScope & {
    issueId: string | null
    annotationId: string | null
  }): void

  onCancelPlacement(event: ViewerPinScope & {
    issueId: string | null
    annotationId: null
  }): void
}

export type ViewerIssuePlacementPort = ViewerIssuePlacementCapabilityPort & {
  movement?: never
  onMarkerCommit?: never
  onAnchorCommit?: never
  onCancelMove?: never
}

export type ViewerIssueMovementPort = ViewerIssuePlacementCapabilityPort
  & ViewerIssueMovementCapability
  & (
    | { placement: null; movement: ViewerIssueMovement | null }
    | { placement: ViewerIssuePlacement; movement: null }
  )

export type ViewerIssuePlacementCapablePort =
  | ViewerIssuePlacementPort
  | ViewerIssueMovementPort

export type ViewerIssueViewportPort =
  | ViewerIssuePageOnlyPort
  | ViewerIssuePlacementPort
  | ViewerIssueMovementPort

export function hasViewerIssuePlacementCapability(
  port: ViewerIssueViewportPort,
): port is ViewerIssuePlacementCapablePort {
  return 'placement' in port
}

export function hasViewerIssueMovementCapability(
  port: ViewerIssueViewportPort,
): port is ViewerIssueMovementPort {
  return 'movement' in port
}
