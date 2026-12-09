// Canvas host shell for the workspace: the 2D drawing host (`Canvas2dHost`).
// Part of the shared kernel; consumed via the @/features/_shared barrel. See
// docs/architecture/workspace-feature-slices.md. The 3D model is the lab
// viewer's (the old GLB `ModelViewer` was removed by card 4.7).
//
// NOTE: the host is heavy - `Canvas2dHost` pulls react-pdf + cad-simple-viewer.
// Its VALUE is NOT re-exported here: that would let the eagerly-imported kernel
// barrel drag those deps in and break code-splitting (and jsdom test isolation).
// Load the component via a leaf import; only its TYPES cross the barrel
// (type-only re-exports are erased at build time):
//   import { Canvas2dHost } from '@/features/_shared/canvas/Canvas2dHost'
export type { Canvas2dHostProps } from './Canvas2dHost'
