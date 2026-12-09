// Public API of the `processing` slice - the workspace's backend artifact/job
// status + which file version is displayed (the "surface"). Import processing
// code only through this barrel; deep imports into internals are ESLint-forbidden.
//
// Why the processing *data* hooks stay in `@/hooks` (not moved here):
// `use-processing-artifacts`, `use-project-artifact-status`, `use-processing-kickoff`,
// and the rehydrate hooks are also consumed by TracingHero,
// NewProjectSetup, and ReviewWorkspace - moving them would force cross-feature/page
// imports. `useProcessingSurface` imports them from `@/hooks`.
// See docs/architecture/workspace-feature-slices.md.

export {
  useProcessingSurface,
  type UseProcessingSurfaceParams,
} from './use-processing-surface'

export { useVersionDisplayState } from './use-version-display-state'
export { useVersionComparisonArtifacts } from './use-version-comparison-artifacts'

export {
  startProcessingForFileVersion,
  useProcessingKickoff,
  type ProcessingKickoffFileType,
  type ProcessingKickoffInput,
  type ProcessingKickoffPorts,
} from './use-processing-kickoff'
export {
  useAllProjectsProcessingStatus,
  useFileVersionProcessingStatuses,
  useInFlightJob,
  useProcessingArtifacts,
  useProjectArtifactStatus,
  type ProjectProcessingStatus,
} from './use-processing-queries'
export { useDrawingRehydrate } from './use-drawing-rehydrate'
export { useStepModelRehydrate } from './use-step-model-rehydrate'

export {
  enqueueDurableProcessing,
  getDurableAllProjectSummaries,
  getDurableFileVersionStatuses,
  getDurableProcessingArtifacts,
  getDurableProcessingJob,
  getDurableProjectSummary,
  ProcessingRuntimeError,
  type ProcessingFileVersionStatus,
  type ProcessingJobSummary,
  type ProcessingSummary,
} from './processing-runtime-client'

// Pure status-resolution rules (the precedence ladder) - exported for direct
// unit testing and for any consumer that needs to resolve a status off-render.
export {
  getPreferredVersionArtifactUrl,
  resolveDrawingStatus,
  resolvePinnedSurfaceVersionId,
  resolveStepStatus,
  resolveStepVersionId,
} from './lib/processing-status'
