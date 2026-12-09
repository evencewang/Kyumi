import type { AnalyticsSurface } from '@/lib/analytics'

/** The workspace's location kinds (`@/features/workspace-navigation`), restated so this slice
 * imports no other feature. */
export type WorkspaceLocationKind =
  | 'parts'
  | 'part'
  | 'node'
  | 'snapshot'
  | 'file'
  | 'project-file'
  | 'project-comments'

/** Where workspace time is spent (add-product-analytics D4): the product tree and its part
 * pages, a viewer by the view it shows, or the project's comments. A viewer still resolving
 * counts as `other` until its view is known. */
export function workspaceSurface(
  kind: WorkspaceLocationKind | null,
  viewerMode: '2d' | '3d' | null,
): AnalyticsSurface {
  switch (kind) {
    case 'parts':
    case 'part':
    case 'node':
    case 'snapshot':
      return 'tree'
    case 'file':
    case 'project-file':
      return viewerMode === '3d' ? 'viewer_3d' : viewerMode === '2d' ? 'viewer_2d' : 'other'
    case 'project-comments':
      return 'comments'
    default:
      return 'other'
  }
}
