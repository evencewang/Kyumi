import {
  createCommandTransport,
  createSubjectBoundSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import {
  fetchAllPartCatalogRuntime,
  fetchAllProjectCatalogRuntime,
  fetchProjectCatalogRuntime,
  fetchProjectCatalogSearchRuntime,
  fetchProjectCatalogSelectionRuntime,
  ProjectCatalogRuntimeError,
  type ProjectCatalogIdentity,
  type ProjectCatalogInput,
} from './project-catalog-runtime-client'
import {
  normalizeProjectViewCatalogPart,
  normalizeProjectViewDetails,
  normalizeProjectViewProject,
  type ProjectViewCatalogData,
  type ProjectViewFile,
  type ProjectViewGroup,
  type ProjectViewPartSummary,
  type ProjectViewProject,
  type ProjectViewProjectDetails,
  type ProjectViewServerFacets,
  type ProjectViewStructure,
} from './project-view-model'

import type { components } from '@/features/_shared'

type ProjectGroupPageWire = components['schemas']['ProjectGroupPage']
type ProjectGroupWire = components['schemas']['ProjectGroupItem']

const ORGANIZATION_SCOPE_HEADER = 'X-Kyumi-Organization-Id'
const GROUP_PAGE_LIMIT = 50
const MAX_GROUP_PAGES = 1_000
export const PROJECT_VIEW_DETAIL_CONCURRENCY = 2
export const PROJECT_VIEW_DETAIL_BATCH_SIZE = 18

function scopedTransport(userId: string): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSubjectBoundSupabaseTransportAuthPort(userId),
  })
}

function runtimeFailure(failure: TransportFailure): ProjectCatalogRuntimeError {
  return new ProjectCatalogRuntimeError(failure.message, failure.code, failure.certainty, failure.status)
}

function scopeHeader(organizationId: string) {
  return { [ORGANIZATION_SCOPE_HEADER]: organizationId }
}

function requireIdentity(identity: ProjectCatalogIdentity) {
  if (!identity.organizationId || !identity.userId) {
    throw new ProjectCatalogRuntimeError(
      'The catalog scope is not available for this query.',
      'catalog_scope_unavailable',
    )
  }
  return { organizationId: identity.organizationId, userId: identity.userId }
}

function requireGroupPage(value: unknown): ProjectGroupPageWire {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectCatalogRuntimeError('The project groups service returned an unexpected result.', 'invalid_response')
  }
  const page = value as Record<string, unknown>
  if (!Array.isArray(page.items)
    || typeof page.total_count !== 'number'
    || typeof page.offset !== 'number'
    || typeof page.can_create !== 'boolean') {
    throw new ProjectCatalogRuntimeError('The project groups service returned an unexpected result.', 'invalid_response')
  }
  return value as ProjectGroupPageWire
}

async function fetchAllProjectGroupsRuntime(
  organizationId: string,
  signal: AbortSignal | undefined,
  transport: CommandTransport,
): Promise<{ items: ProjectGroupWire[]; canCreate: boolean }> {
  const groups = new Map<string, ProjectGroupWire>()
  let offset = 0
  let totalCount = 0
  let canCreate = false

  for (let pageNumber = 0; pageNumber < MAX_GROUP_PAGES; pageNumber += 1) {
    const query = new URLSearchParams({
      limit: String(GROUP_PAGE_LIMIT),
      offset: String(offset),
    })
    const result = await transport.request<ProjectGroupPageWire>({
      method: 'GET',
      path: `/project-groups?${query.toString()}`,
      headers: scopeHeader(organizationId),
      signal,
    })
    if (!result.ok) throw runtimeFailure(result)
    const page = requireGroupPage(result.data)
    canCreate = page.can_create
    totalCount = Math.max(totalCount, page.total_count)
    for (const group of page.items) groups.set(group.id, group)
    if (groups.size >= totalCount) return { items: [...groups.values()], canCreate }
    if (page.items.length === 0) {
      throw new ProjectCatalogRuntimeError(
        'The project groups list ended before every group was returned.',
        'group_catalog_incomplete',
      )
    }
    const nextOffset = page.offset + page.items.length
    if (nextOffset <= offset) {
      throw new ProjectCatalogRuntimeError(
        'The project groups list returned a repeated page.',
        'group_catalog_loop',
      )
    }
    offset = nextOffset
  }

  throw new ProjectCatalogRuntimeError(
    'The project groups list exceeded the guarded page limit.',
    'group_catalog_limit',
  )
}

async function mapBounded<T, R>(
  values: T[],
  limit: number,
  worker: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length)
  let nextIndex = 0
  const run = async () => {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await worker(values[index]!, index)
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(Math.max(1, limit), values.length) },
    () => run(),
  ))
  return results
}

function normalizeGroup(group: ProjectGroupWire): ProjectViewGroup {
  if (!Number.isInteger(group.version) || !Array.isArray(group.project_ids)) {
    throw new ProjectCatalogRuntimeError('Update the app to manage project groups.', 'group_contract_outdated')
  }
  return {
    id: group.id,
    name: group.name,
    description: group.description,
    visibility: group.visibility,
    version: group.version,
    creatorUserId: group.creator_user_id,
    creatorDisplayName: group.creator_display_name ?? null,
    createdAt: group.created_at,
    updatedAt: group.updated_at,
    projectCount: group.project_ids.length,
    canManage: group.can_manage,
    projectIds: [...group.project_ids],
  }
}

function requireFacets(value: unknown): ProjectViewServerFacets {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectCatalogRuntimeError('The project facets service returned an unexpected result.', 'invalid_response')
  }
  const facets = value as Record<string, unknown>
  const validCount = (count: unknown) => Number.isSafeInteger(count) && (count as number) >= 0
  const validItems = (items: unknown, named: boolean) => Array.isArray(items) && items.every((item) => (
    item && typeof item === 'object' && typeof item.id === 'string'
      && (!named || typeof item.name === 'string') && validCount(item.count)
  ))
  const kinds = facets.kinds as Record<string, unknown> | undefined
  if (!validItems(facets.groups, false)
    || !kinds || !validCount(kinds.part) || !validCount(kinds.subassembly)
    || !Array.isArray(facets.projects)
    || !facets.projects.every((project: unknown) => project && typeof project === 'object'
      && typeof (project as Record<string, unknown>).id === 'string'
      && ((project as Record<string, unknown>).name === null || typeof (project as Record<string, unknown>).name === 'string')
      && ((project as Record<string, unknown>).count === null || validCount((project as Record<string, unknown>).count)))
    || typeof facets.can_create_part !== 'boolean') {
    throw new ProjectCatalogRuntimeError('The project facets service returned an unexpected result.', 'invalid_response')
  }
  return value as ProjectViewServerFacets
}

/** The table shell contains only facets, groups, and one archived count. It
 * never walks the projects or Parts catalog while paging. */
export async function fetchProjectViewCatalogShellRuntime(
  identity: ProjectCatalogIdentity,
  signal?: AbortSignal,
  transport?: CommandTransport,
): Promise<ProjectViewCatalogData> {
  const { organizationId, userId } = requireIdentity(identity)
  const port = transport ?? scopedTransport(userId)
  const [groupPage, serverFacets, archived] = await Promise.all([
    fetchAllProjectGroupsRuntime(organizationId, signal, port),
    fetchProjectViewFacetsRuntime(identity, signal, port),
    fetchProjectCatalogRuntime({ status: 'archived', limit: 1, page: 1, organizationScope: organizationId }, signal, port),
  ])
  return {
    projects: [], activeProjects: [], archivedProjects: [], catalogParts: [],
    groups: groupPage.items.map(normalizeGroup),
    canCreateGroups: groupPage.canCreate,
    serverFacets,
    archivedTotalCount: archived.total_count,
    restarted: archived.restarted,
  }
}

/** Complete authorized candidates are read only when a picker or creation
 * action opens. They are never part of a numbered page render. */
export async function fetchProjectViewProjectCandidatesRuntime(
  identity: ProjectCatalogIdentity,
  groups: ProjectViewGroup[],
  signal?: AbortSignal,
  transport?: CommandTransport,
): Promise<ProjectViewProject[]> {
  const { organizationId, userId } = requireIdentity(identity)
  const page = await fetchProjectCatalogSelectionRuntime(
    { status: 'active', organizationScope: organizationId }, signal, transport ?? scopedTransport(userId),
  )
  if ((page.items ?? []).length !== page.total_count) {
    throw new ProjectCatalogRuntimeError('The project candidate list is incomplete.', 'catalog_incomplete')
  }
  return (page.items ?? []).map((project) => normalizeProjectViewProject(project, groups))
}

export async function fetchProjectViewSelectionRuntime(
  identity: ProjectCatalogIdentity,
  input: ProjectCatalogInput,
  signal?: AbortSignal,
  transport?: CommandTransport,
) {
  const { organizationId, userId } = requireIdentity(identity)
  return fetchProjectCatalogSelectionRuntime(
    { ...input, organizationScope: organizationId }, signal, transport ?? scopedTransport(userId),
  )
}

export async function fetchProjectViewSearchRuntime(
  identity: ProjectCatalogIdentity,
  q: string,
  page: number,
  signal?: AbortSignal,
  transport?: CommandTransport,
) {
  const { organizationId, userId } = requireIdentity(identity)
  return fetchProjectCatalogSearchRuntime(
    { q, page, limit: 18, organizationScope: organizationId }, signal, transport ?? scopedTransport(userId),
  )
}

export async function fetchProjectViewFacetsRuntime(
  identity: ProjectCatalogIdentity,
  signal?: AbortSignal,
  transport?: CommandTransport,
): Promise<ProjectViewServerFacets> {
  const { organizationId, userId } = requireIdentity(identity)
  const port = transport ?? scopedTransport(userId)
  const result = await port.request<ProjectViewServerFacets>({
    method: 'GET',
    path: '/project-catalog/facets',
    headers: scopeHeader(organizationId),
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireFacets(result.data)
}

export async function fetchProjectViewCatalogRuntime(
  identity: ProjectCatalogIdentity,
  signal?: AbortSignal,
  transport?: CommandTransport,
): Promise<ProjectViewCatalogData> {
  // [17 stand-in] join complete catalog pages and full group memberships in the browser · replace with GET /v1/project-view/catalog
  const { organizationId, userId } = requireIdentity(identity)
  const port = transport ?? scopedTransport(userId)
  const common = {
    sort: 'name' as const,
    direction: 'asc' as const,
    organizationScope: organizationId,
  }
  const [active, archived, placedParts, unplacedParts, groupPage, serverFacets] = await Promise.all([
    fetchAllProjectCatalogRuntime({ ...common, status: 'active' }, signal, port),
    fetchAllProjectCatalogRuntime({ ...common, status: 'archived' }, signal, port),
    fetchAllPartCatalogRuntime({ status: 'placed', sort: 'name', direction: 'asc', organizationScope: organizationId }, signal, port),
    fetchAllPartCatalogRuntime({ status: 'unplaced', sort: 'name', direction: 'asc', organizationScope: organizationId }, signal, port),
    fetchAllProjectGroupsRuntime(organizationId, signal, port),
    fetchProjectViewFacetsRuntime(identity, signal, port),
  ])

  const groups = groupPage.items.map(normalizeGroup)

  const activeProjects = active.items.map((project) => normalizeProjectViewProject(project, groups))
  const archivedProjects = archived.items.map((project) => normalizeProjectViewProject(project, groups))
  return {
    projects: [...activeProjects, ...archivedProjects],
    activeProjects,
    archivedProjects,
    catalogParts: [...placedParts.items, ...unplacedParts.items].map(normalizeProjectViewCatalogPart),
    groups,
    canCreateGroups: groupPage.canCreate,
    serverFacets,
    restarted: active.restarted || archived.restarted || placedParts.restarted || unplacedParts.restarted,
  }
}

function requireStructure(value: unknown): ProjectViewStructure {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectCatalogRuntimeError('The project structure returned an unexpected result.', 'invalid_response')
  }
  const structure = value as Record<string, unknown>
  if (typeof structure.root_part_id !== 'string'
    || typeof structure.structure_version !== 'string'
    || !Array.isArray(structure.definitions)
    || !Array.isArray(structure.usages)
    || !Array.isArray(structure.pins)) {
    throw new ProjectCatalogRuntimeError('The project structure returned an unexpected result.', 'invalid_response')
  }
  return value as ProjectViewStructure
}

function requireArray<T>(value: unknown, service: string): T[] {
  if (!Array.isArray(value)) {
    throw new ProjectCatalogRuntimeError(`${service} returned an unexpected result.`, 'invalid_response')
  }
  return value as T[]
}

export async function fetchProjectViewDetailsBatchRuntime(
  identity: ProjectCatalogIdentity,
  projects: ProjectViewProject[],
  signal?: AbortSignal,
  transport?: CommandTransport,
  concurrency = PROJECT_VIEW_DETAIL_CONCURRENCY,
): Promise<Record<string, ProjectViewProjectDetails>> {
  const outcome = await fetchProjectViewDetailsBatchOutcomeRuntime(identity, projects, signal, transport, concurrency)
  if (outcome.failures.length) throw outcome.failures[0]!.error
  return outcome.detailsByProject
}

export interface ProjectViewDetailFailure {
  projectId: string
  error: Error
}

export interface ProjectViewDetailsBatchOutcome {
  detailsByProject: Record<string, ProjectViewProjectDetails>
  failures: ProjectViewDetailFailure[]
}

type ProjectViewDetailBatchWire = components['schemas']['ProjectCatalogDetailsPage']

function requireDetailBatch(value: unknown, requestedIds: readonly string[]): ProjectViewDetailBatchWire {
  const invalid = () => {
    throw new ProjectCatalogRuntimeError('The project details service returned an unexpected result.', 'invalid_response')
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid()
  const items = (value as Record<string, unknown>).items
  if (!Array.isArray(items) || items.length !== requestedIds.length) return invalid()
  const expected = new Set(requestedIds)
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== 'object' || typeof item.project_id !== 'string'
      || !expected.has(item.project_id) || seen.has(item.project_id)) return invalid()
    seen.add(item.project_id)
    if (item.status === 'unavailable') {
      if (typeof item.error_code !== 'string') return invalid()
      continue
    }
    if (item.status !== 'ok' || !item.detail || typeof item.detail !== 'object') return invalid()
    const detail = item.detail as Record<string, unknown>
    requireStructure(detail.structure)
    requireArray<ProjectViewPartSummary>(detail.parts, 'The project parts service')
    requireArray<ProjectViewFile>(detail.files, 'The project files service')
    if (detail.content_updated_at !== undefined && detail.content_updated_at !== null
      && typeof detail.content_updated_at !== 'string') return invalid()
    if (detail.part_content_updated_at !== undefined && (typeof detail.part_content_updated_at !== 'object'
      || detail.part_content_updated_at === null || Array.isArray(detail.part_content_updated_at)
      || !Object.values(detail.part_content_updated_at).every((date) => date === null || typeof date === 'string'))) return invalid()
  }
  return value as ProjectViewDetailBatchWire
}

/** Catalog reads are allowed to be partially useful, unlike destructive
 * previews. Keep every successful project and identify every failed one so
 * the Parts table never presents missing subassemblies as a complete result. */
export async function fetchProjectViewDetailsBatchOutcomeRuntime(
  identity: ProjectCatalogIdentity,
  projects: ProjectViewProject[],
  signal?: AbortSignal,
  transport?: CommandTransport,
  concurrency = PROJECT_VIEW_DETAIL_CONCURRENCY,
): Promise<ProjectViewDetailsBatchOutcome> {
  const { organizationId, userId } = requireIdentity(identity)
  const port = transport ?? scopedTransport(userId)
  const uniqueProjects = [...new Map(projects.map((project) => [project.id, project])).values()]
  const batches: ProjectViewProject[][] = []
  for (let index = 0; index < uniqueProjects.length; index += PROJECT_VIEW_DETAIL_BATCH_SIZE) {
    batches.push(uniqueProjects.slice(index, index + PROJECT_VIEW_DETAIL_BATCH_SIZE))
  }
  const outcomes = await mapBounded(batches, concurrency, async (batch): Promise<ProjectViewDetailsBatchOutcome> => {
    const projectIds = batch.map((project) => project.id)
    try {
      const result = await port.request<ProjectViewDetailBatchWire>({
        method: 'POST',
        path: '/project-catalog/details',
        headers: scopeHeader(organizationId),
        body: { project_ids: projectIds },
        signal,
      })
      if (!result.ok) throw runtimeFailure(result)
      const response = requireDetailBatch(result.data, projectIds)
      const detailsByProject: Record<string, ProjectViewProjectDetails> = {}
      const failures: ProjectViewDetailFailure[] = []
      const projectsById = new Map(batch.map((project) => [project.id, project]))
      for (const item of response.items) {
        if (item.status === 'unavailable') {
          failures.push({
            projectId: item.project_id,
            error: new ProjectCatalogRuntimeError('The project details are unavailable.', item.error_code),
          })
          continue
        }
        const project = projectsById.get(item.project_id)!
        try {
          detailsByProject[project.id] = normalizeProjectViewDetails(
            project,
            item.detail.structure,
            item.detail.parts,
            item.detail.files,
            item.detail.content_updated_at,
            item.detail.part_content_updated_at ?? {},
            item.detail.part_processing_state ?? {},
          )
        } catch (cause) {
          failures.push({
            projectId: project.id,
            error: cause instanceof Error ? cause : new Error('The project details could not be loaded.'),
          })
        }
      }
      return { detailsByProject, failures }
    } catch (cause) {
      if (signal?.aborted) throw cause
      return {
        detailsByProject: {},
        failures: batch.map((project) => ({
          projectId: project.id,
          error: cause instanceof Error ? cause : new Error('The project details could not be loaded.'),
        })),
      }
    }
  })
  const detailsByProject: Record<string, ProjectViewProjectDetails> = {}
  const failures: ProjectViewDetailFailure[] = []
  for (const outcome of outcomes) {
    Object.assign(detailsByProject, outcome.detailsByProject)
    failures.push(...outcome.failures)
  }
  return { detailsByProject, failures }
}

function identityElements(identity: ProjectCatalogIdentity) {
  return [identity.organizationId ?? null, identity.userId ?? null, identity.accessContext] as const
}

export function projectViewCatalogQueryKey(identity: ProjectCatalogIdentity) {
  return ['project-view-catalog', ...identityElements(identity)] as const
}

export function projectViewDetailsQueryKey(
  identity: ProjectCatalogIdentity,
  projects: ProjectViewProject[],
) {
  return [
    'project-view-details',
    ...identityElements(identity),
    projects.map((project) => project.id).sort(),
  ] as const
}

export function projectViewCatalogQueryOptions(
  identity: ProjectCatalogIdentity,
  transport?: CommandTransport,
) {
  const captured: ProjectCatalogIdentity = { ...identity }
  return {
    queryKey: projectViewCatalogQueryKey(identity),
    queryFn: ({ signal }: { signal?: AbortSignal }) => (
      fetchProjectViewCatalogShellRuntime(captured, signal, transport)
    ),
    staleTime: 30_000,
    refetchOnWindowFocus: 'always' as const,
  }
}

export function projectViewDetailsQueryOptions(
  identity: ProjectCatalogIdentity,
  projects: ProjectViewProject[],
  transport?: CommandTransport,
) {
  const capturedIdentity: ProjectCatalogIdentity = { ...identity }
  const capturedProjects = projects.slice()
  return {
    queryKey: projectViewDetailsQueryKey(identity, projects),
    queryFn: ({ signal }: { signal?: AbortSignal }) => (
      fetchProjectViewDetailsBatchOutcomeRuntime(capturedIdentity, capturedProjects, signal, transport)
    ),
    staleTime: 30_000,
    refetchOnWindowFocus: 'always' as const,
  }
}
