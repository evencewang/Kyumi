import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'

import type { ModelArtifactMetadata, UploadLifecycleStatus } from '@/lib/model-processing-adapter'
import { hasActiveProcessing, useDfmStore } from '@/stores/dfmStore'
import type { FileRecord } from '@/types'

import {
  getDurableAllProjectSummaries,
  getDurableFileVersionStatuses,
  getDurableProcessingArtifacts,
  getDurableProcessingJob,
  type ProcessingFileVersionStatus,
} from './processing-runtime-client'

const PROCESSING_STATUS_STALE_TIME_MS = 10_000
const ACTIVE_JOB_POLL_INTERVAL_MS = 2_000
const ACTIVE_JOB_BACKOFF_INTERVAL_MS = 5_000
const ACTIVE_JOB_FAST_POLL_WINDOW_MS = 30_000
const EMPTY_ARTIFACTS: ModelArtifactMetadata[] = []

interface InFlightJob {
  id: string
  file_version_id: string
  status: 'queued' | 'processing'
}

export interface ProjectProcessingStatus {
  projectId: string
  inFlightCount: number
  failedCount: number
  totalRecentCount: number
}

function useProcessingActivity(fileVersionId: string | null | undefined) {
  const drawing = useDfmStore((state) => fileVersionId ? state.drawingProcessing[fileVersionId] : undefined)
  const step = useDfmStore((state) => fileVersionId ? state.stepProcessing[fileVersionId] : undefined)
  const isActive = Boolean(
    (drawing && hasActiveProcessing(drawing))
    || (step && hasActiveProcessing(step)),
  )
  const startedAtRef = useRef<number | null>(null)

  useEffect(() => {
    if (!fileVersionId || !isActive) {
      startedAtRef.current = null
    } else if (startedAtRef.current === null) {
      startedAtRef.current = Date.now()
    }
  }, [fileVersionId, isActive])

  return {
    isActive,
    trackedJobId: drawing?.jobId ?? step?.jobId ?? null,
    startedAtRef,
  }
}

function activePollInterval(startedAt: number | null): number {
  const elapsedMs = Date.now() - (startedAt ?? Date.now())
  return elapsedMs < ACTIVE_JOB_FAST_POLL_WINDOW_MS
    ? ACTIVE_JOB_POLL_INTERVAL_MS
    : ACTIVE_JOB_BACKOFF_INTERVAL_MS
}

function fileVersionIds(files: FileRecord[]): string[] {
  return [...new Set(
    files.flatMap((file) => file.versions?.map((version) => version.id) ?? []),
  )].sort()
}

function projectArtifactStatusQueryKey(projectId: string | undefined, versionIds: string[]) {
  return ['project-artifact-status', projectId, versionIds.join(',')] as const
}

function inFlightJobFromStatuses(
  statuses: ProcessingFileVersionStatus[] | undefined,
  fileVersionId: string | null | undefined,
): InFlightJob | null {
  const status = statuses?.find((candidate) => candidate.fileVersionId === fileVersionId)
  return status?.jobId && (status.status === 'queued' || status.status === 'processing')
    ? {
        id: status.jobId,
        file_version_id: status.fileVersionId,
        status: status.status,
      }
    : null
}

function earliestArtifactUrlExpiry(
  artifacts: readonly ModelArtifactMetadata[] | undefined,
): string | null {
  return artifacts?.reduce<string | null>((earliest, artifact) => {
    const expiresAt = artifact.artifactUrlExpiresAt
    if (!artifact.artifactUrl || !expiresAt) return earliest
    return earliest === null || Date.parse(expiresAt) < Date.parse(earliest)
      ? expiresAt
      : earliest
  }, null) ?? null
}

function artifactGrantStaleTime(
  artifacts: readonly ModelArtifactMetadata[] | undefined,
  dataUpdatedAt: number,
): number {
  const expiresAt = earliestArtifactUrlExpiry(artifacts)
  if (!expiresAt || dataUpdatedAt <= 0) return PROCESSING_STATUS_STALE_TIME_MS
  const lifetimeMs = Date.parse(expiresAt) - dataUpdatedAt
  return Number.isFinite(lifetimeMs) ? Math.max(0, lifetimeMs / 2) : 0
}

export function useInFlightJob(
  fileVersionId: string | null | undefined,
  projectId?: string,
  files: FileRecord[] = [],
) {
  const activity = useProcessingActivity(fileVersionId)
  const versionIds = fileVersionIds(files)
  const canUseProjectStatus = Boolean(
    projectId
    && fileVersionId
    && versionIds.includes(fileVersionId),
  )

  const projectStatus = useQuery<
    ProcessingFileVersionStatus[],
    Error,
    InFlightJob | null
  >({
    queryKey: projectArtifactStatusQueryKey(projectId, versionIds),
    enabled: canUseProjectStatus,
    staleTime: PROCESSING_STATUS_STALE_TIME_MS,
    select: (statuses) => inFlightJobFromStatuses(statuses, fileVersionId),
    refetchInterval: (query) => {
      if (query.state.status === 'error') return false
      return inFlightJobFromStatuses(
        query.state.data as ProcessingFileVersionStatus[] | undefined,
        fileVersionId,
      )
        ? activePollInterval(activity.startedAtRef.current)
        : false
    },
    queryFn: ({ signal }) => getDurableFileVersionStatuses(projectId!, versionIds, signal),
  })

  const trackedJob = useQuery<InFlightJob | null>({
    queryKey: ['inflight-job', fileVersionId],
    enabled: !!fileVersionId && !canUseProjectStatus && !!activity.trackedJobId,
    staleTime: PROCESSING_STATUS_STALE_TIME_MS,
    refetchInterval: (query) => {
      if (query.state.status === 'error') return false
      const inFlightJob = query.state.data as InFlightJob | null | undefined
      return inFlightJob
        ? activePollInterval(activity.startedAtRef.current)
        : false
    },
    queryFn: async ({ signal }): Promise<InFlightJob | null> => {
      if (!activity.trackedJobId) return null
      const job = await getDurableProcessingJob(activity.trackedJobId, signal)
      return job.status === 'queued' || job.status === 'processing'
        ? { id: job.id, file_version_id: job.fileVersionId, status: job.status }
        : null
    },
  })

  return canUseProjectStatus ? projectStatus : trackedJob
}

export function useProcessingArtifacts(
  fileVersionId: string | null | undefined,
) {
  const artifactQuery = useQuery<ModelArtifactMetadata[]>({
    queryKey: ['processing-artifacts', fileVersionId],
    enabled: !!fileVersionId,
    staleTime: (artifactQuery) => artifactGrantStaleTime(
      artifactQuery.state.data,
      artifactQuery.state.dataUpdatedAt,
    ),
    queryFn: async ({ signal }): Promise<ModelArtifactMetadata[]> => (
      getDurableProcessingArtifacts(fileVersionId!, signal)
    ),
  })

  return {
    ...artifactQuery,
    data: artifactQuery.isStale && (artifactQuery.isFetching || artifactQuery.isError)
      ? EMPTY_ARTIFACTS
      : artifactQuery.data,
  }
}

export function useFileVersionProcessingStatuses(
  projectId: string | undefined,
  fileVersionIds: readonly string[],
  pollWhileActive = false,
) {
  const versionIds = [...new Set(fileVersionIds)].sort()
  return useQuery<
    ProcessingFileVersionStatus[],
    Error,
    Map<string, UploadLifecycleStatus>
  >({
    queryKey: projectArtifactStatusQueryKey(projectId, versionIds),
    enabled: !!projectId && versionIds.length > 0,
    staleTime: 15_000,
    refetchInterval: pollWhileActive
      ? (query) => {
          if (query.state.status === 'error') return false
          return query.state.data?.some((status) => (
            status.status === 'queued' || status.status === 'processing'
          ))
            ? ACTIVE_JOB_BACKOFF_INTERVAL_MS
            : false
        }
      : undefined,
    select: (statuses) => new Map(statuses.flatMap((status) => (
      status.status ? [[status.fileVersionId, status.status] as const] : []
    ))),
    queryFn: ({ signal }) => getDurableFileVersionStatuses(projectId!, versionIds, signal),
  })
}

export function useProjectArtifactStatus(projectId: string | undefined, files: FileRecord[]) {
  return useFileVersionProcessingStatuses(projectId, fileVersionIds(files))
}

export function useAllProjectsProcessingStatus(enabled: boolean) {
  return useQuery<Map<string, ProjectProcessingStatus>>({
    queryKey: ['active-processing-jobs', '__all_by_project__'],
    enabled,
    staleTime: 10_000,
    refetchInterval: (query) => {
      if (query.state.status === 'error') return false
      const statuses = query.state.data as Map<string, ProjectProcessingStatus> | undefined
      return statuses && [...statuses.values()].some((status) => status.inFlightCount > 0)
        ? 30_000
        : false
    },
    queryFn: async ({ signal }): Promise<Map<string, ProjectProcessingStatus>> => {
      const summaries = await getDurableAllProjectSummaries(signal)
      return new Map(summaries.map((summary) => [summary.projectId, {
        projectId: summary.projectId,
        inFlightCount: summary.inFlightCount,
        failedCount: summary.failedCount,
        totalRecentCount: summary.inFlightCount + summary.failedCount,
      }]))
    },
  })
}
