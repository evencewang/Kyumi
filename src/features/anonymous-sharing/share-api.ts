import { createCommandTransport, createSupabaseTransportAuthPort, type CommandTransport, type TransportMethod } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import { SnapshotSharingRuntimeError } from './runtime-client'
import type { AcceptedProjectShare, ShareEntry, ShareLink, ShareProposal, ShareSession, ShareSettings, ShareTarget, SharedComment, SharedIssue, SharedSnapshot } from './share-types'

export function shareTransport(organizationIndependent = false): CommandTransport {
  const auth = createSupabaseTransportAuthPort()
  // Public share endpoints derive organization scope from the capability while
  // still validating the signed-in bearer identity when one is present.
  return createCommandTransport({ baseUrl: getBackendApiBaseUrl(), auth: organizationIndependent ? { getAccessToken: auth.getAccessToken } : auth })
}

export async function shareRequest<T>(path: string, body?: unknown, options: {
  method?: TransportMethod; signal?: AbortSignal; transport?: CommandTransport
} = {}): Promise<T> {
  const response = await (options.transport ?? shareTransport(path.startsWith('/public/snapshot-shares/'))).request<T>({
    path, method: options.method ?? 'POST', body, signal: options.signal,
    auth: path.startsWith('/public/') && !path.startsWith('/public/snapshot-shares/proposals') && path !== '/public/snapshot-shares/accept' ? 'optional' : 'required',
  })
  if (!response.ok) throw new SnapshotSharingRuntimeError(response.message, response.code, response.certainty)
  return response.data
}

export const readShareEntry = (capability: string, signal?: AbortSignal) => shareRequest<ShareEntry>(
  '/public/snapshot-shares/entry', { capability }, { signal },
)
export const acceptProjectShare = (capability: string) => shareRequest<AcceptedProjectShare>(
  '/public/snapshot-shares/accept', { capability },
)

export function createShareLink(projectId: string, target: ShareTarget, settings: ShareSettings) {
  return shareRequest<ShareLink>(`/projects/${encodeURIComponent(projectId)}/share-links`, {
    ...settings, part_id: target.partId, occurrence_path: target.occurrencePath, structure_mode: target.structureMode,
    ...(target.contextRootPartId ? { context_root_part_id: target.contextRootPartId, context_release_node_id: target.contextReleaseNodeId } : {}),
    ...(target.draftId ? { draft_id: target.draftId } : { release_node_id: target.releaseNodeId }),
  })
}
export const listShareLinks = (projectId: string, signal?: AbortSignal) => shareRequest<{ links: ShareLink[] }>(
  `/projects/${encodeURIComponent(projectId)}/share-links`, undefined, { method: 'GET', signal },
)
export const updateShareLink = (projectId: string, id: string, settings: Partial<ShareSettings>) => {
  const changes = { ...settings }
  delete changes.access_mode
  return shareRequest<ShareLink>(`/projects/${encodeURIComponent(projectId)}/share-links/${encodeURIComponent(id)}`, changes, { method: 'PATCH' })
}
export const revokeShareLink = (projectId: string, id: string) => shareRequest<ShareLink>(
  `/projects/${encodeURIComponent(projectId)}/share-links/${encodeURIComponent(id)}/revoke`, {},
)
export const readSharedSnapshot = (session: ShareSession, signal?: AbortSignal) => shareRequest<SharedSnapshot>(
  '/public/snapshot-shares/resolve', session, { signal },
)
export const readSharedCadBundle = (session: ShareSession, fileVersionId: string, signal?: AbortSignal) => shareRequest<unknown>(
  '/public/snapshot-shares/cad-bundle', { ...session, file_version_id: fileVersionId }, { signal },
)
export const readSharedResource = (session: ShareSession, fileVersionId: string, kind: string, signal?: AbortSignal, pageNumber?: number) => shareRequest<{
  url: string; mime_type: string; file_version_id: string; resource_kind: string; expires_at: string; page_number?: number | null; page_count?: number | null
}>('/public/snapshot-shares/resource', { ...session, file_version_id: fileVersionId, resource_kind: kind, ...(pageNumber === undefined ? {} : { page_number: pageNumber }) }, { signal })
export const requestShareVerification = (session: ShareSession, email: string, display_name: string) => shareRequest<{
  challenge_id: string; expires_at: string
}>('/public/snapshot-shares/verify-email/request', { ...session, email, display_name })
export const confirmShareVerification = (session: ShareSession, challenge_id: string, code: string) => shareRequest<{
  visitor_token: string; expires_at: string
}>('/public/snapshot-shares/verify-email/confirm', { ...session, challenge_id, code })
export const commentOnSharedIssue = (session: ShareSession, id: string, body: string) => shareRequest<SharedComment>(
  `/public/snapshot-shares/issues/${encodeURIComponent(id)}/comments`, { ...session, body },
)
export const createSharedIssue = (session: ShareSession, input: { occurrence_id: string; title: string; body: string; kind: string }) => shareRequest<SharedIssue>(
  '/public/snapshot-shares/issues', { ...session, ...input },
)
export const listShareProposals = (session: ShareSession, signal?: AbortSignal) => shareRequest<{ proposals: ShareProposal[] }>(
  '/public/snapshot-shares/proposals/list', { capability: session.capability }, { signal },
)
export const createShareProposal = (session: ShareSession, input: { client_id: string; name?: string; description?: string }) => shareRequest<ShareProposal>(
  '/public/snapshot-shares/proposals', { capability: session.capability, ...input },
)
export const submitShareProposal = (session: ShareSession, id: string) => shareRequest<ShareProposal>(
  `/public/snapshot-shares/proposals/${encodeURIComponent(id)}/submit`, { capability: session.capability },
)
export const listMemberShareProposals = (partId: string, signal?: AbortSignal) => shareRequest<{ proposals: ShareProposal[] }>(
  `/parts/${encodeURIComponent(partId)}/share-proposals`, undefined, { method: 'GET', signal },
)
export const reviewShareProposal = (id: string, decision: 'accept' | 'reject', approve_metadata: boolean) => shareRequest<ShareProposal>(
  `/share-proposals/${encodeURIComponent(id)}/review`, { decision, approve_metadata },
)
export const downloadProposedFile = (proposalId: string, uploadId: string) => shareRequest<{ url: string; file_name: string }>(
  `/share-proposals/${encodeURIComponent(proposalId)}/uploads/${encodeURIComponent(uploadId)}/download`, undefined, { method: 'GET' },
)

export const createSharedPin = (session: ShareSession, input: { client_id: string; occurrence_id: string; file_version_id: string; title: string; body: string; kind: string; severity: 'crit' | 'maj' | 'min'; position: Record<string, unknown> }) => shareRequest<SharedIssue>(
  '/public/snapshot-shares/pins', { ...session, ...input },
)
