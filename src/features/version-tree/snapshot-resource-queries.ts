import { useQuery } from '@tanstack/react-query'

import type { ModelArtifactMetadata } from '@/lib/model-processing-adapter'
import type { FileRecord } from '@/types'

import {
  fetchSnapshotFileDownload,
  fetchSnapshotProcessingArtifacts,
  type SnapshotFileDownload,
  type SnapshotFileScope,
} from './snapshot-runtime-client'

export interface SnapshotFileResourceScope extends SnapshotFileScope {
  fileType: FileRecord['file_type']
  createdAt: string
}

interface SnapshotFileResourcePayload {
  artifacts: ModelArtifactMetadata[]
  sourceDownload: SnapshotFileDownload | null
  artifactError: unknown | null
  artifactExpiresAt?: string | null
  expiresAt: string | null
}

export interface SnapshotFileResources extends SnapshotFileResourcePayload {
  sourceAccessExpired: boolean
  artifactAccessExpired: boolean
}

function earliestExpiry(...values: Array<string | null | undefined>): string | null {
  return values.reduce<string | null>((earliest, value) => {
    if (!value) return earliest
    return earliest === null || Date.parse(value) < Date.parse(earliest) ? value : earliest
  }, null)
}

export function snapshotResourceStaleTime(
  resources: SnapshotFileResourcePayload | undefined,
  dataUpdatedAt: number,
): number {
  if (!resources?.expiresAt || dataUpdatedAt <= 0) return 0
  const lifetimeMs = Date.parse(resources.expiresAt) - dataUpdatedAt
  return Number.isFinite(lifetimeMs) ? Math.max(0, lifetimeMs / 2) : 0
}

export function useSnapshotFileResources(scope: SnapshotFileResourceScope | null) {
  return useQuery<SnapshotFileResourcePayload, Error, SnapshotFileResources>({
    queryKey: [
      'snapshot-file-resources',
      scope?.partId,
      scope?.checkinId,
      scope?.fileVersionId,
    ],
    enabled: scope !== null,
    staleTime: (query) => snapshotResourceStaleTime(
      query.state.data,
      query.state.dataUpdatedAt,
    ),
    select: (resources) => {
      const now = Date.now()
      const sourceAccessExpired = Boolean(
        resources.sourceDownload
        && Date.parse(resources.sourceDownload.expiresAt) <= now,
      )
      const hasDerivedArtifacts = resources.artifacts.some(
        (artifact) => !artifact.artifactId.startsWith('source:'),
      )
      const artifactAccessExpired = Boolean(
        hasDerivedArtifacts
        && resources.artifactExpiresAt
        && Date.parse(resources.artifactExpiresAt) <= now,
      )
      return {
        ...resources,
        sourceDownload: sourceAccessExpired ? null : resources.sourceDownload,
        artifacts: resources.artifacts.filter((artifact) => (
          artifact.artifactId.startsWith('source:')
            ? !sourceAccessExpired
            : !artifactAccessExpired
        )),
        sourceAccessExpired,
        artifactAccessExpired,
      }
    },
    queryFn: async ({ signal }) => {
      const activeScope = scope!
      const [sourceResult, artifactResult] = await Promise.allSettled([
        fetchSnapshotFileDownload(activeScope, signal),
        fetchSnapshotProcessingArtifacts(activeScope, signal),
      ])
      const sourceDownload = sourceResult.status === 'fulfilled' ? sourceResult.value : null
      const processing = artifactResult.status === 'fulfilled'
        ? artifactResult.value
        : { artifacts: [], expiresAt: null }
      if (!sourceDownload && processing.artifacts.length === 0) {
        if (artifactResult.status === 'rejected') throw artifactResult.reason
        if (sourceResult.status === 'rejected') throw sourceResult.reason
        throw new Error('No saved file resource is available.')
      }
      if (activeScope.fileType === 'cad') {
        return {
          artifacts: processing.artifacts,
          sourceDownload,
          artifactError: artifactResult.status === 'rejected' ? artifactResult.reason : null,
          artifactExpiresAt: processing.expiresAt,
          expiresAt: earliestExpiry(sourceDownload?.expiresAt, processing.expiresAt),
        }
      }
      return {
        artifacts: [
          ...(sourceDownload ? [{
            artifactId: `source:${activeScope.fileVersionId}`,
            fileVersionId: activeScope.fileVersionId,
            kind: 'original' as const,
            format: 'original' as const,
            storagePath: '',
            artifactUrl: sourceDownload.signedUrl,
            sizeBytes: 0,
            createdAt: activeScope.createdAt,
            producedByJobId: null,
          }] : []),
          ...processing.artifacts,
        ],
        sourceDownload,
        artifactError: artifactResult.status === 'rejected' ? artifactResult.reason : null,
        artifactExpiresAt: processing.expiresAt,
        expiresAt: earliestExpiry(sourceDownload?.expiresAt, processing.expiresAt),
      }
    },
  })
}
