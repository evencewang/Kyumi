import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'

import {
  INITIAL_PROJECT_FILE_EXTENSIONS,
  initialProjectFileType,
  isProjectFileUploadSizeAllowed,
  MAX_PROJECT_FILE_UPLOAD_BYTES,
  projectPermissionErrorMessage,
} from '@/features/_shared'
import { useProcessingKickoff } from '@/hooks/use-processing-kickoff'
import { formatFileSize, useUploadFile } from '@/hooks/use-files'
import { getErrorMessage } from '@/lib/error-utils'

import type { InitialProjectFileType } from '@/features/_shared'

export type PartFileUploadStatus = 'queued' | 'uploading' | 'uploaded' | 'failed'

export interface StagedPartFile {
  id: string
  file: File
  // What the app itself picked for this upload: a slot takes one of three.
  fileType: InitialProjectFileType
  status: PartFileUploadStatus
  uploadedFileId?: string
  /** The version the upload made, for routes that name a file version. */
  uploadedFileVersionId?: string
  error?: string
  progressPercent?: number | null
}

export function usePartFileStaging({
  projectId,
  canUploadFiles,
  uploadDisabledReason,
}: {
  projectId?: string
  canUploadFiles: boolean
  uploadDisabledReason?: string
}) {
  const uploadFile = useUploadFile()
  const startProcessing = useProcessingKickoff()
  const [entries, setEntries] = useState<StagedPartFile[]>([])
  const [selectionErrors, setSelectionErrors] = useState<string[]>([])
  const [isUploading, setIsUploading] = useState(false)

  const updateEntry = useCallback((id: string, patch: Partial<StagedPartFile>) => {
    setEntries((current) => current.map((entry) => (
      entry.id === id ? { ...entry, ...patch } : entry
    )))
  }, [])

  const reset = useCallback(() => {
    setEntries([])
    setSelectionErrors([])
    setIsUploading(false)
  }, [])

  const addFiles = useCallback((fileList: FileList | readonly File[] | null) => {
    if (!fileList) return
    if (!canUploadFiles) {
      setSelectionErrors([uploadDisabledReason ?? 'You cannot upload files to this project.'])
      return
    }

    const accepted: StagedPartFile[] = []
    const rejected: string[] = []

    for (const file of Array.from(fileList)) {
      const normalizedName = file.name.trim().toLocaleLowerCase()
      const acceptedExtension = Object.values(INITIAL_PROJECT_FILE_EXTENSIONS)
        .flat()
        .some((extension) => normalizedName.endsWith(extension))
      const fileType = initialProjectFileType(file)
      if (!acceptedExtension || !fileType) {
        rejected.push(`${file.name}: use PDF, PNG, JPG, STEP, or STP.`)
        continue
      }
      if (!isProjectFileUploadSizeAllowed(file.size)) {
        rejected.push(`${file.name}: exceeds ${formatFileSize(MAX_PROJECT_FILE_UPLOAD_BYTES)}.`)
        continue
      }
      accepted.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        fileType,
        status: 'queued',
      })
    }

    if (accepted.length > 0) setEntries((current) => [...current, ...accepted])
    setSelectionErrors(rejected)
  }, [canUploadFiles, uploadDisabledReason])

  // The window drops the line on a new pick, a remove or a step change.
  const clearSelectionErrors = useCallback(() => {
    setSelectionErrors([])
  }, [])

  const removeFile = useCallback((id: string) => {
    setEntries((current) => current.filter((entry) => entry.id !== id))
  }, [])

  const uploadAll = useCallback(async () => {
    if (!projectId || entries.length === 0) {
      return { complete: true, fileIds: [] as string[], fileVersionIds: [] as string[] }
    }

    setIsUploading(true)
    const fileIds: string[] = []
    const fileVersionIds: string[] = []
    let complete = true

    try {
      for (const entry of entries) {
        if (entry.status === 'uploaded' && entry.uploadedFileId) {
          fileIds.push(entry.uploadedFileId)
          if (entry.uploadedFileVersionId) fileVersionIds.push(entry.uploadedFileVersionId)
          continue
        }

        updateEntry(entry.id, { status: 'uploading', error: undefined, progressPercent: null })
        try {
          const uploaded = await uploadFile.mutateAsync({
            file: entry.file,
            projectId,
            fileType: entry.fileType,
            onUploadProgress: ({ loadedBytes, totalBytes }) => {
              updateEntry(entry.id, {
                progressPercent: totalBytes && totalBytes > 0
                  ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
                  : null,
              })
            },
          })
          fileIds.push(uploaded.id)
          fileVersionIds.push(uploaded.version.id)
          updateEntry(entry.id, {
            status: 'uploaded',
            uploadedFileId: uploaded.id,
            uploadedFileVersionId: uploaded.version.id,
            error: undefined,
            progressPercent: 100,
          })
          void startProcessing({
            projectId,
            fileVersionId: uploaded.version.id,
            fileType: entry.fileType,
            failureErrorCode: 'processing_start_failed',
            failureMessage: `${entry.file.name} processing could not start.`,
          }).catch((error) => {
            toast.error('Processing could not start.', {
              description: getErrorMessage(error, 'Try again from the file workspace.'),
            })
          })
        } catch (error) {
          complete = false
          updateEntry(entry.id, {
            status: 'failed',
            error: projectPermissionErrorMessage(
              error,
              'files.write',
              getErrorMessage(error, 'Upload could not be completed.'),
            ),
            progressPercent: undefined,
          })
        }
      }
    } finally {
      setIsUploading(false)
    }

    return { complete, fileIds, fileVersionIds }
  }, [entries, projectId, startProcessing, updateEntry, uploadFile])

  const uploadedFileIds = useMemo(
    () => new Set(entries.flatMap((entry) => entry.uploadedFileId ? [entry.uploadedFileId] : [])),
    [entries],
  )

  return {
    entries,
    selectionErrors,
    isUploading,
    uploadedFileIds,
    addFiles,
    clearSelectionErrors,
    removeFile,
    uploadAll,
    reset,
  }
}

export type PartFileStaging = ReturnType<typeof usePartFileStaging>
