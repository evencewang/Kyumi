// Occurrence kernel (change 4): pure projection + the one path codec.
export {
  ROOT_OCCURRENCE_KEY,
  occurrenceRows,
  occurrenceRowKey,
  parseOccurrencePath,
  serializeOccurrencePath,
} from './lib/occurrences'
export type {
  ProductStructureRead,
  ProductStructureReadOptions,
  ProductStructureReadWithoutRevisions,
  StructureReadPin,
} from './part-runtime-client'
export { productStructureTree } from './lib/product-structure-adapter'
export type { OccurrenceProjectTree } from './lib/product-structure-adapter'
export { rowKeyOf, parentRowKeyOf } from './types'
export type {
  OccurrenceProjectionError,
  OccurrenceProjectionErrorCode,
  OccurrenceRow,
  StructureReadDefinition,
  StructureReadInput,
  StructureReadUsage,
} from './lib/occurrences'

export { usePartFreshness } from './use-part-freshness'
export { ManualPartReuseDialog } from './ManualPartReuseDialog'
export { ManualReuseWorkspaceSurfaces } from './ManualReuseWorkspaceSurfaces'
export { FindAnotherUseDialog } from './FindAnotherUseDialog'
export { ungroupedFiles } from './lib/ungrouped-files'
export {
  fetchPartRuntime,
  fetchProjectPartsRuntime,
  fetchProductStructureRuntime,
  newPartCommandIdentity,
  PartRuntimeError,
} from './part-runtime-client'
export { usePartTool, useProjectParts } from './use-part-tool'
export type { PartTool } from './use-part-tool'
export { useProjectTree } from './use-part-tree'
export type { PartTreeTool } from './use-part-tree'
export { partTreeRowId, partTreeRows } from './lib/tree-rows'
export type { PartTreeRowModel } from './lib/tree-rows'
export { partMenuItems } from './lib/part-menu-items'
export type {
  PartMenuActionId,
  PartMenuEntry,
  PartMenuGate,
  PartMenuGates,
} from './lib/part-menu-items'
export { PartNameDialog } from './PartNameDialog'
export { editPartPlacementRuntime, updateNodeRuntime } from './node-runtime-client'
export { fetchReleaseStructureSnapshotRuntime } from './part-runtime-client'
export type { EditNodeKind, EditNodeTarget } from './PartNameDialog'
export { childCountsByPartId, visibleTreeNodes } from './lib/collapse'
export { partCatalogEntries } from './lib/part-catalog'
export type { PartCatalogEntry } from './lib/part-catalog'
export {
  manualReuseDestinationCandidatesByDefinitionId,
  manualReuseDestinations,
} from './lib/manual-reuse-destination-eligibility'
export type {
  ManualReuseDestinationCandidate,
  ManualReuseDestinationCandidatesByDefinitionId,
} from './lib/manual-reuse-destination-eligibility'
export { occurrenceSiblingGroups } from './lib/occurrence-groups'
export type {
  OccurrenceGroupingState,
  OccurrenceSiblingGroup,
  OccurrenceSiblingGroupProjection,
} from './lib/occurrence-groups'
export { findAnotherUseOptions } from './lib/find-another-use'
export type {
  FindAnotherUseNode,
  FindAnotherUseOption,
  FindAnotherUseProjection,
} from './lib/find-another-use'
export { resolveManualStructureFocus } from './lib/manual-structure-focus'
export type { ManualStructureFocusResolution } from './lib/manual-structure-focus'
export { useManualReuseWorkspaceController } from './use-manual-reuse-workspace-controller'
export type {
  CreatedNodeRegion,
  ManualReuseWorkspaceController,
  ManualReuseWorkspacePermissions,
} from './use-manual-reuse-workspace-controller'
export { PartCatalogDialog } from './PartCatalogDialog'
export {
  buildPlacementLifecycleOperation,
  exactPlacementTargetReason,
  placementLifecycleBlockedReason,
  placementLifecycleRequestKey,
} from './lib/placement-lifecycle'
export type {
  PlacementLifecycleDestination,
  PlacementLifecycleDialogProps,
  PlacementLifecycleRequest,
  PlacementLifecycleTarget,
  PlacementRemoved,
} from './PlacementLifecycleDialog'
export { placementLifecycleRequest } from './lib/placement-lifecycle-request'
export type {
  PlacementLifecycleAction,
  PlacementLifecycleRequestProjection,
} from './lib/placement-lifecycle-request'
export type {
  ManualPartReuseAddContext,
  ManualPartReuseTool,
  ManualStructurePrepareInput,
  ManualStructureOperationSummary,
  PreparedManualStructureOperation,
} from './use-manual-part-reuse'
export type {
  ManualStructureAssemblyImpact,
  ManualStructureFocus,
  ManualStructureFocusKind,
  ManualStructureOperationItem,
  ManualStructureOperationPreview,
  ManualStructureOperationResult,
} from './manual-reuse-runtime-client'
export {
  indexedPartCheckins,
  latestPartCheckin,
  partNodeVisualStatus,
} from './lib/change-state'
export type { PartNodeVisualStatus } from './lib/change-state'
export { derivePartTreeEdges, findPartForFile } from './lib/part-layout'
export type {
  Part,
  PartChangePath,
  PartCheckin,
  PartCheckinFile,
  PartCheckinReviewSummary,
  PartCommandIdentity,
  PartCurrentRelease,
  PartLaneNode,
  PartMember,
  PartKind,
  PartMemberRole,
  PartMembershipCandidate,
  ProjectTree,
  PartNode,
  PartNodeKind,
  PartPinnedChild,
  PartReleaseReason,
  PartRevisionLane,
  PartSummary,
  PartTreeNode,
  PartTreeEdge,
  StructuralApprover,
} from './types'
