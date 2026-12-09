// Public API of the `viewport` slice - view mode (2D/3D) and 2D zoom/pan +
// gestures. Import viewport code only through this barrel. The 3D camera
// belongs to the lab viewer (card 4.7 removed the old GLB viewer's scene refs
// and fly-to).
//
// Why some viewport-adjacent hooks intentionally stay in `@/hooks`:
//   - `use-drawing-gestures` is also imported by the `files` slice (VersionCompare);
//     moving it here would force a `files → viewport` dependency.
// `useViewportTool` imports it from `@/hooks`.
export { useViewportTool, type UseViewportToolParams, type ViewMode } from './use-viewport-tool'
