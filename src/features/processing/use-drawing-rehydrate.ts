import { useCallback, useEffect, useRef } from 'react'

import { hasActiveProcessing, initialDrawingProcessingState, useDfmStore } from '@/stores/dfmStore'
import type { FileRecord } from '@/types'

import { useInFlightJob, useProcessingArtifacts } from './use-processing-queries'

export function useDrawingRehydrate(
  fileVersionId: string | null | undefined,
  projectId?: string,
  files: FileRecord[] = [],
) {
  const drawingProcessingEntry = useDfmStore((state) => (
    fileVersionId ? state.drawingProcessing[fileVersionId] : undefined
  ))
  const setDrawingProcessing = useDfmStore((state) => state.setDrawingProcessing)
  const clearDrawingProcessing = useDfmStore((state) => state.clearDrawingProcessing)
  const {
    data: inFlightJob,
    isSuccess: isProcessingStatusResolved,
    isFetching: isFetchingProcessingStatus,
    error: processingStatusError,
    refetch: refetchProcessingStatus,
  } = useInFlightJob(fileVersionId, projectId, files)
  const {
    data: artifacts,
    isFetching: isFetchingArtifacts,
    error: artifactError,
    refetch: refetchArtifacts,
  } = useProcessingArtifacts(fileVersionId)
  const error = processingStatusError ?? artifactError
  const retry = useCallback(async () => {
    await Promise.all([
      refetchProcessingStatus(),
      refetchArtifacts(),
    ])
  }, [refetchArtifacts, refetchProcessingStatus])
  const resumedJobRef = useRef<string | null>(null)
  const terminalRefreshRef = useRef(false)
  const rehydratedVersionRef = useRef(fileVersionId)

  useEffect(() => {
    if (!fileVersionId) return
    if (rehydratedVersionRef.current !== fileVersionId) {
      rehydratedVersionRef.current = fileVersionId
      resumedJobRef.current = null
      terminalRefreshRef.current = false
    }
    const drawingProcessing = drawingProcessingEntry ?? { ...initialDrawingProcessingState, fileVersionId }

    // A failed read is not a failed processing job. Preserve the last known
    // processing state and let the surface expose an explicit read retry.
    if (error) return

    if (inFlightJob && resumedJobRef.current !== inFlightJob.id) {
      resumedJobRef.current = inFlightJob.id
      terminalRefreshRef.current = false
      setDrawingProcessing(fileVersionId, {
        status: inFlightJob.status,
        jobId: inFlightJob.id,
        artifacts: [],
        errorCode: null,
        errorMessage: null,
      })
      return
    }
    if (inFlightJob) return

    const refreshTerminalArtifacts = (expectedJobId: string | null) => {
      terminalRefreshRef.current = true
      void refetchArtifacts().then((result) => {
        if (rehydratedVersionRef.current !== fileVersionId) return
        terminalRefreshRef.current = false
        if (result.isError) return

        const current = useDfmStore.getState().drawingProcessing[fileVersionId]
        if (current && (current.jobId ?? null) !== expectedJobId) return
        if (result.data && result.data.length > 0) {
          setDrawingProcessing(fileVersionId, {
            status: 'ready',
            artifacts: result.data,
            errorCode: null,
            errorMessage: null,
          })
        } else if (current && hasActiveProcessing(current)) {
          clearDrawingProcessing(fileVersionId)
        }
      })
    }

    if (resumedJobRef.current) {
      const completedJobId = resumedJobRef.current
      resumedJobRef.current = null
      // Status and artifacts commit together, but the preceding interval read
      // can land just before that commit. Close the missed-SSE race with one
      // final artifact read before clearing the local processing state.
      refreshTerminalArtifacts(completedJobId)
      return
    }
    if (
      isProcessingStatusResolved
      && hasActiveProcessing(drawingProcessing)
      && !terminalRefreshRef.current
    ) {
      // On reload, the first status observation may already be terminal even
      // though persisted local state still says processing. One final read is
      // still required before that stale state can be cleared.
      refreshTerminalArtifacts(drawingProcessing.jobId)
      return
    }

    if (artifacts && artifacts.length > 0) {
      if (drawingProcessing.status === 'ready' && drawingProcessing.artifacts === artifacts) return
      setDrawingProcessing(fileVersionId, {
        status: 'ready',
        artifacts,
        errorCode: null,
        errorMessage: null,
      })
      return
    }

    if (isProcessingStatusResolved && hasActiveProcessing(drawingProcessing)) {
      clearDrawingProcessing(fileVersionId)
    }
  }, [
    fileVersionId,
    artifacts,
    clearDrawingProcessing,
    drawingProcessingEntry,
    error,
    inFlightJob,
    isProcessingStatusResolved,
    refetchArtifacts,
    setDrawingProcessing,
  ])

  return {
    error,
    isFetching: isFetchingProcessingStatus || isFetchingArtifacts,
    retry,
  }
}
