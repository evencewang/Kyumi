// Public API of the `dfm` feature slice (DFM pins/comments on the 2D drawing;
// DFM left 3D screens with card 4.7, 21.9B).
// The ONLY entry point other code may import. Deep imports into slice internals
// are ESLint-forbidden. See docs/architecture/workspace-feature-slices.md.

export {
  fileTypeForVersion,
  matchesDfmStatusFilter,
  filterDfmItemsByStatus,
  selectActiveFileDfmItems,
  selectDrawingDfmItems,
  selectModelDfmItems,
  computeNextDisplayPinNumber,
  splitCompareDfmItems,
  pendingPinMatchesSnapshotScope,
  selectProjectPendingPins,
  selectActiveVersionPendingPins,
} from './lib/dfm-scope'
export type { SnapshotDfmScope } from './lib/dfm-scope'

export type { DfmStatusFilter, Pin2dDraft, Pin3dDraft } from './types'

// Orchestration hook - the slice's state/derived/handlers/effects.
export { useDfmTool, type UseDfmToolParams } from './use-dfm-tool'
export * from './use-annotations'
export * from './use-dfm-items'
export * from './use-thread-messages'
export { collaborationProjectionToDfmItems } from './collaboration-projection'
export { useCollaborationFreshness } from './use-collaboration-freshness'
export { useProjectCommentTargets } from './use-project-comment-targets'
export {
  useDfmComposerDraftStore,
  useHasAnyDfmComposerDraft,
  createDfmComposerDraft,
  dfmComposerDraftKey,
  dfmComposerDraftHasContent,
  type DfmComposerDraft,
} from './dfm-composer-draft-store'
export {
  useDfmReplyDraftStore,
  useHasAnyDfmReplyDraft,
  dfmReplyDraftKey,
  dfmReplyDraftHasContent,
  type DfmReplyDraft,
  type DfmReplyDraftIdentity,
} from './dfm-reply-draft-store'
export { applyDfmDraftIdentity } from './draft-lifetime'
export {
  usePendingDfmPinDraftStore,
  useHasPendingDfmPinDraft,
  type PendingDfmPin,
  type PendingDfmPinCreatedResult,
} from './pending-pin-draft-store'

// Components
export { DfmItemCommentPopover } from './DfmItemCommentPopover'
export { PinCreationForm, type PinCreationFormValues } from './PinCreationForm'
export { createPinCreationFormValues } from './lib/pin-creation-form'
export { PlacementBanner } from './PlacementBanner'
export { ReviewFeedbackPanel } from './ReviewFeedbackPanel'
export { ThreadMessageRow } from './ThreadMessageRow'
export { ThreadComposer } from './ThreadComposer'
