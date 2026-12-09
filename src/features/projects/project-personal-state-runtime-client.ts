import {
  createCommandTransport,
  createSubjectBoundSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportMethod,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { ProjectViewRecentsIdentity } from './project-view-recents'

export type ProjectPersonalStateWire = components['schemas']['ProjectPersonalState']
export type InitializeProjectPersonalStateWire = components['schemas']['InitializeProjectPersonalState']
export type PatchProjectViewPreferencesWire = components['schemas']['PatchProjectViewPreferences']
export type RememberRecentProjectWire = components['schemas']['RememberRecentProject']

export class ProjectPersonalStateRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'

  constructor(message: string, code: string, status: number | null, certainty: 'definite' | 'uncertain') {
    super(message)
    this.name = 'ProjectPersonalStateRuntimeError'
    this.code = code
    this.status = status
    this.certainty = certainty
  }
}

export interface ProjectPersonalStatePort {
  read: () => Promise<ProjectPersonalStateWire>
  initialize: (input: InitializeProjectPersonalStateWire) => Promise<ProjectPersonalStateWire>
  patchPreferences: (input: PatchProjectViewPreferencesWire) => Promise<ProjectPersonalStateWire>
  visit: (projectId: string) => Promise<ProjectPersonalStateWire>
  remove: (projectId: string) => Promise<ProjectPersonalStateWire>
  clear: () => Promise<ProjectPersonalStateWire>
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function validPreferences(value: unknown): boolean {
  if (!record(value) || !record(value.projectFilters) || !record(value.partFilters)
    || !record(value.projects) || !record(value.parts)) return false
  const { projectFilters, partFilters, projects, parts } = value
  // The service may still hold the retired owner filter, sort, grouping and
  // column (R17, R209); they are valid here and the view drops them.
  return (projectFilters.ownerIds === undefined || strings(projectFilters.ownerIds))
    && strings(projectFilters.groupIds)
    && ['any', '7d', '30d'].includes(projectFilters.updated as string)
    && strings(partFilters.kinds)
    && partFilters.kinds.every((kind) => kind === 'part' || kind === 'subassembly')
    && strings(partFilters.projectIds)
    && ['any', '7d', '30d'].includes(partFilters.updated as string)
    && ['updated', 'name', 'owner', 'created'].includes(projects.sort as string)
    && ['roomy', 'compact'].includes(projects.density as string)
    && ['none', 'owner', 'group'].includes(projects.groupBy as string)
    && strings(projects.columns)
    && projects.columns.every((column) => ['pn', 'rev', 'owner', 'updated', 'group', 'parts'].includes(column))
    && ['updated', 'name', 'assembly'].includes(parts.sort as string)
    && ['roomy', 'compact'].includes(parts.density as string)
    && strings(parts.columns)
    && parts.columns.every((column) => ['pn', 'project', 'rev', 'updated', 'parent'].includes(column))
    && strings(parts.collapsed)
}

export function projectPersonalStateRuntime(
  identity: ProjectViewRecentsIdentity,
  transport?: CommandTransport,
): ProjectPersonalStatePort {
  const { organizationId, userId } = identity
  const port = transport ?? createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSubjectBoundSupabaseTransportAuthPort(userId ?? ''),
  })

  async function request(method: TransportMethod, path: string, body?: unknown): Promise<ProjectPersonalStateWire> {
    if (!organizationId || !userId) {
      throw new ProjectPersonalStateRuntimeError('Choose your organization to save this view.', 'scope_unavailable', null, 'definite')
    }
    const result = await port.request<ProjectPersonalStateWire>({
      method,
      path,
      body,
      headers: { 'X-Kyumi-Organization-Id': organizationId },
    })
    if (!result.ok) {
      throw new ProjectPersonalStateRuntimeError(result.message, result.code, result.status, result.certainty)
    }
    if (!result.data || typeof result.data !== 'object'
      || typeof result.data.preferences_initialized !== 'boolean'
      || typeof result.data.recents_initialized !== 'boolean'
      || !validPreferences(result.data.preferences)
      || !record(result.data.field_versions)
      || Object.values(result.data.field_versions).some((version) => !Number.isSafeInteger(version) || version < 0)
      || !Array.isArray(result.data.recents)
      || result.data.recents.some((recent) => !recent || typeof recent.id !== 'string' || typeof recent.name !== 'string')) {
      throw new ProjectPersonalStateRuntimeError(
        'The personal settings service returned an unexpected result.', 'invalid_response', result.status, 'uncertain',
      )
    }
    return result.data
  }

  return {
    read: () => request('GET', '/me/project-view-state'),
    initialize: (input) => request('POST', '/me/project-view-state/initialize', input),
    patchPreferences: (input) => request('PATCH', '/me/project-view-preferences', input),
    visit: (projectId) => request('POST', '/me/recent-projects', { project_id: projectId } satisfies RememberRecentProjectWire),
    remove: (projectId) => request('DELETE', `/me/recent-projects/${encodeURIComponent(projectId)}`),
    clear: () => request('DELETE', '/me/recent-projects'),
  }
}
