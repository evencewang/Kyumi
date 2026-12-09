// Public API of the markup feature - the ONLY surface application code may import.
// Everything else (markupCenter, lib/*, the history + geometry hooks) is internal
// to the slice; useMarkupTool drives all of it. Tests reach internals via deep
// paths. See docs/architecture/workspace-feature-slices.md.
export { MarkupOverlay } from './MarkupOverlay'
export { MarkupToolOptions } from './MarkupToolOptions'
export { useMarkupTool } from './use-markup-tool'
export {
  applyMarkupDraftIdentity,
  createMarkupDraft,
  markupDraftHasContent,
  markupDraftKey,
  useHasAnyMarkupDraft,
  useMarkupDraftStore,
  type MarkupDraft,
  type PendingMarkupSubmission,
} from './markup-draft-store'
export {
  DEFAULT_MARKUP_TOOL_PREFS,
  MARKUP_HIGHLIGHTER_PALETTE,
  MARKUP_INK_PALETTE,
  MARKUP_TEXT_SIZES,
  markupToolIdForMode,
  normalizeMarkupToolPrefs,
  resolveMarkupColor,
} from './lib/markup-tools'
export type {
  MarkupColor,
  MarkupEraseBatch,
  MarkupMode,
  MarkupShapeToolPref,
  MarkupStrokeKind,
  MarkupTextTarget,
  MarkupTextToolPref,
  MarkupToolId,
  MarkupToolPref,
  MarkupToolPrefPatch,
  MarkupToolPrefs,
  SavedMarkupDraft,
  Stroke,
} from './types'
