import { useCallback, useState } from 'react'

import { fileTypeForUpload, projectPermissionErrorMessage } from '@/features/_shared'
import { relatedUploadPreflight } from '@/features/master-node-tree'
import { useUploadFile } from '@/hooks/use-files'
import { getErrorMessage } from '@/lib/error-utils'

import {
  DEFAULT_RELATED_CLASSIFICATION,
  isSameChosenFile,
  type RelatedClassification,
} from './lib/related-files'

export type RelatedFileUploadStatus = 'queued' | 'uploading' | 'uploaded' | 'failed'

/** One row of the Create step's Related files block. */
export interface StagedRelatedFile {
  id: string
  file: File
  classification: RelatedClassification
  status: RelatedFileUploadStatus
  /** The version the upload made, which `related[]` names. */
  fileVersionId?: string
  error?: string
  progressPercent?: number | null
}

/**
 * The related files the create window carries (R336): any type, one kind each,
 * uploaded on the Create press before the node is created. The project's own
 * staging hook takes the model and the drawing alone, so the related rows keep
 * their own list and go through the same reservation, transfer and finalize.
 */
export function useRelatedFileStaging({
  projectId,
  canUploadFiles,
  uploadDisabledReason,
}: {
  projectId?: string
  canUploadFiles: boolean
  uploadDisabledReason?: string
}) {
  const uploadFile = useUploadFile()
  const [entries, setEntries] = useState<StagedRelatedFile[]>([])
  const [selectionErrors, setSelectionErrors] = useState<string[]>([])
  const [isUploading, setIsUploading] = useState(false)

  const updateEntry = useCallback((id: string, patch: Partial<StagedRelatedFile>) => {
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
    const chosen = fileList ? Array.from(fileList) : []
    if (chosen.length === 0) return
    if (!canUploadFiles) {
      setSelectionErrors([uploadDisabledReason ?? 'You cannot upload files to this project.'])
      return
    }
    const lines: string[] = []
    setEntries((current) => {
      const accepted: StagedRelatedFile[] = []
      for (const file of chosen) {
        // The Files region's own gate, one copy of it: the block list, the
        // name with no extension and the project's size cap (R336).
        const refusal = relatedUploadPreflight(file).error
        if (refusal) {
          if (!lines.includes(refusal)) lines.push(refusal)
          continue
        }
        // The same file chosen twice is already on the list; it is ignored
        // where it was chosen, with nothing said.
        const already = [...current, ...accepted].some((entry) => isSameChosenFile(entry.file, file))
        if (already) continue
        accepted.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          classification: DEFAULT_RELATED_CLASSIFICATION,
          status: 'queued',
        })
      }
      return accepted.length > 0 ? [...current, ...accepted] : current
    })
    setSelectionErrors(lines)
  }, [canUploadFiles, uploadDisabledReason])

  const setClassification = useCallback((id: string, classification: RelatedClassification) => {
    updateEntry(id, { classification })
  }, [updateEntry])

  const removeFile = useCallback((id: string) => {
    setEntries((current) => current.filter((entry) => entry.id !== id))
    setSelectionErrors([])
  }, [])

  const clearSelectionErrors = useCallback(() => setSelectionErrors([]), [])

  /**
   * Every row lands before the node is created, in the order they were added.
   * A row already uploaded is not sent again, so Create after a failure
   * retries only what failed.
   */
  const uploadAll = useCallback(async () => {
    if (!projectId || entries.length === 0) {
      return { complete: true, rows: [] as { fileVersionId: string; classification: RelatedClassification }[] }
    }
    setIsUploading(true)
    const rows: { fileVersionId: string; classification: RelatedClassification }[] = []
    let complete = true
    try {
      for (const entry of entries) {
        if (entry.status === 'uploaded' && entry.fileVersionId) {
          rows.push({ fileVersionId: entry.fileVersionId, classification: entry.classification })
          continue
        }
        updateEntry(entry.id, { status: 'uploading', error: undefined, progressPercent: null })
        try {
          const uploaded = await uploadFile.mutateAsync({
            file: entry.file,
            projectId,
            // The app's one rule for what a picked file is: a type outside
            // PDF, image and CAD is uploaded as itself, `other`, which the
            // shared hook now takes and gives its own content type.
            fileType: fileTypeForUpload(entry.file),
            onUploadProgress: ({ loadedBytes, totalBytes }) => {
              updateEntry(entry.id, {
                progressPercent: totalBytes && totalBytes > 0
                  ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
                  : null,
              })
            },
          })
          rows.push({ fileVersionId: uploaded.version.id, classification: entry.classification })
          updateEntry(entry.id, {
            status: 'uploaded',
            fileVersionId: uploaded.version.id,
            error: undefined,
            progressPercent: 100,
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
    return { complete, rows }
  }, [entries, projectId, updateEntry, uploadFile])

  return {
    entries,
    selectionErrors,
    isUploading,
    addFiles,
    clearSelectionErrors,
    setClassification,
    removeFile,
    uploadAll,
    reset,
  }
}

export type RelatedFileStaging = ReturnType<typeof useRelatedFileStaging>
