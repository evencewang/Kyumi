import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Loader2 } from 'lucide-react'

import { fetchExactRevisionCollaboration } from '@/features/_shared'
import { collaborationProjectionToDfmItems } from '@/features/dfm'
import { VersionCompare } from '@/features/files'
import {
  masterNodeTreeRevisionCollaborationQueryKey,
  type MasterNodeTreeComparisonResolution,
} from '@/features/master-node-tree'
import { useSnapshotFileResources } from '@/features/version-tree'
import { getOriginalArtifact } from '@/lib/model-processing-adapter'
import type { FileVersion } from '@/types'

type ReadyComparison = Extract<
  MasterNodeTreeComparisonResolution,
  { status: 'ready' }
>

function fileVersion(
  file: ReadyComparison['oldFile'],
): FileVersion {
  return {
    id: file.fileVersionId,
    file_id: file.fileId,
    version_number: file.versionNumber,
    storage_path: '',
    file_size_bytes: 0,
    mime_type: file.mimeType,
    content_hash: file.contentHash,
    uploaded_by: '',
    created_at: file.createdAt,
  }
}

function sourceUrl(resources: ReturnType<typeof useSnapshotFileResources>['data']) {
  return resources?.sourceDownload?.signedUrl
    ?? getOriginalArtifact(resources?.artifacts ?? [])?.artifactUrl
    ?? null
}

export function MasterNodeTreeRevisionComparisonViewer({
  onClose,
  projectId,
  resolution,
}: {
  onClose: () => void
  projectId: string
  resolution: ReadyComparison
}) {
  const oldResources = useSnapshotFileResources({
    partId: resolution.oldRevision.partId,
    checkinId: resolution.oldRevision.checkinId,
    fileVersionId: resolution.oldFile.fileVersionId,
    fileType: resolution.oldFile.fileType,
    createdAt: resolution.oldFile.createdAt,
  })
  const newResources = useSnapshotFileResources({
    partId: resolution.newRevision.partId,
    checkinId: resolution.newRevision.checkinId,
    fileVersionId: resolution.newFile.fileVersionId,
    fileType: resolution.newFile.fileType,
    createdAt: resolution.newFile.createdAt,
  })
  const oldCollaboration = useQuery({
    queryKey: masterNodeTreeRevisionCollaborationQueryKey(
      projectId,
      resolution.oldRevision.partId,
      resolution.oldRevision.nodeId,
    ),
    queryFn: ({ signal }) => fetchExactRevisionCollaboration({
      projectId,
      partId: resolution.oldRevision.partId,
      releaseNodeId: resolution.oldRevision.nodeId,
      signal,
    }),
    staleTime: 30_000,
  })
  const newCollaboration = useQuery({
    queryKey: masterNodeTreeRevisionCollaborationQueryKey(
      projectId,
      resolution.newRevision.partId,
      resolution.newRevision.nodeId,
    ),
    queryFn: ({ signal }) => fetchExactRevisionCollaboration({
      projectId,
      partId: resolution.newRevision.partId,
      releaseNodeId: resolution.newRevision.nodeId,
      signal,
    }),
    staleTime: 30_000,
  })

  if (
    oldResources.isLoading
    || newResources.isLoading
    || oldCollaboration.isPending
    || newCollaboration.isPending
  ) {
    return (
      <div
        className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 text-sm text-[var(--k-text-tertiary)]"
      >
        <span className="flex items-center" role="status">
          <Loader2 aria-hidden="true" className="mr-2 h-5 w-5 animate-spin" />
          Preparing drawing comparison…
        </span>
        <button
          className="font-semibold text-[var(--k-accent)] hover:underline"
          onClick={onClose}
          type="button"
        >
          Back to version history
        </button>
      </div>
    )
  }

  const oldFileUrl = sourceUrl(oldResources.data)
  const newFileUrl = sourceUrl(newResources.data)
  const collaborationUnavailable = oldCollaboration.isError || newCollaboration.isError
  if (
    oldResources.isError
    || newResources.isError
    || collaborationUnavailable
    || !oldFileUrl
    || !newFileUrl
  ) {
    return (
      <div className="flex h-full min-h-0 flex-1 items-center justify-center px-6 text-center">
        <div role="alert">
          <AlertTriangle
            aria-hidden="true"
            className="mx-auto h-7 w-7 text-[var(--k-text-tertiary)]"
          />
          <p className="mt-3 text-sm font-semibold text-[var(--k-text-primary)]">
            {collaborationUnavailable
              ? 'One of these saved drawings or its comments is not available for comparison.'
              : 'One of these saved drawings is not available for comparison.'}
          </p>
          <button
            className="mt-3 text-sm font-semibold text-[var(--k-accent)] hover:underline"
            onClick={() => {
              void Promise.all([
                oldResources.refetch(),
                newResources.refetch(),
                oldCollaboration.refetch(),
                newCollaboration.refetch(),
              ])
            }}
            type="button"
          >
            Try again
          </button>
          <button
            className="ml-4 mt-3 text-sm font-semibold text-[var(--k-accent)] hover:underline"
            onClick={onClose}
            type="button"
          >
            Back to version history
          </button>
        </div>
      </div>
    )
  }

  const oldDfmItems = collaborationProjectionToDfmItems(oldCollaboration.data)
    .filter((item) => item.file_version_id === resolution.oldFile.fileVersionId)
  const newDfmItems = collaborationProjectionToDfmItems(newCollaboration.data)
    .filter((item) => item.file_version_id === resolution.newFile.fileVersionId)

  return (
    <VersionCompare
      fileName={resolution.fileName}
      newFileUrl={newFileUrl}
      newDfmItems={newDfmItems}
      newVersion={fileVersion(resolution.newFile)}
      oldFileUrl={oldFileUrl}
      oldDfmItems={oldDfmItems}
      oldVersion={fileVersion(resolution.oldFile)}
      onClose={onClose}
      projectId={projectId}
    />
  )
}
