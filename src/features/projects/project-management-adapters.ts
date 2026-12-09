import {
  FileDeletionRuntimeError,
  createCommandTransport,
  createSubjectBoundSupabaseTransportAuthPort,
  deleteProjectsRuntime,
  fetchDeletionOperationRuntime,
  type CommandTransport,
  type DeletionOperationWire,
  type TransportRequest,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { ProjectCatalogIdentity } from './project-catalog-runtime-client'
import type { ProjectViewProject, ProjectViewProjectDetails } from './project-view-model'

export const PROJECT_DELETION_BATCH_SIZE = 100

export interface ProjectDeletePreview {
  projectCount: number
  definitionCount: number
  fileCount: number
  openThreadCount: number
}

export interface ProjectDeletionFailure {
  projectIds: string[]
  operationId: string
  message: string
}

export interface ProjectDeletionPending {
  projectIds: string[]
  operationId: string
  message?: string
}

export interface ProjectDeletionBatchResult {
  deletedIds: string[]
  pending: ProjectDeletionPending[]
  failures: ProjectDeletionFailure[]
}

// [17 stand-in] combine tree definitions, files and catalog open_threads in the browser · replace with a project deletion preview endpoint returning authoritative impact counts and terminology
export function projectDeletePreview(
  projects: readonly ProjectViewProject[],
  detailsByProject: Readonly<Record<string, ProjectViewProjectDetails>>,
): ProjectDeletePreview {
  return projects.reduce<ProjectDeletePreview>((preview, project) => {
    const details = detailsByProject[project.id]
    const definitionCount = details
      ? details.definitions.filter((definition) => definition.partId !== details.rootPartId).length
      : 0
    return {
      projectCount: preview.projectCount + 1,
      definitionCount: preview.definitionCount + definitionCount,
      fileCount: preview.fileCount + (details?.files.length ?? project.fileCount),
      openThreadCount: preview.openThreadCount + project.openThreads,
    }
  }, { projectCount: 0, definitionCount: 0, fileCount: 0, openThreadCount: 0 })
}

function sameIds(left: readonly string[], right: readonly string[]) {
  return [...new Set(left)].sort().join('\0') === [...new Set(right)].sort().join('\0')
}

function operationOutcome(
  operation: DeletionOperationWire,
  projectIds: string[],
  operationId: string,
): Pick<ProjectDeletionBatchResult, 'deletedIds' | 'pending' | 'failures'> {
  if (operation.target_kind !== 'projects' || !sameIds(operation.project_ids, projectIds)) {
    return {
      deletedIds: [],
      pending: [{ projectIds, operationId, message: 'The deletion status did not match the requested projects.' }],
      failures: [],
    }
  }
  if (operation.state === 'completed' || operation.state === 'object_cleanup_pending') {
    return { deletedIds: projectIds, pending: [], failures: [] }
  }
  if (operation.state === 'requested' || operation.state === 'relational_committed') {
    return { deletedIds: [], pending: [{ projectIds, operationId }], failures: [] }
  }
  return {
    deletedIds: [],
    pending: [],
    failures: [{ projectIds, operationId, message: 'The project deletion failed.' }],
  }
}

function scopedDeletionTransport(identity: ProjectCatalogIdentity, transport?: CommandTransport): CommandTransport {
  if (!identity.organizationId || !identity.userId) {
    throw new Error('Choose your organization before deleting projects.')
  }
  const base = transport ?? createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSubjectBoundSupabaseTransportAuthPort(identity.userId),
  })
  return {
    request: <TData, TBody = unknown>(request: TransportRequest<TBody>) => {
      const headers = new Headers(request.headers)
      headers.set('X-Kyumi-Organization-Id', identity.organizationId!)
      return base.request<TData, TBody>({ ...request, headers })
    },
  }
}

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

// [17 stand-in] split browser deletions into the API's 100-project batches and read back the same operation after uncertain transport outcomes · replace with POST /project-deletions accepting the complete selected set atomically plus GET /deletion-operations/{id} recovery
export async function deleteProjectsInCappedBatchesRuntime(
  identity: ProjectCatalogIdentity,
  projectIds: readonly string[],
  transport?: CommandTransport,
  operationIdFactory: () => string = () => crypto.randomUUID(),
): Promise<ProjectDeletionBatchResult> {
  const port = scopedDeletionTransport(identity, transport)
  const uniqueIds = [...new Set(projectIds)]
  const result: ProjectDeletionBatchResult = { deletedIds: [], pending: [], failures: [] }

  for (let offset = 0; offset < uniqueIds.length; offset += PROJECT_DELETION_BATCH_SIZE) {
    const batch = uniqueIds.slice(offset, offset + PROJECT_DELETION_BATCH_SIZE)
    const operationId = operationIdFactory()
    try {
      const operation = await deleteProjectsRuntime({ projectIds: batch, operationId }, port)
      const outcome = operationOutcome(operation, batch, operationId)
      result.deletedIds.push(...outcome.deletedIds)
      result.pending.push(...outcome.pending)
      result.failures.push(...outcome.failures)
    } catch (error) {
      if (error instanceof FileDeletionRuntimeError
        && (error.certainty === 'uncertain' || error.code === 'deletion_incomplete')) {
        try {
          const operation = await fetchDeletionOperationRuntime(operationId, undefined, port)
          const outcome = operationOutcome(operation, batch, operationId)
          result.deletedIds.push(...outcome.deletedIds)
          result.pending.push(...outcome.pending)
          result.failures.push(...outcome.failures)
        } catch (readError) {
          result.pending.push({
            projectIds: batch,
            operationId,
            message: message(readError, 'The deletion was sent, but its status could not be read.'),
          })
        }
      } else {
        result.failures.push({
          projectIds: batch,
          operationId,
          message: message(error, 'The project deletion failed.'),
        })
      }
    }
  }

  return result
}

// [17 stand-in] continue uncertain deletion operations by their original keys in the browser · replace with POST /project-deletions accepting the complete selected set atomically plus GET /deletion-operations/{id} recovery
export async function readPendingProjectDeletionsRuntime(
  identity: ProjectCatalogIdentity,
  pending: readonly ProjectDeletionPending[],
  transport?: CommandTransport,
): Promise<ProjectDeletionBatchResult> {
  const port = scopedDeletionTransport(identity, transport)
  const result: ProjectDeletionBatchResult = { deletedIds: [], pending: [], failures: [] }
  for (const item of pending) {
    try {
      const operation = await fetchDeletionOperationRuntime(item.operationId, undefined, port)
      const outcome = operationOutcome(operation, item.projectIds, item.operationId)
      result.deletedIds.push(...outcome.deletedIds)
      result.pending.push(...outcome.pending)
      result.failures.push(...outcome.failures)
    } catch (error) {
      result.pending.push({
        ...item,
        message: message(error, 'The deletion status could not be read.'),
      })
    }
  }
  return result
}
