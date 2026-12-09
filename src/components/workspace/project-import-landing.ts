import {
  masterNodeTreeRevisionFileLocation,
  type MasterNodeTreePartAggregate,
} from '@/features/master-node-tree'
import { fetchPartRuntime } from '@/features/parts'
import { serializeWorkspaceLocation } from '@/features/workspace-navigation'

/** How long the landing waits for its one Part read; the transport itself allows 15 s. */
export const PROJECT_IMPORT_LANDING_READ_MS = 5_000

export interface ProjectImportLandingPorts {
  /** Reads the master part. The `parts` read by default; the resolver has no transport of its own. */
  readPart?: (partId: string, signal?: AbortSignal) => Promise<MasterNodeTreePartAggregate>
  /** Ends the wait early; the answer is then the project's address. */
  signal?: AbortSignal
}

/** One read of the master part, given up after five seconds; null when it fails or is given up. */
async function readMasterPart(
  partId: string,
  { readPart = fetchPartRuntime, signal }: ProjectImportLandingPorts,
): Promise<MasterNodeTreePartAggregate | null> {
  if (signal?.aborted) return null
  const controller = new AbortController()
  const end = () => controller.abort()
  const timer = setTimeout(end, PROJECT_IMPORT_LANDING_READ_MS)
  signal?.addEventListener('abort', end, { once: true })
  try {
    // The race ends the wait at five seconds even for a read that does not heed its signal.
    return await Promise.race([
      readPart(partId, controller.signal),
      new Promise<null>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(null), { once: true })
      }),
    ])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', end)
  }
}

/** The model file of the check-in Revision 1 promotes: what a project's import puts there. */
function revisionOneModel(part: MasterNodeTreePartAggregate) {
  const revision = part.nodes.find((node) => node.kind === 'release' && node.revisionNumber === 1)
  const checkin = revision?.checkins.find((candidate) => candidate.id === revision.promotedCheckinId)
  return checkin?.files.find((file) => file.role === 'model' && file.fileDeletedAt === null) ?? null
}

/**
 * Where Create ends (view first, index after): the address of the imported
 * model, which is the model file of the master part's Revision 1, so the
 * person sees the model itself and not the tree one click away from it. The
 * project answer names no imported file version, so the Part is read, once.
 * Every step that fails (no master part, a failed or slow read, no Revision 1,
 * no model file in it) answers the project's own address instead.
 */
export async function resolveProjectImportLanding(
  { projectId, rootPartId }: { projectId: string; rootPartId: string | null },
  ports: ProjectImportLandingPorts = {},
): Promise<string> {
  const projectAddress = `/project/${projectId}`
  if (!rootPartId) return projectAddress
  const part = await readMasterPart(rootPartId, ports)
  const model = part ? revisionOneModel(part) : null
  const location = part && model
    ? masterNodeTreeRevisionFileLocation(part, { fileVersionId: model.fileVersionId, revisionNumber: 1 })
    : null
  return location ? `${projectAddress}?${serializeWorkspaceLocation(location)}` : projectAddress
}
