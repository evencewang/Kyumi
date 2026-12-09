import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef } from 'react'
import {
  completeFileUploadAttemptRuntime,
  deleteProjectDraftRuntime,
  FileDraftRuntimeError,
  fetchCurrentProjectDraftRuntime,
  newRuntimeCommandIdentity,
  patchProjectDraftRuntime,
  removeDraftFileRuntime,
  reserveDraftFileRuntime,
  type RuntimeUploadProgress,
  type UploadReservationAttempt,
} from '@/features/project-draft'
import { assertProjectFileUploadSize, sha256Hex } from '@/features/_shared'
import { useAuth } from '@/hooks/use-auth'
import {
  sanitizeExtractedPartDetails,
  type ExtractedPartDetails,
} from '@/lib/draft-metadata'
import { AUTHENTICATION_REQUIRED_COPY } from '@/lib/ui-copy'
import type { Json } from '@/types/database'

export interface DraftFormFields {
  partName?: string
  projectNumber?: string
  revision?: string
  dueDate?: string
  material?: string
  process?: string
  surfaceFinish?: string
  environmentalConditions?: string
  criticalTolerances?: string
  notes?: string
  externalContactCompany?: string
  externalContactName?: string
  externalContactEmail?: string
}

/**
 * The explicit "Choose a fileset" selection, carried inside the existing
 * `form_fields` JSON as a typed array of draft-file ids (never a JSON
 * string, never a new column): the first Part's chosen files. Kept on its
 * own interface so the Designer's string-only surfaces keep compiling
 * unchanged while the selection UI lands.
 */
export interface DraftFilesetSelectionFields {
  selectedDraftFileIds?: string[]
}

export type NormalizedDraftFormFields = DraftFormFields & DraftFilesetSelectionFields

/** `other` only for a related file a new project takes (batch 03, 03h). */
export type DraftFileType = 'pdf' | 'image' | 'cad' | 'other'

/** The backend-reported creation mode; old-server projections without the
 * field default to legacy (no bootstrap association after finalize). */
export type ProjectCreationMode = 'legacy' | 'revisionless'

export function normalizeProjectCreationMode(value: unknown): ProjectCreationMode {
  return value === 'revisionless' ? 'revisionless' : 'legacy'
}

export interface ProjectDraftFile {
  id: string
  org_id: string
  draft_id: string
  user_id: string
  storage_path: string
  file_name: string
  file_size_bytes: number
  mime_type: string
  file_type: DraftFileType
  upload_order: number
  prepared_file_id: string | null
  prepared_file_version_id: string | null
  prepared_storage_path: string | null
  created_at: string
  updated_at: string
}

export interface ProjectDraft {
  id: string
  org_id: string
  user_id: string
  project_creation_mode: ProjectCreationMode
  template_id: string | null
  prepared_project_id: string | null
  prepared_at: string | null
  extracted: ExtractedPartDetails
  form_fields: NormalizedDraftFormFields
  created_at: string
  updated_at: string
  files: ProjectDraftFile[]
  representative_file: ProjectDraftFile | null
}

type LegacyDraftFormFields = DraftFormFields & {
  supplierCompany?: string
  supplierName?: string
  supplierEmail?: string
}

const DRAFT_FORM_FIELD_KEYS = [
  'partName',
  'projectNumber',
  'revision',
  'dueDate',
  'material',
  'process',
  'surfaceFinish',
  'environmentalConditions',
  'criticalTolerances',
  'notes',
  'externalContactCompany',
  'externalContactName',
  'externalContactEmail',
] as const satisfies ReadonlyArray<keyof DraftFormFields>

function pickDraftFormStrings(raw: NormalizedDraftFormFields | Json | null | undefined): NormalizedDraftFormFields {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}

  const source = raw as Record<string, unknown>
  const normalized: NormalizedDraftFormFields = {}

  for (const key of DRAFT_FORM_FIELD_KEYS) {
    const value = source[key]
    if (typeof value === 'string') {
      normalized[key] = value
    }
  }

  const selection = source.selectedDraftFileIds
  if (Array.isArray(selection)) {
    const ids = [...new Set(
      selection.filter((id): id is string => typeof id === 'string' && id.length > 0),
    )]
    if (ids.length > 0) normalized.selectedDraftFileIds = ids
  }

  return normalized
}

/** Normalizes the server-persisted form_fields JSON: string fields, the
 * legacy supplier-name mapping, and the typed fileset-selection array.
 * Exported for behavior tests; the selection UI stays with the Designer. */
export function normalizeDraftFormFields(raw: NormalizedDraftFormFields | Json | null | undefined): NormalizedDraftFormFields {
  const fields = raw as LegacyDraftFormFields | null | undefined
  const normalized = pickDraftFormStrings(raw)

  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return normalized
  }

  const {
    supplierCompany,
    supplierName,
    supplierEmail,
  } = fields

  return {
    ...normalized,
    externalContactCompany:
      normalized.externalContactCompany
      ?? (typeof supplierCompany === 'string' ? supplierCompany : undefined),
    externalContactName:
      normalized.externalContactName
      ?? (typeof supplierName === 'string' ? supplierName : undefined),
    externalContactEmail:
      normalized.externalContactEmail
      ?? (typeof supplierEmail === 'string' ? supplierEmail : undefined),
  }
}

const draftKey = (userId: string | undefined) => ['project-draft', userId ?? 'anon'] as const

function selectRepresentativeDraftFile(files: readonly ProjectDraftFile[]): ProjectDraftFile | null {
  return (
    files.find((file) => file.file_type === 'pdf')
    ?? files.find((file) => file.file_type === 'image')
    ?? files[0]
    ?? null
  )
}

function normalizeDraft(data: Record<string, unknown>, files: ProjectDraftFile[]): ProjectDraft {
  const orderedFiles = [...files].sort((a, b) =>
    a.upload_order - b.upload_order || a.created_at.localeCompare(b.created_at),
  )
  const representativeFile = selectRepresentativeDraftFile(orderedFiles)

  return {
    ...(data as unknown as Omit<ProjectDraft, 'files' | 'representative_file' | 'form_fields' | 'project_creation_mode'>),
    project_creation_mode: normalizeProjectCreationMode(data.project_creation_mode),
    extracted: sanitizeExtractedPartDetails(data.extracted),
    form_fields: normalizeDraftFormFields(data.form_fields as NormalizedDraftFormFields | Json | null | undefined),
    files: orderedFiles,
    representative_file: representativeFile,
  }
}

function inferDraftFileType(file: File, anyType = false): DraftFileType | null {
  const lowerName = file.name.toLowerCase()

  if (file.type === 'application/pdf' || lowerName.endsWith('.pdf')) return 'pdf'
  if (file.type === 'image/png' || file.type === 'image/jpeg' || /\.(png|jpe?g)$/i.test(lowerName)) {
    return 'image'
  }
  if (/\.(step|stp|iges|igs|stl|glb)$/i.test(lowerName)) return 'cad'

  // A related file may be any type; the server judges the name (R336).
  return anyType ? 'other' : null
}

function getDraftUploadMimeType(file: File, fileType: DraftFileType): string {
  if (fileType === 'pdf') return 'application/pdf'
  if (fileType === 'cad') return 'application/octet-stream'
  return file.type || 'application/octet-stream'
}

export interface PrepareFreshProjectDraftResult {
  existingDraft: ProjectDraft | null
}

const freshDraftDeletions = new Map<string, { draftId: string; operationId: string }>()

/** Inspects the server's single current draft before a new creation starts.
 * Deletion requires the user's explicit in-product choice and retains one
 * operation identity through uncertain retries.
 */
export function usePrepareFreshProjectDraft() {
  const queryClient = useQueryClient()
  const { session } = useAuth()
  const userId = session?.user.id

  return useMutation({
    mutationFn: async (
      input?: { discardExistingDraftId?: string },
    ): Promise<PrepareFreshProjectDraftResult> => {
      if (!userId) throw new Error(AUTHENTICATION_REQUIRED_COPY)
      const key = draftKey(userId)
      // [17 stand-in] inspect and ask before replacing the API's one current draft per user · replace with independent project-draft identities plus explicit completion and resumption endpoints
      if (!input?.discardExistingDraftId) {
        const current = await fetchCurrentProjectDraftRuntime()
        if (!current) {
          queryClient.setQueryData(key, null)
          return { existingDraft: null }
        }
        const normalized = normalizeDraft(current, current.files as ProjectDraftFile[])
        queryClient.setQueryData(key, normalized)
        return { existingDraft: normalized }
      }

      const deletionKey = `${userId}:${input.discardExistingDraftId}`
      let deletion = freshDraftDeletions.get(deletionKey)
      if (!deletion) {
        const current = await fetchCurrentProjectDraftRuntime()
        if (!current) {
          queryClient.setQueryData(key, null)
          return { existingDraft: null }
        }
        if (current.id !== input.discardExistingDraftId) {
          const normalized = normalizeDraft(current, current.files as ProjectDraftFile[])
          queryClient.setQueryData(key, normalized)
          return { existingDraft: normalized }
        }
        deletion = { draftId: current.id, operationId: crypto.randomUUID() }
        freshDraftDeletions.set(deletionKey, deletion)
      }

      try {
        await deleteProjectDraftRuntime(deletion)
        freshDraftDeletions.delete(deletionKey)
        queryClient.setQueryData(key, null)
        return { existingDraft: null }
      } catch (error) {
        if (error instanceof FileDraftRuntimeError && error.certainty === 'definite') {
          freshDraftDeletions.delete(deletionKey)
        }
        throw error
      }
    },
  })
}

/**
 * Uploads one file into the project-drafts bucket and records it as an item in
 * the draft file collection. Existing draft files are preserved.
 */
export function useUploadDraftFile() {
  const queryClient = useQueryClient()
  const { session } = useAuth()
  const userId = session?.user.id
  const uploadAttemptsRef = useRef(new Map<string, UploadReservationAttempt>())

  return useMutation({
    mutationFn: async (
      input: File | {
        file: File
        replaceDraftFileId?: string
        onUploadProgress?: (progress: RuntimeUploadProgress) => void
        /** A related file of any type (batch 03, 03h); others refuse unknown types. */
        anyType?: boolean
      },
    ): Promise<ProjectDraftFile> => {
      if (!userId) throw new Error(AUTHENTICATION_REQUIRED_COPY)

      const file = input instanceof File ? input : input.file
      const replaceDraftFileId = input instanceof File ? undefined : input.replaceDraftFileId
      const onUploadProgress = input instanceof File ? undefined : input.onUploadProgress
      const anyType = input instanceof File ? false : input.anyType === true
      assertProjectFileUploadSize(file)

      const fileType = inferDraftFileType(file, anyType)
      if (!fileType) {
        throw new Error('Unsupported file type. Upload PDF, PNG, JPEG, STEP, IGES, STL, or GLB files.')
      }

      const key = draftKey(userId)
      const existing = queryClient.getQueryData<ProjectDraft | null>(key) ?? null
      const mimeType = getDraftUploadMimeType(file, fileType)
      const uploadBody = new Blob([file], { type: mimeType })
      const checksumSha256 = await sha256Hex(file)

      let draftId = existing?.id
      if (!draftId) {
        const created = await patchProjectDraftRuntime({
          operationId: crypto.randomUUID(),
          command: {},
        })
        draftId = created.id
        queryClient.setQueryData(
          key,
          normalizeDraft(created, created.files as ProjectDraftFile[]),
        )
      }

      const intentKey = JSON.stringify([
        draftId,
        file.name,
        file.size,
        file.type,
        file.lastModified,
        fileType,
        replaceDraftFileId,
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
          attempt.reservation = await reserveDraftFileRuntime({
            draftId,
            identity: attempt.identity,
            fileName: file.name,
            fileType,
            contentType: mimeType,
            sizeBytes: file.size,
            checksumSha256,
            replaceDraftFileId,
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
        file: uploadBody,
        contentType: mimeType,
        ...(onUploadProgress ? { onUploadProgress } : {}),
      })
      if (finalized.owner_kind !== 'project_draft_file' || !finalized.draft_file) {
        throw new Error('Draft upload returned an invalid result')
      }
      uploadAttemptsRef.current.delete(intentKey)
      const inserted = finalized.draft_file as ProjectDraftFile
      if (!finalized.draft) {
        throw new Error('Draft upload returned an invalid result')
      }
      const runtimeDraft = normalizeDraft(
        finalized.draft,
        finalized.draft.files as ProjectDraftFile[],
      )
      queryClient.setQueryData(key, runtimeDraft)
      return inserted
    },
  })
}

export function useRemoveDraftFile() {
  const queryClient = useQueryClient()
  const { session } = useAuth()
  const userId = session?.user.id

  return useMutation({
    mutationFn: async (draftFile: ProjectDraftFile): Promise<void> => {
      if (!userId) throw new Error(AUTHENTICATION_REQUIRED_COPY)

      const data = await removeDraftFileRuntime({
        draftId: draftFile.draft_id,
        draftFileId: draftFile.id,
      })
      queryClient.setQueryData(draftKey(userId), normalizeDraft(data, data.files as ProjectDraftFile[]))
    },
  })
}

/**
 * Delete the user's draft row and every draft storage object. Used for
 * "Start over" and clear-all actions.
 */
export function useClearDraft() {
  const queryClient = useQueryClient()
  const { session } = useAuth()
  const userId = session?.user.id

  return useMutation({
    mutationFn: async (): Promise<void> => {
      if (!userId) return
      const key = draftKey(userId)
      const existing = queryClient.getQueryData<ProjectDraft | null>(key) ?? null
      if (existing) {
        await deleteProjectDraftRuntime({
          draftId: existing.id,
          operationId: crypto.randomUUID(),
        })
      }
    },
    onSuccess: () => {
      if (userId) queryClient.setQueryData(draftKey(userId), null)
    },
  })
}
