import type { WireFileType } from './file-type'

export type PartFileRole = 'model' | 'drawing'
/** What a file in a slot may be: a related file's type is wider (R334). */
export type PartFileType = 'cad' | 'pdf' | 'image'

export interface PartFilePeer {
  role?: PartFileRole
  fileType?: WireFileType
  file_type?: WireFileType
  fileName?: string
  file_name?: string
  fileId?: string
  file_id?: string
  fileVersionId?: string
  file_version_id?: string
}

interface CachedPartMembership {
  id: string
  projectId: string
  members: Array<{ fileId: string }>
}

export function partFileRoleForType(fileType: PartFileType): PartFileRole {
  return fileType === 'cad' ? 'model' : 'drawing'
}

export function partFileRoleLabel(role: PartFileRole): string {
  return role === 'model' ? '3D model' : '2D drawing'
}

function peerRole(peer: PartFilePeer): PartFileRole {
  // Only a model is 'cad'; every other type a slot peer can carry is drawn.
  return peer.role ?? ((peer.fileType ?? peer.file_type) === 'cad' ? 'model' : 'drawing')
}

function peerName(peer: PartFilePeer): string {
  return (peer.fileName ?? peer.file_name ?? '').toLocaleLowerCase()
}

function peerIdentity(peer: PartFilePeer): string {
  return peer.fileId
    ?? peer.file_id
    ?? peer.fileVersionId
    ?? peer.file_version_id
    ?? ''
}

export function orderPartFiles<T extends PartFilePeer>(files: readonly T[]): T[] {
  return [...files].sort((left, right) => {
    const roleOrder = Number(peerRole(left) === 'drawing') - Number(peerRole(right) === 'drawing')
    if (roleOrder !== 0) return roleOrder

    const nameOrder = peerName(left).localeCompare(peerName(right))
    if (nameOrder !== 0) return nameOrder

    return peerIdentity(left).localeCompare(peerIdentity(right))
  })
}

export function firstPartFile<T extends PartFilePeer>(files: readonly T[]): T | null {
  return orderPartFiles(files)[0] ?? null
}

function isCachedPartMembership(value: unknown): value is CachedPartMembership {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<CachedPartMembership>
  return typeof candidate.id === 'string'
    && typeof candidate.projectId === 'string'
    && Array.isArray(candidate.members)
    && candidate.members.every((member) => (
      !!member && typeof member === 'object' && typeof member.fileId === 'string'
    ))
}

export function cachedPartIdsForFile(
  cachedValues: Iterable<unknown>,
  projectId: string,
  fileId: string,
): string[] {
  const ids = new Set<string>()
  for (const data of cachedValues) {
    const candidates = Array.isArray(data) ? data : [data]
    for (const candidate of candidates) {
      if (isCachedPartMembership(candidate)
        && candidate.projectId === projectId
        && candidate.members.some((member) => member.fileId === fileId)) {
        ids.add(candidate.id)
      }
    }
  }
  return [...ids]
}
