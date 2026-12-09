import { createCommandTransport, createSubjectBoundSupabaseTransportAuthPort, type CommandTransport, type TransportMethod } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { ProjectCatalogIdentity } from './project-catalog-runtime-client'

import type { components } from '@/features/_shared'

export type ProjectMutationWire = components['schemas']['ProjectProjection']

export class ProjectManagementRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(message: string, code: string, certainty: 'definite' | 'uncertain') {
    super(message)
    this.name = 'ProjectManagementRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

export interface ProjectGroup {
  id: string
  name: string
  description: string | null
  visibility: 'just_me' | 'everyone'
  version: number
  creator_user_id: string
  creator_display_name: string | null
  created_at: string
  updated_at: string
  project_count: number
  can_manage: boolean
  contains_project: boolean | null
  project_ids: string[]
}
export type ProjectGroupInput = Pick<ProjectGroup, 'name' | 'description' | 'visibility'>
export type ProjectGroupPatch = Partial<ProjectGroupInput>
export interface ProjectGroupsPage { items: ProjectGroup[]; total_count: number; offset: number; can_create: boolean }
export interface ProjectGroupRestoreResult {
  group: ProjectGroup
  restored_project_ids: string[]
  omitted_membership_count: number
}

export interface ProjectGroupMembershipFailure {
  projectId: string
  included: boolean
  message: string
}

export interface ProjectGroupMembershipResult {
  addedProjectIds: string[]
  removedProjectIds: string[]
  failures: ProjectGroupMembershipFailure[]
}

export interface ProjectGroupCreateResult extends ProjectGroupMembershipResult {
  group: ProjectGroup
}

function failureMessage(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The membership request failed.'
}

export function projectManagementRuntime(identity: ProjectCatalogIdentity, transport?: CommandTransport) {
  const { organizationId, userId } = identity
  const port = transport ?? createCommandTransport({ baseUrl: getBackendApiBaseUrl(), auth: createSubjectBoundSupabaseTransportAuthPort(userId ?? '') })
  async function request<T>(method: TransportMethod, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    if (!organizationId || !userId) throw new Error('Choose your organization before managing projects.')
    const result = await port.request<T>({ method, path, body, headers: { 'X-Kyumi-Organization-Id': organizationId, ...headers } })
    if (!result.ok) throw new ProjectManagementRuntimeError(result.message, result.code, result.certainty)
    return result.data
  }

  const setMembership = (groupId: string, projectId: string, included: boolean) => request<void>(
    included ? 'PUT' : 'DELETE',
    `/project-groups/${encodeURIComponent(groupId)}/projects/${encodeURIComponent(projectId)}`,
  )

  async function reconcileMemberships(
    groupId: string,
    currentProjectIds: readonly string[],
    desiredProjectIds: readonly string[],
  ): Promise<ProjectGroupMembershipResult> {
    const current = new Set(currentProjectIds)
    const desired = new Set(desiredProjectIds)
    const changes = [
      ...[...desired].filter((projectId) => !current.has(projectId)).map((projectId) => ({ projectId, included: true })),
      ...[...current].filter((projectId) => !desired.has(projectId)).map((projectId) => ({ projectId, included: false })),
    ]
    const addedProjectIds: string[] = []
    const removedProjectIds: string[] = []
    const failures: ProjectGroupMembershipFailure[] = []

    for (const change of changes) {
      try {
        await setMembership(groupId, change.projectId, change.included)
        if (change.included) addedProjectIds.push(change.projectId)
        else removedProjectIds.push(change.projectId)
      } catch (error) {
        failures.push({ ...change, message: failureMessage(error) })
      }
    }

    return { addedProjectIds, removedProjectIds, failures }
  }

  return {
    project: (projectId: string) => request<ProjectMutationWire>('GET', `/projects/${encodeURIComponent(projectId)}`),
    groups: (offset = 0, projectId?: string) => {
      const query = new URLSearchParams({ limit: '50', offset: String(offset) })
      if (projectId) query.set('project_id', projectId)
      return request<ProjectGroupsPage>('GET', `/project-groups?${query}`)
    },
    createGroupWithProjects: (
      input: ProjectGroupInput,
      projectIds: readonly string[],
      operationId: string,
    ): Promise<ProjectGroupCreateResult> => request<ProjectGroup>(
      'POST', '/project-groups', {
        ...input,
        project_ids: [...new Set(projectIds)],
        operation_id: operationId,
      },
    ).then((group) => ({
      group,
      addedProjectIds: group.project_ids,
      removedProjectIds: [],
      failures: [],
    })),
    patchGroup: (groupId: string, expectedVersion: number, patch: ProjectGroupPatch) => request<ProjectGroup>(
      'PATCH',
      `/project-groups/${encodeURIComponent(groupId)}`,
      { ...patch, expected_version: expectedVersion },
    ),
    deleteGroup: (groupId: string, expectedVersion: number) => request<void>(
      'DELETE', `/project-groups/${encodeURIComponent(groupId)}`, undefined,
      { 'X-Kyumi-Group-Version': String(expectedVersion) },
    ),
    restoreGroup: (groupId: string, deletedVersion: number, name?: string) => request<ProjectGroupRestoreResult>(
      'POST', `/project-groups/${encodeURIComponent(groupId)}/restore`,
      { expected_version: deletedVersion, ...(name === undefined ? {} : { name }) },
    ),
    setMembership,
    reconcileMemberships,
    renameProject: (projectId: string, name: string, updatedAt: string) => request<ProjectMutationWire>(
      'PATCH',
      `/projects/${encodeURIComponent(projectId)}`,
      { name },
      { 'If-Match': `"${updatedAt}"` },
    ),
    createProject: (input: { name: string; projectNumber: string | null }) => request<ProjectMutationWire>(
      'POST',
      `/organizations/${encodeURIComponent(organizationId ?? '')}/projects`,
      { name: input.name, description: null, project_number: input.projectNumber },
    ),
    setArchived: (projectId: string, archived: boolean, updatedAt: string) => archived
      ? request<ProjectMutationWire>('POST', `/projects/${encodeURIComponent(projectId)}/archive`, undefined, { 'If-Match': `"${updatedAt}"` })
      : request<ProjectMutationWire>('POST', `/projects/${encodeURIComponent(projectId)}/restore`, undefined, { 'If-Match': `"${updatedAt}"` }),
  }
}
