import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { useAuth } from '@/hooks/use-auth'
import type { ViewableFileType } from '@/features/_shared'
import { getErrorMessage } from '@/lib/error-utils'
import type { ModelJobAcceptedResponse } from '@/lib/model-processing-adapter'
import { AUTHENTICATION_REQUIRED_COPY, FILE_KIND_COPY } from '@/lib/ui-copy'
import { useDfmStore, type DrawingProcessingState } from '@/stores/dfmStore'

import {
  enqueueDurableProcessing,
  type ProcessingFileVersionStatus,
} from './processing-runtime-client'

/**
 * What processing is ever started for (R334): the three a viewer renders. A
 * file of any other type has nothing to process and is never called a
 * drawing, so it never reaches this.
 */
export type ProcessingKickoffFileType = ViewableFileType

export interface ProcessingKickoffInput {
  projectId: string
  fileVersionId: string
  fileType: ProcessingKickoffFileType
  fileSizeBytes?: number
  failureErrorCode?: string
  failureMessage?: string
  operationId?: string
  idempotencyKey?: string
  signal?: AbortSignal
}

interface ProcessingKickoffWithAuthInput extends ProcessingKickoffInput {
  accessToken: string
}

export interface ProcessingKickoffPorts {
  startDurable?: typeof enqueueDurableProcessing
}

function processingSubject(fileType: ProcessingKickoffFileType): string {
  return fileType === 'cad' ? FILE_KIND_COPY.model3d : FILE_KIND_COPY.drawing
}

export async function startProcessingForFileVersion(
  input: ProcessingKickoffWithAuthInput,
  ports: ProcessingKickoffPorts = {},
): Promise<ModelJobAcceptedResponse> {
  const { setCurrentUploadProjectId, setDrawingProcessing, setStepProcessing } = useDfmStore.getState()
  const setProcessing = input.fileType === 'cad' ? setStepProcessing : setDrawingProcessing
  const failureMessage = input.failureMessage ?? `${processingSubject(input.fileType)} processing could not start.`

  setCurrentUploadProjectId(input.projectId)

  const loadingState: Partial<DrawingProcessingState> = {
    status: 'loading',
    jobId: null,
    artifacts: [],
    errorCode: null,
    errorMessage: null,
  }
  if (input.fileSizeBytes !== undefined) {
    loadingState.fileSizeBytes = input.fileSizeBytes
  }
  setProcessing(input.fileVersionId, loadingState)

  const operationId = input.operationId ?? crypto.randomUUID()
  const idempotencyKey = input.idempotencyKey ?? operationId

  try {
    const job = await (ports.startDurable ?? enqueueDurableProcessing)({
      fileVersionId: input.fileVersionId,
      operationId,
      idempotencyKey,
      signal: input.signal,
    })

    setCurrentUploadProjectId(input.projectId)
    setProcessing(input.fileVersionId, {
      status: job.status,
      jobId: job.jobId,
      artifacts: [],
      errorCode: null,
      errorMessage: null,
    })

    return job
  } catch (error) {
    const message = getErrorMessage(error, failureMessage)
    setCurrentUploadProjectId(input.projectId)
    setProcessing(input.fileVersionId, {
      status: 'failed',
      jobId: null,
      artifacts: [],
      errorCode: input.failureErrorCode ?? 'processing_start_failed',
      errorMessage: message,
    })
    throw error
  }
}

export function useProcessingKickoff() {
  const { session } = useAuth()
  const queryClient = useQueryClient()

  return useCallback(
    async (input: ProcessingKickoffInput) => {
      const accessToken = session?.access_token
      if (!accessToken) {
        throw new Error(AUTHENTICATION_REQUIRED_COPY)
      }

      const job = await startProcessingForFileVersion({
        ...input,
        accessToken,
      })

      await queryClient.cancelQueries({
        queryKey: ['project-artifact-status', input.projectId],
      })
      queryClient.setQueriesData<ProcessingFileVersionStatus[]>(
        { queryKey: ['project-artifact-status', input.projectId] },
        (statuses) => statuses?.map((status) => (
          status.fileVersionId === input.fileVersionId
            ? {
                ...status,
                jobId: job.jobId,
                status: job.status,
              }
            : status
        )),
      )

      return job
    },
    [queryClient, session?.access_token],
  )
}
