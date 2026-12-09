import { useCallback, useRef, useState } from 'react'

import { isProjectAssemblyFile } from '@/features/_shared'
import type { MasterNodeTreeProjectImport } from '@/features/master-node-tree'
import {
  importProjectFileRuntime,
  projectCreationErrorCode,
  type ProjectInitialFile,
} from '@/features/project-draft'
import { useFiles } from '@/hooks/use-files'
import { usePrepareFreshProjectDraft, useUploadDraftFile } from '@/hooks/use-project-draft'

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

/**
 * The workspace of a project that is still importing its STEP (R286, R292):
 * the stage names the file while it imports, and after a failed import it
 * offers the wizard's two doors, Replace file and Add later, through
 * `POST /projects/{id}/import`. The freshness hook re-reads the project on
 * `project.updated.v1`, so the line goes once the project turns active.
 */
export function useWorkspaceProjectImport({
  projectId,
  project,
  refetchProject,
}: {
  projectId: string | undefined
  project: unknown
  refetchProject: () => Promise<unknown>
}): MasterNodeTreeProjectImport | undefined {
  const row = project && typeof project === 'object'
    ? project as { status?: unknown; import_state?: unknown; name?: unknown }
    : undefined
  const creating = row?.status === 'creating'
  const projectName = typeof row?.name === 'string' ? row.name.trim() : ''
  const files = useFiles(creating ? projectId : undefined)
  const prepareFreshDraft = usePrepareFreshProjectDraft()
  const uploadDraftFile = useUploadDraftFile()
  const [sending, setSending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The same request keeps its operation id, so a retry is the same command.
  const operation = useRef<{ key: string; id: string } | null>(null)

  const send = useCallback(async (initialFile: ProjectInitialFile | null, fileName: string | null) => {
    if (!projectId) return
    const key = JSON.stringify([projectId, initialFile])
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() }
    try {
      await importProjectFileRuntime({ projectId, initialFile, operationId: operation.current.id })
    } catch (cause) {
      const code = projectCreationErrorCode(cause)
      // The import ended meanwhile: where the project stands decides.
      if (code !== 'PROJECT_NOT_IMPORTING') {
        setError(code === 'VALIDATION_ERROR' && fileName ? `${fileName} is not a STEP file.` : message(cause, 'The file could not be imported.'))
      }
    }
    await refetchProject()
  }, [projectId, refetchProject])

  const replaceFile = useCallback(async (file: File) => {
    setError(null)
    if (!isProjectAssemblyFile(file)) {
      setError(`${file.name} is not a STEP file.`)
      return
    }
    setSending(`Replacing ${file.name}`)
    try {
      // The project took the earlier draft file; a fresh draft carries this one.
      const preparation = await prepareFreshDraft.mutateAsync(undefined)
      if (preparation.existingDraft) {
        const discarded = await prepareFreshDraft.mutateAsync({ discardExistingDraftId: preparation.existingDraft.id })
        // Another draft took its place under us: stop, as the wizard does,
        // rather than upload into a draft that is not this one (R23, R24).
        if (discarded.existingDraft) {
          setError('The current draft changed. Review it before starting a new project.')
          return
        }
      }
      const uploaded = await uploadDraftFile.mutateAsync({ file })
      await send({ draftId: uploaded.draft_id, draftFileId: uploaded.id }, file.name)
    } catch (cause) {
      setError(message(cause, 'Upload failed.'))
    } finally {
      setSending(null)
    }
  }, [prepareFreshDraft, send, uploadDraftFile])

  const addLater = useCallback(async () => {
    setError(null)
    setSending(projectName ? `Creating ${projectName}` : 'Creating')
    try {
      await send(null, null)
    } finally {
      setSending(null)
    }
  }, [projectName, send])

  if (!creating) return undefined
  const model = [...(files.data ?? [])]
    .filter((file) => file.file_type === 'cad')
    .sort((left, right) => right.created_at.localeCompare(left.created_at))[0]
  return {
    state: row?.import_state === 'failed' ? 'failed' : 'importing',
    fileName: model?.name ?? null,
    pending: files.isPending,
    sending,
    error,
    onReplaceFile: (file) => { void replaceFile(file) },
    onAddLater: () => { void addLater() },
  }
}
