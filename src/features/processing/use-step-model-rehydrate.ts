import { useCallback, useEffect, useRef } from 'react'

import { hasActiveProcessing, useDfmStore } from '@/stores/dfmStore'
import type { FileRecord } from '@/types'

import { useInFlightJob, useProcessingArtifacts } from './use-processing-queries'

export function useStepModelRehydrate(
  fileVersionId: string | null | undefined,
  projectId?: string,
  files: FileRecord[] = [],
) {
  const setStepProcessing = useDfmStore((state) => state.setStepProcessing)
  const clearStepProcessing = useDfmStore((state) => state.clearStepProcessing)
  const stepProcessingEntry = useDfmStore((state) => (
    fileVersionId ? state.stepProcessing[fileVersionId] : undefined
  ))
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

    // A failed read is not a failed processing job. Preserve the last known
    // processing state and let the surface expose an explicit read retry.
    if (error) return

    if (inFlightJob && resumedJobRef.current !== inFlightJob.id) {
      resumedJobRef.current = inFlightJob.id
      terminalRefreshRef.current = false
      setStepProcessing(fileVersionId, {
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

        const current = useDfmStore.getState().stepProcessing[fileVersionId]
        if (current && (current.jobId ?? null) !== expectedJobId) return
        if (result.data && result.data.length > 0) {
          setStepProcessing(fileVersionId, {
            status: 'ready',
            artifacts: result.data,
            errorCode: null,
            errorMessage: null,
          })
        } else if (current && hasActiveProcessing(current)) {
          clearStepProcessing(fileVersionId)
        }
      })
    }

    if (resumedJobRef.current) {
      const completedJobId = resumedJobRef.current
      resumedJobRef.current = null
      refreshTerminalArtifacts(completedJobId)
      return
    }
    if (
      isProcessingStatusResolved
      && stepProcessingEntry
      && hasActiveProcessing(stepProcessingEntry)
      && !terminalRefreshRef.current
    ) {
      refreshTerminalArtifacts(stepProcessingEntry.jobId)
      return
    }

    if (artifacts && artifacts.length > 0) {
      if (stepProcessingEntry?.status === 'ready' && stepProcessingEntry.artifacts === artifacts) return
      setStepProcessing(fileVersionId, {
        status: 'ready',
        artifacts,
        errorCode: null,
        errorMessage: null,
      })
      return
    }

    if (isProcessingStatusResolved && stepProcessingEntry && hasActiveProcessing(stepProcessingEntry)) {
      clearStepProcessing(fileVersionId)
    }
  }, [
    artifacts,
    clearStepProcessing,
    error,
    fileVersionId,
    inFlightJob,
    isProcessingStatusResolved,
    refetchArtifacts,
    setStepProcessing,
    stepProcessingEntry,
  ])

  return {
    error,
    isFetching: isFetchingProcessingStatus || isFetchingArtifacts,
    retry,
  }
}
