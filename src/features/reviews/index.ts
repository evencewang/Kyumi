// Public API of the reviews feature slice - review-session + milestone data
// hooks, the milestone indicator (MilestoneBar), and the Workspace review
// orchestration (useReviewsTool). Other code (incl. non-workspace pages) imports reviews ONLY
// through this barrel. See docs/architecture/workspace-feature-slices.md.
export * from './use-review-sessions'
export * from './use-milestones'
export * from './review-runtime-client'
export * from './MilestoneBar'
export { ReviewCompletionPanel } from './ReviewCompletionPanel'
export { ReviewPackageFilesPanel } from './ReviewPackageFilesPanel'
export { preferredReviewFile } from './lib/review-file-selection'
export { ReviewWorkspaceHeader } from './ReviewWorkspaceHeader'
export { ReviewWorkspaceSidePanel } from './ReviewWorkspaceSidePanel'
export {
  useReviewsTool,
  type UseReviewsToolParams,
  type ReviewCheckinTarget,
  reviewCheckinTargetsFromPart,
} from './use-reviews-tool'
export { useReviewFreshness } from './use-review-freshness'
export { useReviewWorkspaceActions } from './use-review-workspace-actions'
export { selectReviewDfmItems, type SelectReviewDfmItemsInput, type ReviewDfmScope } from './lib/select-review-dfm-items'
export { decisionOutcomeCopy, reviewStatusDotClass } from './lib/review-workspace-presentation'
export {
  reviewReturnOccurrenceOrigin,
  reviewReturnWorkspacePath,
  reviewWorkspacePath,
  type ReviewReturnTarget,
} from './lib/review-navigation'
export { ReviewDrawingSurface } from './ReviewDrawingSurface'
