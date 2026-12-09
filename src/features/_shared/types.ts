// Types shared across workspace feature slices. The kernel is the only
// cross-feature surface - features import these via the @/features/_shared
// barrel, never from each other. See docs/architecture/workspace-feature-slices.md.

/**
 * The active workspace tool (tool-mode). Drives the toolbar selection and which
 * canvas interaction is live. Persisted by `use-workspace-prefs`; the (future)
 * pointer/click-vs-drag arbiter will live under `_shared/interaction`.
 */
export type WorkspaceTool = 'cursor' | 'pan' | 'pin' | 'markup' | 'gdt'
