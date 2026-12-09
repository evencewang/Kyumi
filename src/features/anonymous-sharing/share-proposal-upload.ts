import { SnapshotSharingRuntimeError } from './runtime-client'
import { shareRequest } from './share-api'
import type { ShareProposal, ShareSession } from './share-types'

export async function uploadShareProposalFile(session: ShareSession, proposalId: string, input: {
  file: File; slot: 'model' | 'drawing' | 'related'; replaceFileVersionId: string | null
}): Promise<ShareProposal> {
  const bytes = await input.file.arrayBuffer()
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  const checksum = [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const extension = input.file.name.split('.').at(-1)?.toLowerCase()
  const fileType = input.slot === 'model' ? 'cad' : extension === 'pdf' ? 'pdf' : ['png', 'jpg', 'jpeg', 'webp'].includes(extension ?? '') ? 'image' : 'other'
  const contentType = fileType === 'other' ? 'application/octet-stream' : input.file.type || 'application/octet-stream'
  // UUIDv8 from the complete upload identity: retrying a failed PUT/finalize reuses
  // the reservation instead of permanently occupying the proposal's file slot.
  const identity = JSON.stringify([proposalId, input.slot, input.replaceFileVersionId, input.file.name, fileType, contentType, input.file.size, checksum])
  const idBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))).slice(0, 16)
  idBytes[6] = (idBytes[6]! & 0x0f) | 0x80
  idBytes[8] = (idBytes[8]! & 0x3f) | 0x80
  const idHex = [...idBytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  const clientId = `${idHex.slice(0, 8)}-${idHex.slice(8, 12)}-${idHex.slice(12, 16)}-${idHex.slice(16, 20)}-${idHex.slice(20)}`
  const finalize = (uploadId: string) => shareRequest<ShareProposal>(`/public/snapshot-shares/proposals/${encodeURIComponent(proposalId)}/uploads/${encodeURIComponent(uploadId)}/finalize`, { capability: session.capability })
  let grant: { upload_id: string; signed_upload_url: string; required_headers: Record<string, string> }
  try { grant = await shareRequest<typeof grant>(
    `/public/snapshot-shares/proposals/${encodeURIComponent(proposalId)}/uploads`, {
      capability: session.capability, client_id: clientId, slot: input.slot, file_name: input.file.name,
      file_type: fileType, content_type: contentType, size_bytes: input.file.size,
      checksum_sha256: checksum, ...(input.replaceFileVersionId ? { replace_file_version_id: input.replaceFileVersionId } : {}),
    },
  ) } catch (error) {
    // The previous finalize may have committed before its answer was lost.
    // The backend uses client_id as upload_id; finalize is idempotent.
    if (error instanceof SnapshotSharingRuntimeError && error.code === 'PROPOSAL_UPLOAD_CLOSED') return finalize(clientId)
    throw error
  }
  const headers = new Headers({ 'Content-Type': contentType })
  for (const [name, value] of Object.entries(grant.required_headers)) headers.set(name, value)
  let uploadError: Error | null = null
  try {
    const uploaded = await fetch(grant.signed_upload_url, { method: 'PUT', headers, body: input.file })
    if (!uploaded.ok) uploadError = new Error('The proposed file could not be uploaded. Try again.')
  } catch (error) { uploadError = error instanceof Error ? error : new Error('The proposed file could not be uploaded. Try again.') }
  // A retried non-upsert PUT may report a duplicate after its first attempt
  // reached storage. Seal verifies the reserved size, MIME and SHA-256 before
  // accepting those existing bytes; a missing or different object still fails.
  try { return await finalize(grant.upload_id) }
  catch (error) { throw uploadError ?? error }
}
