import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { projectPermissionErrorMessage, type DeletionOperationWire } from '@/features/_shared'
import {
  type ProjectSummary,
  useUpdateProject,
} from '@/hooks/use-projects'
import {
  projectDeletionRuntime,
  ProjectDeletionRuntimeError,
  sameProjectDeleteIds,
  type ProjectDeletePreview,
} from './project-deletion-runtime-client'
import type { ProjectCatalogIdentity } from './project-catalog-runtime-client'
import type { ProjectViewProject } from './project-view-model'

export interface ProjectDeleteTarget {
  id: string
  name: string
  project?: ProjectViewProject
}

export type ProjectRenameTarget = Pick<ProjectSummary, 'id' | 'name'>

export interface ProjectDeleteOutcome {
  operationId: string
  projectIds: string[]
  state: DeletionOperationWire['state'] | 'checking'
}

interface PendingDeleteOperation {
  operationId: string
  projectIds: string[]
}

function deletionStorageKey(identity: ProjectCatalogIdentity) {
  return `kyumi:pending-project-deletions:${JSON.stringify([identity.userId ?? null, identity.organizationId ?? null])}`
}

function seenStorageKey(identity: ProjectCatalogIdentity) {
  return `kyumi:last-project-deletion:${JSON.stringify([identity.userId ?? null, identity.organizationId ?? null])}`
}

function pendingDeletions(identity: ProjectCatalogIdentity): PendingDeleteOperation[] {
  const raw = window.sessionStorage.getItem(deletionStorageKey(identity))
  if (!raw) return []
  const values: unknown = JSON.parse(raw)
  if (!Array.isArray(values) || values.some((value) => !value || typeof value !== 'object'
    || typeof value.operationId !== 'string' || !value.operationId || !Array.isArray(value.projectIds)
    || !value.projectIds.length
    || value.projectIds.some((id: unknown) => typeof id !== 'string' || !id)
    || new Set(value.projectIds).size !== value.projectIds.length)) {
    throw new ProjectDeletionRuntimeError('Stored deletion status could not be read.', 'DELETE_PENDING_UNVERIFIED')
  }
  return values as PendingDeleteOperation[]
}

function storePendingDeletion(identity: ProjectCatalogIdentity, item: PendingDeleteOperation) {
  const previous = pendingDeletions(identity).filter((candidate) => candidate.operationId !== item.operationId)
  window.sessionStorage.setItem(deletionStorageKey(identity), JSON.stringify([...previous, item]))
}

function clearPendingDeletion(identity: ProjectCatalogIdentity, operationId: string) {
  window.sessionStorage.setItem(deletionStorageKey(identity), JSON.stringify(
    pendingDeletions(identity).filter((candidate) => candidate.operationId !== operationId),
  ))
}

function deletionCommitted(state: ProjectDeleteOutcome['state']) {
  return state === 'relational_committed' || state === 'object_cleanup_pending' || state === 'completed'
}

function overlappingProjectDeleteIds(left: readonly string[], right: readonly string[]) {
  const selected = new Set(right)
  return left.some((id) => selected.has(id))
}

function markDeletionSeen(identity: ProjectCatalogIdentity, operation: DeletionOperationWire) {
  try {
    const key = seenStorageKey(identity)
    const seen = `${operation.operation_id}:${operation.state}`
    const previous: unknown = JSON.parse(window.sessionStorage.getItem(key) ?? '[]')
    const seenStates = Array.isArray(previous) ? previous.filter((value): value is string => typeof value === 'string') : []
    if (seenStates.includes(seen)) return false
    window.sessionStorage.setItem(key, JSON.stringify([...seenStates, seen].slice(-20)))
  } catch { /* a failed local notification marker must not hide a server receipt */ }
  return true
}

function deletionOutcome(operation: DeletionOperationWire): ProjectDeleteOutcome {
  return { operationId: operation.operation_id, projectIds: operation.project_ids, state: operation.state }
}

function deleteErrorMessage(error: unknown) {
  if (error instanceof ProjectDeletionRuntimeError) {
    if (error.code === 'PROJECT_DELETE_IMPACT_CHANGED') {
      return 'Project contents changed. Review the updated impact and confirm deletion again.'
    }
    if (error.code === 'PROJECT_DELETE_SHARED_CONTENT') {
      return 'Some content is still used by a project outside this selection. Archive instead or remove those references before deleting.'
    }
    if (error.code === 'PROJECT_DELETE_STRUCTURE_UNAVAILABLE') {
      return 'Project structure could not be inspected. Nothing was deleted.'
    }
  }
  return error instanceof Error && error.message ? error.message : 'Could not delete the selected projects.'
}

export function useProjectActionsTool({
  onDeleteSuccess,
  onRenameSuccess,
  identity,
}: {
  onDeleteSuccess?: (deletedIds: string[]) => void
  onRenameSuccess?: (projectId: string) => void
  identity?: ProjectCatalogIdentity
} = {}) {
  const [deleteTargets, setDeleteTargets] = useState<ProjectDeleteTarget[]>([])
  const [deletePreview, setDeletePreview] = useState<ProjectDeletePreview | null>(null)
  const [deletePreviewLoading, setDeletePreviewLoading] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [deleteOutcome, setDeleteOutcome] = useState<ProjectDeleteOutcome | null>(null)
  const [deletePending, setDeletePending] = useState(false)
  const [deletedProjectIds, setDeletedProjectIds] = useState<string[]>([])
  const previewRequest = useRef(0)
  const deletePendingRef = useRef(false)
  const onDeleteSuccessRef = useRef(onDeleteSuccess)
  const [renameTarget, setRenameTarget] = useState<ProjectRenameTarget | null>(null)
  const [renameError, setRenameError] = useState<string | null>(null)
  const updateProject = useUpdateProject()
  const organizationId = identity?.organizationId
  const userId = identity?.userId
  const accessContext = identity?.accessContext
  const scopeKey = JSON.stringify([userId ?? null, organizationId ?? null, accessContext ?? null])
  const activeScope = useRef(scopeKey)

  useEffect(() => { onDeleteSuccessRef.current = onDeleteSuccess }, [onDeleteSuccess])

  useEffect(() => {
    if (activeScope.current === scopeKey) return
    activeScope.current = scopeKey
    previewRequest.current += 1
    deletePendingRef.current = false
    queueMicrotask(() => {
      if (activeScope.current !== scopeKey) return
      setDeleteTargets([])
      setDeletePreview(null)
      setDeleteOutcome(null)
      setDeleteError(null)
      setDeletePreviewLoading(false)
      setDeletePending(false)
    })
  }, [scopeKey])

  useEffect(() => {
    if (!userId || !organizationId) return
    const scope: ProjectCatalogIdentity = { userId, organizationId, accessContext: accessContext ?? '' }
    let active = true
    const runtime = projectDeletionRuntime(scope)
    const report = (operation: DeletionOperationWire) => {
      if (!active || operation.target_kind !== 'projects') return
      if (deletionCommitted(operation.state)) {
        try { clearPendingDeletion(scope, operation.operation_id) } catch { /* discovery remains server-backed */ }
        onDeleteSuccessRef.current?.(operation.project_ids)
      } else if (operation.state === 'requested') {
        try { storePendingDeletion(scope, deletionOutcome(operation)) } catch { /* status remains server-backed */ }
      }
      if (!markDeletionSeen(scope, operation)) return
      if (deletionCommitted(operation.state)) {
        toast.success(operation.state === 'completed'
          ? `Deleted ${operation.project_ids.length} project${operation.project_ids.length === 1 ? '' : 's'}.`
          : `Deleted ${operation.project_ids.length} project${operation.project_ids.length === 1 ? '' : 's'}. File cleanup is pending.`)
      } else if (operation.state === 'requested') {
        toast.info('A project deletion is still being checked.')
      } else if (operation.state === 'failed') {
        toast.error('A project deletion did not complete. Review the selection before trying again.')
      }
    }
    void (async () => {
      try {
        const local = pendingDeletions(scope)
        for (const item of local) {
          try { report(await runtime.operation(item.operationId, item.projectIds)) } catch { /* discovery below may still recover */ }
        }
        const recent = await runtime.recentOperations()
        const latest = recent.find((operation) => operation.target_kind === 'projects')
        if (latest) report(latest)
      } catch { /* catalog remains usable; confirmation checks discovery again */ }
    })()
    return () => { active = false }
  }, [userId, organizationId, accessContext])

  const handleDeleteOperation = (operation: DeletionOperationWire): boolean => {
    const outcome = deletionOutcome(operation)
    if (deletionCommitted(operation.state)) {
      try { clearPendingDeletion(identity!, operation.operation_id) } catch { /* server receipt remains authoritative */ }
      setDeletedProjectIds(operation.project_ids)
      onDeleteSuccess?.(operation.project_ids)
      if (markDeletionSeen(identity!, operation)) toast.success(operation.state === 'completed'
        ? `Deleted ${operation.project_ids.length} project${operation.project_ids.length === 1 ? '' : 's'}.`
        : `Deleted ${operation.project_ids.length} project${operation.project_ids.length === 1 ? '' : 's'}. File cleanup is pending.`)
      previewRequest.current += 1
      setDeleteTargets([])
      setDeletePreview(null)
      setDeleteOutcome(null)
      setDeleteError(null)
      setDeletePreviewLoading(false)
      deletePendingRef.current = false
      setDeletePending(false)
      return true
    }
    if (operation.state === 'requested') {
      try { storePendingDeletion(identity!, outcome) } catch { /* discovery remains server-backed */ }
      setDeletePreview(null)
      setDeleteOutcome(outcome)
      setDeleteError(null)
      return true
    }
    try { clearPendingDeletion(identity!, operation.operation_id) } catch { /* failed receipt remains server-backed */ }
    setDeleteOutcome(null)
    return false
  }

  const requestDelete = (targets: ProjectDeleteTarget[]) => {
    setDeleteTargets(targets)
    setDeleteOutcome(null)
    setDeleteError(null)
    setDeletePreview(null)
    const request = previewRequest.current + 1
    previewRequest.current = request
    if (!identity?.userId || !identity.organizationId) {
      setDeletePreviewLoading(false)
      setDeleteError('Choose your organization before deleting projects.')
      return
    }
    const scope = identity
    const ids = [...new Set(targets.map((target) => target.id))]
    if (!ids.length || ids.length !== targets.length) {
      setDeletePreviewLoading(false)
      setDeleteError('The project selection could not be verified.')
      return
    }
    setDeletePreviewLoading(true)
    void (async () => {
      const runtime = projectDeletionRuntime(scope)
      try {
        const localMatches = pendingDeletions(scope).filter((item) => overlappingProjectDeleteIds(item.projectIds, ids))
        for (const local of localMatches) {
          try {
            const operation = await runtime.operation(local.operationId, local.projectIds)
            if (previewRequest.current !== request) return
            if (handleDeleteOperation(operation)) return
          } catch (error) {
            if (previewRequest.current !== request) return
            setDeleteOutcome({ ...local, state: 'checking' })
            setDeleteError(deleteErrorMessage(error))
            return
          }
        }
        const recent = await runtime.recentOperations()
        if (previewRequest.current !== request) return
        const overlapping = recent.filter((operation) => overlappingProjectDeleteIds(operation.project_ids, ids))
        const match = overlapping.find((operation) => operation.state !== 'failed') ?? overlapping[0]
        if (match && handleDeleteOperation(match)) return
        const preview = await runtime.preview(ids)
        if (previewRequest.current !== request) return
        setDeletePreview(preview)
        if (match?.state === 'failed') setDeleteError('A previous deletion failed. Review this fresh impact before confirming again.')
      } catch (error) {
        if (previewRequest.current === request) setDeleteError(deleteErrorMessage(error))
      } finally {
        if (previewRequest.current === request) setDeletePreviewLoading(false)
      }
    })()
  }

  const dismissDelete = () => {
    previewRequest.current += 1
    setDeleteTargets([])
    setDeletePreview(null)
    setDeleteError(null)
    setDeleteOutcome(null)
  }

  const confirmDelete = async () => {
    if (deletePendingRef.current || !identity?.userId || !identity.organizationId) return
    const ids = [...new Set(deleteTargets.map((target) => target.id))]
    if (!ids.length || (deletePreview && !sameProjectDeleteIds(deletePreview.projectIds, ids))) {
      setDeleteError('The selected projects changed. Open Delete again to review them.')
      return
    }
    if (!deleteOutcome && !deletePreview) {
      setDeleteError('The full project impact must be checked before deletion.')
      return
    }
    const scope = identity
    const runtime = projectDeletionRuntime(scope)
    const request = previewRequest.current
    deletePendingRef.current = true
    setDeletePending(true)
    setDeleteError(null)
    try {
      if (deleteOutcome) {
        const operation = await runtime.operation(deleteOutcome.operationId, deleteOutcome.projectIds)
        if (previewRequest.current !== request) return
        if (!handleDeleteOperation(operation)) {
          setDeletePreview(null)
          setDeleteError('The deletion did not complete. Open Delete again for a fresh preview.')
        }
        return
      }
      const preview = deletePreview!
      const operationId = crypto.randomUUID()
      storePendingDeletion(scope, { operationId, projectIds: preview.projectIds })
      try {
        const operation = await runtime.confirm(preview, operationId)
        if (previewRequest.current !== request) return
        if (!handleDeleteOperation(operation)) {
          setDeletePreview(null)
          setDeleteError('The deletion did not complete. Open Delete again for a fresh preview.')
        }
      } catch (error) {
        if (previewRequest.current !== request) return
        const code = error instanceof ProjectDeletionRuntimeError ? error.code : null
        if (code === 'PROJECT_DELETE_IMPACT_CHANGED') {
          clearPendingDeletion(scope, operationId)
          setDeletePreview(null)
          setDeletePreviewLoading(true)
          try {
            const next = await runtime.preview(ids)
            if (previewRequest.current !== request) return
            setDeletePreview(next)
            setDeleteError(deleteErrorMessage(error))
          } catch (previewError) {
            if (previewRequest.current === request) setDeleteError(deleteErrorMessage(previewError))
          } finally {
            if (previewRequest.current === request) setDeletePreviewLoading(false)
          }
        } else if (code === 'PROJECT_DELETE_SHARED_CONTENT' || code === 'PROJECT_DELETE_STRUCTURE_UNAVAILABLE'
          || (error instanceof ProjectDeletionRuntimeError && error.certainty === 'definite')) {
          clearPendingDeletion(scope, operationId)
          setDeletePreview(null)
          setDeleteError(deleteErrorMessage(error))
        } else {
          try {
            const operation = await runtime.operation(operationId, ids)
            if (previewRequest.current !== request) return
            if (!handleDeleteOperation(operation)) {
              setDeletePreview(null)
              setDeleteError('The deletion did not complete. Open Delete again for a fresh preview.')
            }
          } catch {
            if (previewRequest.current !== request) return
            setDeletePreview(null)
            setDeleteOutcome({ operationId, projectIds: ids, state: 'checking' })
            setDeleteError('The deletion result is unknown. Check status before taking another action.')
          }
        }
      }
    } catch (error) {
      if (previewRequest.current === request) setDeleteError(deleteErrorMessage(error))
    } finally {
      if (previewRequest.current === request) {
        deletePendingRef.current = false
        setDeletePending(false)
      }
    }
  }

  const requestRename = (project: ProjectRenameTarget) => {
    updateProject.reset()
    setRenameError(null)
    setRenameTarget(project)
  }

  const dismissRename = () => {
    if (updateProject.isPending) return
    updateProject.reset()
    setRenameError(null)
    setRenameTarget(null)
  }

  const confirmRename = async (name: string) => {
    if (!renameTarget) return
    try {
      await updateProject.mutateAsync({ projectId: renameTarget.id, name })
      toast.success('Project renamed.')
      onRenameSuccess?.(renameTarget.id)
      dismissRename()
    } catch (error) {
      const message = projectPermissionErrorMessage(
        error,
        'project.update',
        'Could not rename the project.',
      )
      setRenameError(message)
      toast.error(message)
    }
  }

  return {
    confirmDelete,
    confirmRename,
    deleteError,
    deleteIsPending: deletePending,
    deleteOutcome,
    deletePreview,
    deletePreviewLoading,
    deleteTargets,
    deletedProjectIds,
    dismissDelete,
    dismissRename,
    renameError,
    renameIsPending: updateProject.isPending,
    renameTarget,
    requestDelete,
    requestRename,
  }
}
