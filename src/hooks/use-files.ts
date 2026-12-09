import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import {
  completeFileUploadAttemptRuntime,
  FileDraftRuntimeError,
  newRuntimeCommandIdentity,
  reserveInitialFileRuntime,
  type SignedUploadProgress,
  type UploadReservationAttempt,
  type RuntimeFileType,
  type RuntimeUploadProgress,
} from '@/features/project-draft'
import { fileTypeForUpload, viewableFileType } from '@/features/_shared'
import { useAuth } from '@/hooks/use-auth'
import { useProcessingKickoff } from '@/hooks/use-processing-kickoff'
import { invalidateVersionDisplay } from '@/hooks/use-version-display'
import { getErrorMessage } from '@/lib/error-utils'
import { AUTHENTICATION_REQUIRED_COPY, FILE_KIND_COPY } from '@/lib/ui-copy'
import {
  assertProjectFileUploadSize,
  sha256Hex,
  toProjectPermissionAppError,
} from '@/features/_shared'
import {
  fetchFileVersionDownloadRuntime,
  fetchVersionFileVersions,
  fetchVersionProjectFiles,
  reserveUpRevFileRuntime,
  VersionRuntimeError,
} from '@/features/version-tree'
import type { FileRecord, FileVersion } from '@/types'

type FileRow = FileRecord & { versions?: FileVersion[] }

function getUploadContentType(file: File, fileType: RuntimeFileType): string {
  // A model and a file of any other type are stored as bytes: the browser's
  // guess at a .step or an .xlsx is no use to anyone (R334).
  return fileType === 'cad' || fileType === 'other'
    ? 'application/octet-stream'
    : file.type || 'application/octet-stream'
}

function buildUploadBody(file: File, fileType: RuntimeFileType): Blob {
  return new Blob([file], { type: getUploadContentType(file, fileType) })
}

export function useFiles(projectId: string | undefined) {
  return useQuery({
    queryKey: ['files', projectId],
    enabled: !!projectId,
    queryFn: async (): Promise<FileRow[]> => (
      fetchVersionProjectFiles(projectId!) as Promise<FileRow[]>
    ),
  })
}

export function useFileVersions(fileId: string | undefined) {
  return useQuery({
    queryKey: ['file-versions', fileId],
    enabled: !!fileId,
    queryFn: async (): Promise<FileVersion[]> => (
      fetchVersionFileVersions(fileId!) as Promise<FileVersion[]>
    ),
  })
}

export function useSignedUrl(fileVersionId: string | null | undefined) {
  return useQuery({
    queryKey: ['signed-url', fileVersionId],
    enabled: !!fileVersionId,
    staleTime: 50 * 60 * 1000,
    queryFn: async ({ signal }): Promise<string> => (
      (await fetchFileVersionDownloadRuntime(fileVersionId!, signal)).signed_download_url
    ),
  })
}

export function useUploadFile() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const uploadAttemptsRef = useRef(new Map<string, UploadReservationAttempt>())

  return useMutation({
    mutationFn: async (input: {
      file: File
      projectId: string
      fileType?: RuntimeFileType
      changeSummary?: string
      cadMetadataForm?: Record<string, unknown>
      onUploadProgress?: (progress: RuntimeUploadProgress) => void
      /** Cancels the reserve/transfer/finalize chain mid-flight. */
      signal?: AbortSignal
      /** Real transfer progress through the native upload path. */
      onProgress?: (progress: SignedUploadProgress) => void
    }): Promise<FileRecord & { version: FileVersion }> => {
      if (!user?.id) {
        throw new Error(AUTHENTICATION_REQUIRED_COPY)
      }

      const { file, projectId, fileType } = input
      assertProjectFileUploadSize(file)

      try {
        const resolvedFileType = fileType ?? detectFileType(file)
        const checksumSha256 = await sha256Hex(file)

        const intentKey = JSON.stringify([
          projectId,
          file.name,
          file.size,
          file.type,
          file.lastModified,
          resolvedFileType,
          checksumSha256,
        ])
        let attempt = uploadAttemptsRef.current.get(intentKey)
        if (!attempt) {
          attempt = {
            identity: newRuntimeCommandIdentity(),
            reservation: null,
            transferAttempted: false,
          }
          uploadAttemptsRef.current.set(intentKey, attempt)
        }
        if (!attempt.reservation) {
          try {
            attempt.reservation = await reserveInitialFileRuntime({
              projectId,
              identity: attempt.identity,
              fileName: file.name,
              fileType: resolvedFileType,
              contentType: getUploadContentType(file, resolvedFileType),
              sizeBytes: file.size,
              checksumSha256,
              signal: input.signal,
            })
          } catch (error) {
            if (error instanceof FileDraftRuntimeError && error.certainty === 'definite') {
              uploadAttemptsRef.current.delete(intentKey)
            }
            throw error
          }
        }
        const finalized = await completeFileUploadAttemptRuntime({
          attempt,
          file: buildUploadBody(file, resolvedFileType),
          contentType: getUploadContentType(file, resolvedFileType),
          ...(input.onUploadProgress ? { onUploadProgress: input.onUploadProgress } : {}),
          signal: input.signal,
          onProgress: input.onProgress,
        })
        if (finalized.owner_kind !== 'initial_project_file'
          || !finalized.file
          || !finalized.file_version) {
          throw new Error('File upload returned an invalid result')
        }
        uploadAttemptsRef.current.delete(intentKey)
        return {
          ...(finalized.file as unknown as FileRecord),
          version: finalized.file_version as unknown as FileVersion,
        }
      } catch (error) {
        throw toProjectPermissionAppError(error, 'files.write', 'Upload could not be completed.')
      }
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['files', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      queryClient.invalidateQueries({ queryKey: ['project-view-catalog'] })
      queryClient.invalidateQueries({ queryKey: ['project-view-details'] })
      invalidateVersionDisplay(queryClient, variables.projectId)
      // File lifecycle changes visibility for thread aggregates; the threads
      // family carries the revision summaries alongside the collaboration
      // reads, so both reconcile rather than serving stale counts.
      queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
    },
  })
}

export function useUploadFileRevision() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const startProcessing = useProcessingKickoff()
  const uploadAttemptsRef = useRef(new Map<string, UploadReservationAttempt>())

  return useMutation({
    mutationFn: async (input: {
      file: File
      fileId: string
      projectId: string
      changeSummary?: string
      cadMetadataForm?: Record<string, unknown>
      startProcessing?: boolean
      /** Cancels the reserve/transfer/finalize chain mid-flight. */
      signal?: AbortSignal
      /** Real transfer progress through the native upload path. */
      onProgress?: (progress: SignedUploadProgress) => void
    }): Promise<{ fileId: string; versionId: string; versionNumber: number; storagePath: string }> => {
      if (!user?.id) {
        throw new Error(AUTHENTICATION_REQUIRED_COPY)
      }
      assertProjectFileUploadSize(input.file)

      try {
        const contentType = getUploadContentType(input.file, detectFileType(input.file))
        const checksumSha256 = await sha256Hex(input.file)
        const intentKey = JSON.stringify([
          input.fileId,
          input.file.name,
          input.file.size,
          input.file.type,
          input.file.lastModified,
          input.changeSummary ?? null,
          input.cadMetadataForm ?? {},
          checksumSha256,
        ])
        let attempt = uploadAttemptsRef.current.get(intentKey)
        if (!attempt) {
          attempt = {
            identity: newRuntimeCommandIdentity(),
            reservation: null,
            transferAttempted: false,
          }
          uploadAttemptsRef.current.set(intentKey, attempt)
        }
        if (!attempt.reservation) {
          try {
            attempt.reservation = await reserveUpRevFileRuntime({
              fileId: input.fileId,
              identity: attempt.identity,
              fileName: input.file.name,
              contentType,
              sizeBytes: input.file.size,
              checksumSha256,
              changeSummary: input.changeSummary,
              cadMetadataForm: input.cadMetadataForm,
              signal: input.signal,
            })
          } catch (error) {
            if (error instanceof VersionRuntimeError && error.certainty === 'definite') {
              uploadAttemptsRef.current.delete(intentKey)
            }
            throw error
          }
        }
        const finalized = await completeFileUploadAttemptRuntime({
          attempt,
          file: buildUploadBody(input.file, detectFileType(input.file)),
          contentType,
          signal: input.signal,
          onProgress: input.onProgress,
        })
        const version = finalized.file_version
        if (finalized.owner_kind !== 'uprev'
          || !version
          || typeof version.id !== 'string'
          || version.file_id !== input.fileId
          || typeof version.version_number !== 'number'
          || typeof version.storage_path !== 'string') {
          throw new Error('File revision upload returned an invalid result')
        }
        uploadAttemptsRef.current.delete(intentKey)
        const out = {
          fileId: input.fileId,
          versionId: version.id,
          versionNumber: version.version_number,
          storagePath: version.storage_path,
        }

        // A file of any other type has nothing to process and is not a
        // drawing (R334): the new version lands and nothing is started.
        const processable = viewableFileType(detectFileType(input.file))
        if (input.startProcessing !== false && processable) {
          const fileType = processable
          const processingSubject = fileType === 'cad' ? FILE_KIND_COPY.model3d : FILE_KIND_COPY.drawing

          try {
            await startProcessing({
              projectId: input.projectId,
              fileVersionId: out.versionId,
              fileType,
              failureErrorCode: 'processing_start_failed',
              failureMessage: `${processingSubject} processing could not start.`,
            })
          } catch (processingError) {
            const message = getErrorMessage(processingError, `${processingSubject} processing could not start.`)
            throw new Error(
              `New save uploaded, but ${processingSubject} processing could not start: ${message}`,
            )
          }
        }

        return out
      } catch (error) {
        throw toProjectPermissionAppError(error, 'files.write', 'Could not upload file revision.')
      }
    },
    onSuccess: (data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['files', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['file-versions', variables.fileId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      queryClient.invalidateQueries({ queryKey: ['activity', 'project', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['processing-artifacts', data.versionId] })
      // A new file version changes thread visibility; the threads family
      // carries the revision summaries alongside the collaboration reads,
      // so both reconcile rather than serving stale counts.
      queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
    },
  })
}

/**
 * What the app creates a picked file as (R334), the one rule the Files
 * region's own glyph reads too: it used to call everything that was not a
 * PDF or an image a model, which put a spreadsheet in the viewer's way.
 */
function detectFileType(file: File): RuntimeFileType {
  return fileTypeForUpload(file)
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
}
