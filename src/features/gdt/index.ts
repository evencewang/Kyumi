// Public API of the GD&T feature slice - the GD&T placement *tool* (state,
// handlers, toolbar segment, placement overlay). The shared GD&T *rendering*
// primitives (GdtCallout, FeatureControlFrame, symbols) stay in @/components/gdt
// until the dfm slice relocates them - they are consumed by the dfm items map,
// the 3D DfmPinsOverlay, and the read-only pages, not just by this slice.
// See docs/architecture/workspace-feature-slices.md.
export { useGdtTool, type UseGdtToolParams } from './use-gdt-tool'
export { GdtComposerPicker, type GdtComposerPickerProps } from './GdtComposerPicker'
export { GdtSymbolPicker } from './GdtSymbolPicker'
export { GdtPlacementOverlay, type GdtPlacementOverlayProps } from './GdtPlacementOverlay'
