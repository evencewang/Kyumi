import {
  createCommandTransport,
  createSubjectBoundSupabaseTransportAuthPort,
  type CommandTransport,
  type DeletionOperationWire,
  type TransportMethod,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { ProjectCatalogIdentity } from './project-catalog-runtime-client'

type PreviewWire = components['schemas']['ProjectDeletionPreview']

export interface ProjectDeletePreview {
  projectIds: string[]
  projectCount: number
  definitionCount: number
  fileCount: number
  openThreadCount: number
  impactToken: string
}

export class ProjectDeletionRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(message: string, code: string, certainty: 'definite' | 'uncertain' = 'definite') {
    super(message)
    this.name = 'ProjectDeletionRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

export function sameProjectDeleteIds(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length || new Set(left).size !== left.length
    || new Set(right).size !== right.length) return false
  const sortedRight = [...right].sort()
  return [...left].sort().every((id, index) => id === sortedRight[index])
}

function requirePreview(value: PreviewWire, projectIds: string[]): ProjectDeletePreview {
  if (!value || !Array.isArray(value.project_ids)
    || !sameProjectDeleteIds(value.project_ids, projectIds)
    || value.project_count !== projectIds.length
    || !Number.isInteger(value.parts) || value.parts < 0
    || !Number.isInteger(value.files) || value.files < 0
    || !Number.isInteger(value.open_threads) || value.open_threads < 0
    || !/^[a-f0-9]{64}$/i.test(value.impact_token)) {
    throw new ProjectDeletionRuntimeError('The deletion preview could not be verified.', 'DELETE_PREVIEW_UNVERIFIED')
  }
  return {
    projectIds: [...value.project_ids],
    projectCount: value.project_count,
    definitionCount: value.parts,
    fileCount: value.files,
    openThreadCount: value.open_threads,
    impactToken: value.impact_token,
  }
}

function requireOperation(value: DeletionOperationWire, operationId: string, projectIds: string[]) {
  if (!value || value.operation_id !== operationId || value.target_kind !== 'projects'
    || !Array.isArray(value.project_ids) || !sameProjectDeleteIds(value.project_ids, projectIds)
    || !['requested', 'relational_committed', 'object_cleanup_pending', 'completed', 'failed'].includes(value.state)) {
    throw new ProjectDeletionRuntimeError('The deletion result could not be verified.', 'DELETE_RESULT_UNVERIFIED', 'uncertain')
  }
  return value
}

export function projectDeletionRuntime(identity: ProjectCatalogIdentity, transport?: CommandTransport) {
  const { organizationId, userId } = identity
  const port = transport ?? createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSubjectBoundSupabaseTransportAuthPort(userId ?? ''),
  })
  async function request<T>(method: TransportMethod, path: string, body?: unknown, operationId?: string): Promise<T> {
    if (!organizationId || !userId) {
      throw new ProjectDeletionRuntimeError('Choose your organization before deleting projects.', 'DELETE_CONTEXT_MISSING')
    }
    const result = await port.request<T>({
      method,
      path,
      body,
      headers: { 'X-Kyumi-Organization-Id': organizationId },
      ...(operationId ? { operationId, idempotencyKey: operationId } : {}),
    })
    if (!result.ok) throw new ProjectDeletionRuntimeError(
      result.message,
      result.code,
      result.certainty === 'uncertain' || (method === 'POST' && result.code === 'invalid_response')
        ? 'uncertain' : 'definite',
    )
    return result.data
  }

  return {
    preview: async (projectIds: string[]) => requirePreview(
      await request<PreviewWire>('POST', '/project-deletions/preview', { project_ids: projectIds }),
      projectIds,
    ),
    confirm: async (preview: ProjectDeletePreview, operationId: string) => requireOperation(
      await request<DeletionOperationWire>(
        'POST', '/project-deletions/confirmed',
        { project_ids: preview.projectIds, impact_token: preview.impactToken }, operationId,
      ),
      operationId, preview.projectIds,
    ),
    operation: async (operationId: string, projectIds: string[]) => requireOperation(
      await request<DeletionOperationWire>('GET', `/deletion-operations/${encodeURIComponent(operationId)}`),
      operationId, projectIds,
    ),
    recentOperations: async () => {
      const operations = await request<DeletionOperationWire[]>('GET', '/deletion-operations')
      if (!Array.isArray(operations)) {
        throw new ProjectDeletionRuntimeError('The deletion status could not be read.', 'DELETE_DISCOVERY_UNVERIFIED')
      }
      const projects: DeletionOperationWire[] = []
      for (const operation of operations) {
        if (!operation || typeof operation !== 'object') {
          throw new ProjectDeletionRuntimeError('The deletion status could not be verified.', 'DELETE_DISCOVERY_UNVERIFIED')
        }
        if (operation.target_kind === 'file') continue
        if (operation.target_kind !== 'projects') {
          throw new ProjectDeletionRuntimeError('The deletion status could not be verified.', 'DELETE_DISCOVERY_UNVERIFIED')
        }
        if (typeof operation.operation_id !== 'string' || !operation.operation_id
          || !Array.isArray(operation.project_ids) || !operation.project_ids.length
          || operation.project_ids.some((id) => typeof id !== 'string' || !id)
          || new Set(operation.project_ids).size !== operation.project_ids.length
          || !['requested', 'relational_committed', 'object_cleanup_pending', 'completed', 'failed'].includes(operation.state)) {
          throw new ProjectDeletionRuntimeError('The deletion status could not be verified.', 'DELETE_DISCOVERY_UNVERIFIED')
        }
        projects.push(operation)
      }
      return projects
    },
  }
}
