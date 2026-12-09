import {
  masterNodeTreeTargetHasNoModel,
  type MasterNodeTreeExactFileResolution,
  type MasterNodeTreeProjectFileResolution,
} from '@/features/master-node-tree'
import {
  useAnalyticsSurface,
  workspaceSurface,
  type OpenedFile,
  type WorkspaceLocationKind,
} from '@/features/usage-analytics'

interface ViewerRoute<R> {
  active: boolean
  resolution: R | null | undefined
}

export interface WorkspaceAnalyticsInput {
  projectId: string | undefined
  locationKind: WorkspaceLocationKind
  fileRoute: ViewerRoute<MasterNodeTreeExactFileResolution>
  projectFileRoute: ViewerRoute<MasterNodeTreeProjectFileResolution>
}

/** The file a workspace viewer shows, once it is resolved; none for the no-model view. */
export function workspaceOpenedFile(input: WorkspaceAnalyticsInput): OpenedFile | null {
  if (!input.projectId) return null
  const exact = input.fileRoute.resolution
  if (input.fileRoute.active && exact?.status === 'ready') {
    if (masterNodeTreeTargetHasNoModel(exact.target)) return null
    return { projectId: input.projectId, fileVersionId: exact.target.fileVersionId, view: exact.target.mode }
  }
  const projectFile = input.projectFileRoute.resolution
  if (input.projectFileRoute.active && projectFile?.status === 'ready') {
    return { projectId: input.projectId, fileVersionId: projectFile.target.version.id, view: projectFile.target.mode }
  }
  return null
}

/** The workspace's analytics surface and file opens (add-product-analytics D4), derived from the
 * routes the page already holds. Neutral ground: it reads the master-node-tree routes and feeds
 * the usage-analytics slice, so neither feature imports the other. */
export function useWorkspaceAnalyticsSurface(input: WorkspaceAnalyticsInput): void {
  const opened = workspaceOpenedFile(input)
  useAnalyticsSurface(workspaceSurface(input.locationKind, opened?.view ?? null), opened)
}
