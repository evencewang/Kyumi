export type SnapshotResourceKind = 'source' | 'display' | 'proxy' | 'thumbnail'

export interface PublicSnapshotFile {
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: string
  role: string
  mimeType: string
  processingStatus: string
  availableResources: SnapshotResourceKind[]
}

export interface PublicSnapshot {
  project: { id: string; name: string }
  part: { id: string; name: string }
  node: { id: string; kind: string; label: string; state: string | null }
  checkin: { id: string; seq: number; note: string; tags: string[]; checkedInAt: string }
  files: PublicSnapshotFile[]
  expiresAt: string
}

export interface PublicSnapshotResource {
  fileVersionId: string
  resourceKind: SnapshotResourceKind
  url: string
  expiresAt: string
  mimeType: string
}
