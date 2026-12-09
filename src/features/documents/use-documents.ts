import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { toProjectPermissionAppError } from '@/features/_shared'
import { useAuth } from '@/hooks/use-auth'
import {
  assertAuthIdentityUnchanged,
  authIdentityChanged,
  captureAuthIdentity,
} from '@/lib/auth-identity'
import { saveBlobToDisk } from '@/lib/download-file'
import { AUTHENTICATION_REQUIRED_COPY } from '@/lib/ui-copy'

import {
  downloadDocumentRuntime,
  fetchDocumentsRuntime,
  uploadDocumentRuntime,
} from './document-runtime-client'

export type DocumentCategory = 'Engineering' | 'Quality' | 'Commercial'

export interface DocumentRow {
  id: string
  project_id: string
  file_version_id: string | null
  file_name: string
  category: DocumentCategory
  revision: string | null
  uploaded_by: string | null
  status: 'Draft' | 'Shared' | 'In Review' | 'Signed'
  storage_path: string | null
  created_at: string
  uploader_name: string
  project_name: string | null
  download_available?: boolean
}

function runtimeRow(document: Awaited<ReturnType<typeof fetchDocumentsRuntime>>[number]): DocumentRow {
  return { ...document, storage_path: null }
}

export function useProjectDocuments(projectId: string | undefined) {
  return useQuery({
    queryKey: ['documents', 'project', projectId],
    queryFn: async ({ signal }): Promise<DocumentRow[]> => (
      (await fetchDocumentsRuntime({ projectId: projectId!, signal })).map(runtimeRow)
    ),
    enabled: !!projectId,
  })
}

export function useAllDocuments(enabled: boolean) {
  return useQuery({
    queryKey: ['documents', 'all'],
    enabled,
    queryFn: async ({ signal }): Promise<DocumentRow[]> => (
      (await fetchDocumentsRuntime({ signal })).map(runtimeRow)
    ),
  })
}

export interface UploadDocumentInput {
  projectId: string
  file: File
  category: DocumentCategory
  revision?: string
}

export function useUploadDocument() {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async ({ projectId, file, category, revision }: UploadDocumentInput) => {
      const identity = captureAuthIdentity()
      if (!user?.id) throw new Error(AUTHENTICATION_REQUIRED_COPY)
      try {
        const uploaded = await uploadDocumentRuntime({
          projectId,
          file,
          category,
          revision,
          operationId: crypto.randomUUID(),
        })
        assertAuthIdentityUnchanged(identity)
        return uploaded
      } catch (error) {
        throw toProjectPermissionAppError(error, 'files.write', 'Upload failed.')
      }
    },
    onMutate: () => captureAuthIdentity(),
    onSuccess: (_data, _variables, identity) => {
      if (authIdentityChanged(identity)) return
      void queryClient.invalidateQueries({ queryKey: ['documents'] })
    },
  })
}

export function useDownloadDocument() {
  return useMutation({
    mutationFn: async (document: Pick<DocumentRow, 'id' | 'file_name' | 'storage_path' | 'download_available'>) => {
      const identity = captureAuthIdentity()
      if (!(document.download_available ?? Boolean(document.storage_path))) {
        throw new Error('This controlled document has no stored file to download.')
      }
      const downloaded = await downloadDocumentRuntime(document.id)
      assertAuthIdentityUnchanged(identity)
      saveBlobToDisk(downloaded.fileName, downloaded.blob)
    },
  })
}
