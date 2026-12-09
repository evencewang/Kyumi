export { ApproverPicker, type ApproverCandidate } from './ApproverPicker'
// Public API of the workspace shared kernel - the ONLY surface other features
// and the composition root may import from `_shared`. Deep imports into kernel
// internals are forbidden (ESLint-enforced); tests may deep-import.
// See docs/architecture/workspace-feature-slices.md.

export type { WorkspaceTool } from './types'
export { useViewerHistory, type ViewerHistory, type ViewerHistoryCommand } from './use-viewer-history'
export * from './components'
export * from './create-window'
export * from './data'
export * from './events'
export * from './lib'
export * from './project-permissions'
export * from './transport'
export * from './toolbar'
// Canvas: only TYPES cross the barrel. The host component is heavy - Canvas2dHost
// pulls react-pdf + cad-simple-viewer - so it is loaded via a leaf import to keep
// the eagerly-imported barrel free of those deps (code-splitting + jsdom test
// isolation). Component:
//   import { Canvas2dHost } from '@/features/_shared/canvas/Canvas2dHost'
export type { Canvas2dHostProps } from './canvas'
