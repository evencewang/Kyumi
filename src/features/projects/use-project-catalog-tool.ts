import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'

import {
  isTerminalCatalogAccessFailure,
  partCatalogQueryOptions,
  projectCatalogQueryOptions,
  ProjectCatalogRuntimeError,
  type CatalogDirectionInput,
  type ProjectCatalogIdentity,
  type ProjectCatalogInput,
} from './project-catalog-runtime-client'
import {
  buildProjectViewFacets,
  projectViewFilterCount,
  type ProjectViewFacets,
} from './project-view-catalog-selectors'
import {
  projectViewCatalogQueryOptions,
  projectViewCatalogQueryKey,
  projectViewDetailsQueryOptions,
  fetchProjectViewProjectCandidatesRuntime,
  fetchProjectViewSearchRuntime,
  fetchProjectViewSelectionRuntime,
  type ProjectViewDetailFailure,
  type ProjectViewDetailsBatchOutcome,
} from './project-view-data'
import { buildProjectViewPartOccurrences, normalizeProjectViewCatalogPart, normalizeProjectViewProject, projectViewGroupLabel } from './project-view-model'
import type {
  ProjectViewDensity,
  ProjectViewCatalogData,
  ProjectViewGroup,
  ProjectViewGroupBy,
  ProjectViewPart,
  ProjectViewPartColumn,
  ProjectViewPartFilters,
  ProjectViewPartSort,
  ProjectViewProject,
  ProjectViewProjectColumn,
  ProjectViewProjectDetails,
  ProjectViewProjectFilters,
  ProjectViewProjectSort,
  ProjectViewUpdatedFilter,
} from './project-view-model'
import { refreshProjectPersonalRecents, useProjectPersonalPreferences } from './project-personal-state-store'
import {
  DEFAULT_PROJECT_VIEW_PREFERENCES,
  normalizeProjectViewPreferences,
  type ProjectViewPreferences,
} from './project-view-preferences'
import {
  EMPTY_PROJECT_VIEW_SEARCH_RESULTS,
  normalizeProjectViewSearchPage,
  type ProjectViewSearchResults,
} from './project-view-search'
import {
  createSupabaseTransportAuthPort,
  runProjectEventStream,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import { PROJECT_VIEW_PAGE_SIZE } from './project-view-pagination'

export type ProjectCatalogTab = 'projects' | 'parts'
export type ProjectCatalogItem = ProjectViewProject | ProjectViewPart

const PROJECT_SORTS = new Set<ProjectViewProjectSort>(['updated', 'name', 'created'])
const PART_SORTS = new Set<ProjectViewPartSort>(['updated', 'name', 'assembly'])
const PROJECT_COLUMNS = new Set<ProjectViewProjectColumn>(['pn', 'rev', 'updated', 'group', 'parts'])
const PART_COLUMNS = new Set<ProjectViewPartColumn>(['pn', 'project', 'rev', 'updated', 'parent'])
const EMPTY_PROJECT_DETAILS: Record<string, ProjectViewProjectDetails> = {}
const EMPTY_DETAIL_FAILURES: ProjectViewDetailFailure[] = []
const EMPTY_PROJECTS: ProjectViewProject[] = []
const EMPTY_GROUPS: ProjectViewGroup[] = []
const CLEARED_CATALOG: ProjectViewCatalogData = {
  projects: [], activeProjects: [], archivedProjects: [], catalogParts: [],
  groups: [], canCreateGroups: false, restarted: false,
}

function nonEmpty(value: string | null): string {
  return value?.trim() ?? ''
}

function parseColumns<T extends string>(value: string | null, allowed: ReadonlySet<T>): T[] | null {
  if (!value) return null
  return [...new Set(value.split(',').filter((column): column is T => allowed.has(column as T)))]
}

function toggleValue<T extends string>(values: T[], value: T): T[] {
  return values.includes(value) ? values.filter((candidate) => candidate !== value) : [...values, value]
}

function naturalDirection(sort: ProjectViewProjectSort | ProjectViewPartSort): CatalogDirectionInput {
  return sort === 'updated' || sort === 'created' ? 'desc' : 'asc'
}

export interface ProjectCatalogTool {
  tab: ProjectCatalogTab
  q: string
  status: string
  sort: ProjectViewProjectSort | ProjectViewPartSort
  direction: CatalogDirectionInput
  density: ProjectViewDensity
  groupBy: ProjectViewGroupBy
  projectColumns: ProjectViewProjectColumn[]
  partColumns: ProjectViewPartColumn[]
  projectFilters: ProjectViewProjectFilters
  partFilters: ProjectViewPartFilters
  filterCount: number
  facets: ProjectViewFacets
  searchResults: ProjectViewSearchResults
  searchPage: number
  setSearchPage: (page: number) => void
  searchLoading: boolean
  searchError: unknown
  partsNested: boolean
  projectLens: string
  groupId: string
  page: number
  scopeLabel: string
  groups: ProjectViewGroup[]
  canCreateGroups?: boolean
  activeCount?: number
  archivedCount?: number
  loadProjectCandidates: () => Promise<ProjectViewProject[]>
  selectMatchingProjects: () => Promise<ProjectViewProject[]>
  resolveProjectsByIds: (ids: readonly string[]) => Promise<ProjectViewProject[]>
  selectionScopeKey?: string
  pageSnapshotAt: number
  allProjects: ProjectViewProject[]
  detailsByProject: Record<string, ProjectViewProjectDetails>
  detailFailures?: ProjectViewDetailFailure[]
  projectNameTaken: (projectId: string, name: string) => boolean
  projectInCurrentScope: (project: ProjectViewProject) => boolean
  setGroup: (groupId: string) => void
  showAllProjects: () => void
  showArchivedProjects: () => void
  showProjectParts: (projectId: string) => void
  items: ProjectCatalogItem[]
  totalCount: number
  offset: number
  restarted: boolean
  hasNext: boolean
  hasPrevious: boolean
  isLoading: boolean
  isFetching: boolean
  error: unknown
  setTab: (tab: ProjectCatalogTab) => void
  submitSearch: (q: string) => void
  setStatus: (status: string) => void
  setSort: (sort: string) => void
  setDirection: (direction: CatalogDirectionInput) => void
  setDensity: (density: ProjectViewDensity) => void
  setGroupBy: (groupBy: ProjectViewGroupBy) => void
  toggleProjectColumn: (column: ProjectViewProjectColumn) => void
  togglePartColumn: (column: ProjectViewPartColumn) => void
  toggleProjectGroupFilter: (groupId: string) => void
  setProjectUpdatedFilter: (updated: ProjectViewUpdatedFilter) => void
  togglePartKindFilter: (kind: ProjectViewPart['kind']) => void
  togglePartProjectFilter: (projectId: string) => void
  setPartUpdatedFilter: (updated: ProjectViewUpdatedFilter) => void
  togglePartCollapse?: (occurrenceKey: string) => void
  clearFilters: () => void
  resetViewPreferences: () => void
  clearProjectLens: () => void
  setPage: (page: number) => void
  nextPage: () => void
  previousPage: () => void
  reload: () => void
  rememberSelection: (id: string, scrollTop?: number) => void
  restoredSelection?: string
  restoredScroll?: number
}

export function useProjectCatalogTool(identity: ProjectCatalogIdentity): ProjectCatalogTool {
  const queryClient = useQueryClient()
  const [params, setParams] = useSearchParams()
  const personalPreferences = useProjectPersonalPreferences(identity)
  const preferences = personalPreferences.preferences
  const hasScope = Boolean(identity.userId && identity.organizationId)
  const tab: ProjectCatalogTab = params.get('tab') === 'parts' ? 'parts' : 'projects'
  const q = nonEmpty(params.get('q'))
  const status = nonEmpty(params.get('filter')) === 'archived' ? 'archived' : ''
  const projectLens = nonEmpty(params.get('project'))
  const groupId = nonEmpty(params.get('group'))
  const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1)
  const requestedSort = nonEmpty(params.get('sort'))
  const sort = tab === 'projects'
    ? PROJECT_SORTS.has(requestedSort as ProjectViewProjectSort)
      ? requestedSort as ProjectViewProjectSort
      : preferences.projects.sort
    : PART_SORTS.has(requestedSort as ProjectViewPartSort)
      ? requestedSort as ProjectViewPartSort
      : preferences.parts.sort
  const requestedDensity = params.get('density')
  const density = requestedDensity === 'compact' || requestedDensity === 'roomy'
    ? requestedDensity
    : tab === 'projects' ? preferences.projects.density : preferences.parts.density
  const requestedGroupBy = params.get('groupBy')
  const groupBy = requestedGroupBy === 'group' || requestedGroupBy === 'none'
    ? requestedGroupBy
    : preferences.projects.groupBy
  const projectColumns = parseColumns(params.get('projectColumns'), PROJECT_COLUMNS)
    ?? preferences.projects.columns
  const storedPartColumns = parseColumns(params.get('partColumns'), PART_COLUMNS)
    ?? preferences.parts.columns
  const direction = naturalDirection(sort)
  const [searchPage, setSearchPage] = useState(1)

  const projectInput: ProjectCatalogInput = {
    q: q || undefined,
    status: status === 'archived' ? 'archived' : 'active',
    sort: sort === 'assembly' ? 'name' : sort,
    direction,
    page,
    limit: PROJECT_VIEW_PAGE_SIZE,
    groupId: status === 'archived' ? undefined : groupId || undefined,
    groupIds: preferences.projectFilters.groupIds,
    updatedWithinDays: preferences.projectFilters.updated === 'any'
      ? undefined : preferences.projectFilters.updated === '7d' ? 7 : 30,
  }
  const partInput = {
    q: q || undefined,
    sort: sort === 'assembly' ? 'project_name' as const : sort === 'updated' ? 'updated' as const : 'name' as const,
    direction,
    page,
    limit: PROJECT_VIEW_PAGE_SIZE,
    projectStatus: 'active' as const,
    projectLens: projectLens || undefined,
    groupId: groupId || undefined,
    projectIds: preferences.partFilters.projectIds,
    kinds: (preferences.partFilters.kinds.length ? preferences.partFilters.kinds : ['part', 'subassembly'])
      .map((kind) => kind === 'subassembly' ? 'assembly' as const : 'part' as const),
    updatedWithinDays: preferences.partFilters.updated === 'any'
      ? undefined : preferences.partFilters.updated === '7d' ? 7 as const : 30 as const,
  }

  const clearOnTerminal = useCallback((error: unknown) => {
    if (!isTerminalCatalogAccessFailure(error)) return
    queryClient.setQueryData(projectViewCatalogQueryKey(identity), CLEARED_CATALOG)
    queryClient.setQueriesData<ProjectViewDetailsBatchOutcome>(
      { queryKey: ['project-view-details'], predicate: (query) => (
        query.queryKey[1] === identity.organizationId
          && query.queryKey[2] === identity.userId
          && query.queryKey[3] === identity.accessContext
      ) },
      () => ({ detailsByProject: {}, failures: [] }),
    )
    for (const key of ['project-catalog', 'part-catalog', 'project-view-search']) {
      queryClient.removeQueries({ queryKey: [key] })
    }
  }, [identity, queryClient])

  const catalogOptions = projectViewCatalogQueryOptions(identity)
  const catalogQuery = useQuery({
    ...catalogOptions,
    queryFn: async (context) => {
      try {
        return await catalogOptions.queryFn(context)
      } catch (error) {
        clearOnTerminal(error)
        throw error
      }
    },
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    enabled: hasScope,
  })
  const catalog = catalogQuery.isError ? undefined : catalogQuery.data
  const recentUserId = identity.userId
  const recentOrganizationId = identity.organizationId
  useEffect(() => {
    if (catalog && recentUserId && recentOrganizationId) {
      refreshProjectPersonalRecents({ userId: recentUserId, organizationId: recentOrganizationId })
    }
  }, [catalog, recentUserId, recentOrganizationId])
  const groups = catalog?.groups ?? EMPTY_GROUPS
  const activeAuthorizedIds = useMemo(() => new Set((catalog?.serverFacets?.projects ?? []).map((project) => project.id)), [catalog?.serverFacets?.projects])
  const projectOptions = projectCatalogQueryOptions(identity, projectInput)
  const projectPageQuery = useQuery({
    ...projectOptions,
    queryFn: async (context) => {
      try { return await projectOptions.queryFn(context) }
      catch (error) { clearOnTerminal(error); throw error }
    },
    enabled: hasScope && tab === 'projects' && !catalogQuery.isError,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
  })
  const partOptions = partCatalogQueryOptions(identity, partInput)
  const partPageQuery = useQuery({
    ...partOptions,
    queryFn: async (context) => {
      try { return await partOptions.queryFn(context) }
      catch (error) { clearOnTerminal(error); throw error }
    },
    enabled: hasScope && tab === 'parts' && !catalogQuery.isError && !(projectLens && sort === 'assembly' && !q
      && preferences.partFilters.kinds.length === 0 && preferences.partFilters.projectIds.length === 0
      && preferences.partFilters.updated === 'any'),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
  })
  const lensOptions = projectCatalogQueryOptions(identity, {
    status: 'active', projectIds: projectLens ? [projectLens] : [], page: 1, limit: 1,
  })
  const lensQuery = useQuery({ ...lensOptions, enabled: hasScope && Boolean(projectLens) && !catalogQuery.isError })
  const pageProjects = useMemo(() => (
    catalog && !projectPageQuery.isError
      ? (projectPageQuery.data?.items ?? [])
        .map((project) => normalizeProjectViewProject(project, groups))
        // An importing project is in every list (R292) whether or not the
        // facets read names it yet.
        .filter((project) => project.status === 'archived' || project.status === 'creating'
          || activeAuthorizedIds.has(project.id))
      : EMPTY_PROJECTS
  ), [activeAuthorizedIds, catalog, groups, projectPageQuery.data, projectPageQuery.isError])
  const lensProject = catalog && !lensQuery.isError && lensQuery.data?.items?.[0]
    && activeAuthorizedIds.has(lensQuery.data.items[0].id)
    ? normalizeProjectViewProject(lensQuery.data.items[0], groups) : null
  const allProjects = useMemo(() => {
    if (!lensProject || pageProjects.some((project) => project.id === lensProject.id)) return pageProjects
    return [...pageProjects, lensProject]
  }, [lensProject, pageProjects])
  const activeProjects = allProjects.filter((project) => project.status === 'active')
  const selectedStreamProjectId = projectLens || (allProjects.some((project) => project.id === params.get('selection'))
    ? params.get('selection') || '' : '')
  const streamProject = allProjects.find((project) => project.id === selectedStreamProjectId)
  const streamProjectId = streamProject && streamProject.roleKey !== 'project.guest' ? streamProject.id : ''
  const streamAuth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const streamOrganizationId = identity.organizationId ?? null

  useEffect(() => {
    if (!hasScope || !streamProjectId || !identity.userId || !streamOrganizationId) return
    const controller = new AbortController()
    const reconcileAccess = async () => {
      queryClient.removeQueries({ queryKey: ['project-catalog'] })
      queryClient.removeQueries({ queryKey: ['part-catalog'] })
      queryClient.removeQueries({ queryKey: ['files', streamProjectId] })
      queryClient.removeQueries({ queryKey: ['issues', streamProjectId] })
      await Promise.all([
        queryClient.resetQueries({ queryKey: ['project-view-catalog'] }),
        queryClient.resetQueries({ queryKey: ['project-view-details'] }),
      ])
    }
    // The organisation stream carries every project the caller may read; this
    // effect answers for the project the page has in its lens. A person's own
    // events (the Queue) name no project and are not about this one.
    const isOwnProject = (event: DomainEventEnvelopeV1) => (
      event.delivery_scope !== 'principal_self'
      && (event.project_id == null || event.project_id === streamProjectId)
    )
    const streamOptions = {
      baseUrl: getBackendApiBaseUrl(),
      userId: identity.userId,
      auth: streamAuth,
      signal: controller.signal,
      handlers: {
        onReady: () => undefined,
        onEvent: () => undefined,
        onGap: (event: DomainEventEnvelopeV1) => (
          isOwnProject(event) ? reconcileAccess() : undefined
        ),
        onResyncRequired: reconcileAccess,
        onAccessRevoked: reconcileAccess,
      },
    }
    // One organisation stream feeds every consumer in the page; none opens
    // before the organisation is known (400 ORG_CONTEXT_REQUIRED otherwise).
    void runProjectEventStream({ ...streamOptions, organizationId: streamOrganizationId })
    return () => controller.abort()
  }, [hasScope, identity.userId, queryClient, streamAuth, streamOrganizationId, streamProjectId])

  useEffect(() => {
    if (!catalog) return
    const allowedIds = activeAuthorizedIds
    queryClient.setQueriesData<ProjectViewDetailsBatchOutcome>(
      { queryKey: ['project-view-details'], predicate: (query) => (
        query.queryKey[1] === identity.organizationId
          && query.queryKey[2] === identity.userId
          && query.queryKey[3] === identity.accessContext
      ) },
      (current) => {
        if (!current || Object.keys(current.detailsByProject).every((id) => allowedIds.has(id))) return current
        return {
          ...current,
          detailsByProject: Object.fromEntries(Object.entries(current.detailsByProject).filter(([id]) => allowedIds.has(id))),
        }
      },
    )
  }, [activeAuthorizedIds, catalog, identity.accessContext, identity.organizationId, identity.userId, queryClient])
  const needsDetails = tab === 'parts' && Boolean(projectLens) && sort === 'assembly' && !q
    && preferences.partFilters.kinds.length === 0 && preferences.partFilters.projectIds.length === 0
    && preferences.partFilters.updated === 'any'
  const detailProjects = needsDetails && lensProject ? [lensProject] : []
  const detailsQuery = useQuery({
    ...projectViewDetailsQueryOptions(identity, detailProjects),
    enabled: hasScope && needsDetails && detailProjects.length > 0,
  })
  const detailsByProject = detailsQuery.isError ? EMPTY_PROJECT_DETAILS : detailsQuery.data?.detailsByProject ?? EMPTY_PROJECT_DETAILS
  const detailFailures = detailsQuery.isError ? EMPTY_DETAIL_FAILURES : detailsQuery.data?.failures ?? EMPTY_DETAIL_FAILURES
  const failedProjectIds = useMemo(() => new Set(detailFailures.map((failure) => failure.projectId)), [detailFailures])
  const visibleProjects = allProjects.filter((project) => !failedProjectIds.has(project.id))
  const visibleGroups = groups.map((group) => ({
    ...group,
    projectIds: group.projectIds.filter((id) => !failedProjectIds.has(id)),
    projectCount: group.projectIds.filter((id) => !failedProjectIds.has(id)).length,
  }))
  const lastEvictedDetailResult = useRef(0)

  // Clear any older successful detail projection for failed IDs from every
  // cached scope. A denied or corrupt batch result cannot revive stale Parts.
  useEffect(() => {
    if (!detailFailures.length || lastEvictedDetailResult.current === detailsQuery.dataUpdatedAt) return
    lastEvictedDetailResult.current = detailsQuery.dataUpdatedAt
    const failed = new Set(detailFailures.map((failure) => failure.projectId))
    queryClient.setQueriesData<ProjectViewDetailsBatchOutcome>(
      { queryKey: ['project-view-details'] },
      (current) => {
        if (!current || !Object.keys(current.detailsByProject).some((id) => failed.has(id))) return current
        return {
          ...current,
          detailsByProject: Object.fromEntries(Object.entries(current.detailsByProject).filter(([id]) => !failed.has(id))),
        }
      },
    )
    // An unavailable outcome can mean access was removed after the catalog
    // read. Drop old catalog pages and refresh the authorized projection.
    queryClient.removeQueries({ queryKey: ['project-catalog'] })
    queryClient.removeQueries({ queryKey: ['part-catalog'] })
    void queryClient.resetQueries({ queryKey: projectViewCatalogQueryKey(identity), exact: true })
  }, [detailFailures, detailsQuery.dataUpdatedAt, identity, queryClient])
  const partsNested = tab === 'parts'
    && Boolean(projectLens)
    && sort === 'assembly'
    && !q
    && preferences.partFilters.kinds.length === 0
    && preferences.partFilters.projectIds.length === 0
    && preferences.partFilters.updated === 'any'
  const partColumns = !partsNested && Boolean(projectLens) && !storedPartColumns.includes('parent')
    ? [...storedPartColumns, 'parent' as const]
    : storedPartColumns

  const nestedParts = useMemo(() => {
    if (!partsNested || !projectLens) return []
    const details = detailsByProject[projectLens]
    return details
      ? buildProjectViewPartOccurrences(details, new Set(preferences.parts.collapsed))
      : []
  }, [detailsByProject, partsNested, preferences.parts.collapsed, projectLens])
  const items = useMemo<ProjectCatalogItem[]>(() => {
    if (!catalog || catalogQuery.isError) return []
    if (tab === 'projects') return visibleProjects
    if (partsNested) return nestedParts.slice((page - 1) * PROJECT_VIEW_PAGE_SIZE, page * PROJECT_VIEW_PAGE_SIZE)
    return (partPageQuery.data?.items ?? [])
      .filter((part) => activeAuthorizedIds.has(part.project_id))
      .map(normalizeProjectViewCatalogPart)
  }, [activeAuthorizedIds, catalog, catalogQuery.isError, nestedParts, page, partPageQuery.data, partsNested, tab, visibleProjects])

  const facets = useMemo(() => (
    catalog?.serverFacets && detailFailures.length === 0
      ? buildProjectViewFacets(activeProjects, groups, catalog.serverFacets) : {
      groups: [], kinds: { part: 0, subassembly: 0 }, projects: [],
    }
  ), [activeProjects, catalog, detailFailures.length, groups])
  const searchQuery = useQuery({
    queryKey: ['project-view-search', identity.organizationId ?? null, identity.userId ?? null, identity.accessContext, q, searchPage],
    queryFn: async ({ signal }) => {
      try { return await fetchProjectViewSearchRuntime(identity, q, searchPage, signal) }
      catch (error) { clearOnTerminal(error); throw error }
    },
    enabled: hasScope && Boolean(q) && !catalogQuery.isError,
    refetchOnWindowFocus: 'always',
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  })
  const searchResults = useMemo(() => (
    q && !searchQuery.isError && searchQuery.data && catalog
      ? normalizeProjectViewSearchPage({
          ...searchQuery.data,
          items: (searchQuery.data.items ?? []).filter((hit) => activeAuthorizedIds.has(hit.project.id)),
        }, groups)
      : EMPTY_PROJECT_VIEW_SEARCH_RESULTS
  ), [activeAuthorizedIds, catalog, groups, q, searchQuery.data, searchQuery.isError])

  const updateParams = useCallback((updates: Record<string, string | null>, resetPage = true) => {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(updates)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    if (resetPage) {
      next.delete('cursor')
      next.delete('page')
      next.delete('selection')
      next.delete('scroll')
    }
    setParams(next, { replace: true })
  }, [params, setParams])

  const updatePreferences = useCallback((change: (draft: ProjectViewPreferences) => void) => {
    personalPreferences.update(change)
  }, [personalPreferences])

  // Advisory browser hint; the server enforces scoped uniqueness and preserves unchanged legacy names.
  const projectNameTaken = useCallback((projectId: string, name: string) => {
    const candidate = name.trim().toLocaleLowerCase()
    const candidates = catalog?.serverFacets?.projects ?? []
    const original = visibleProjects.find((project) => project.id === projectId)
      ?? candidates.find((project) => project.id === projectId)
    if (original?.name?.trim().toLocaleLowerCase() === candidate) return false
    return Boolean(candidate) && [...visibleProjects, ...candidates].some((project) => (
      project.id !== projectId && project.name?.trim().toLocaleLowerCase() === candidate
    ))
  }, [catalog?.serverFacets?.projects, visibleProjects])

  const selectedGroup = visibleGroups.find((group) => group.id === groupId)
  const selectedProject = visibleProjects.find((project) => project.id === projectLens)
  const scopeLabel = selectedProject?.name
    ?? facets.projects.find((project) => project.id === projectLens)?.name
    ?? (selectedGroup ? projectViewGroupLabel(selectedGroup, visibleGroups) : undefined)
    ?? (status === 'archived' ? 'Archived' : 'All Projects')
  const detailsLoading = needsDetails && (lensQuery.isLoading || (detailProjects.length > 0 && detailsQuery.isLoading))
  const projectInCurrentScope = useCallback((project: ProjectViewProject) => {
    if (status === 'archived') return project.status === 'archived'
    if (project.status === 'archived') return false
    if (groupId && !project.groupIds.includes(groupId)) return false
    if (projectLens && project.id !== projectLens) return false
    return true
  }, [groupId, projectLens, status])
  const effectivePage = tab === 'projects'
    ? Math.floor((projectPageQuery.data?.offset ?? (page - 1) * PROJECT_VIEW_PAGE_SIZE) / PROJECT_VIEW_PAGE_SIZE) + 1
    : partsNested ? page
      : Math.floor((partPageQuery.data?.offset ?? (page - 1) * PROJECT_VIEW_PAGE_SIZE) / PROJECT_VIEW_PAGE_SIZE) + 1
  const totalCount = tab === 'projects'
    ? projectPageQuery.data?.total_count ?? 0
    : partsNested ? nestedParts.length : partPageQuery.data?.total_count ?? 0
  const candidateOrganizationId = identity.organizationId
  const candidateUserId = identity.userId
  const candidateAccessContext = identity.accessContext
  const candidateProjects = useCallback(
    () => fetchProjectViewProjectCandidatesRuntime({
      organizationId: candidateOrganizationId,
      userId: candidateUserId,
      accessContext: candidateAccessContext,
    }, []),
    [candidateOrganizationId, candidateUserId, candidateAccessContext],
  )
  const selectMatchingProjects = async () => {
    const snapshot = await fetchProjectViewSelectionRuntime(identity, projectInput)
    if ((snapshot.items ?? []).length !== snapshot.total_count) {
      throw new ProjectCatalogRuntimeError('The project selection is incomplete.', 'catalog_incomplete')
    }
    return (snapshot.items ?? []).map((project) => normalizeProjectViewProject(project, groups))
  }
  const resolveProjectsByIds = async (ids: readonly string[]) => {
    if (!ids.length) return []
    const snapshot = await fetchProjectViewSelectionRuntime(identity, {
      status: status === 'archived' ? 'archived' : 'active', projectIds: [...ids],
    })
    return (snapshot.items ?? []).map((project) => normalizeProjectViewProject(project, groups))
  }

  return {
    tab,
    q,
    status,
    sort,
    direction,
    density,
    groupBy,
    projectColumns,
    partColumns,
    projectFilters: preferences.projectFilters,
    partFilters: preferences.partFilters,
    filterCount: projectViewFilterCount(tab, preferences.projectFilters, preferences.partFilters),
    facets,
    searchResults,
    searchPage,
    setSearchPage: (nextPage) => setSearchPage(Math.max(1, Math.trunc(nextPage) || 1)),
    searchLoading: searchQuery.isLoading,
    searchError: searchQuery.error,
    partsNested,
    projectLens,
    groupId,
    page: effectivePage,
    scopeLabel,
    groups: visibleGroups,
    allProjects: visibleProjects,
    detailsByProject,
    detailFailures,
    projectNameTaken,
    projectInCurrentScope,
    canCreateGroups: catalog?.canCreateGroups ?? false,
    activeCount: new Set([
      ...activeAuthorizedIds,
      ...pageProjects.filter((project) => project.status === 'creating').map((project) => project.id),
    ]).size,
    archivedCount: catalog?.archivedTotalCount ?? 0,
    loadProjectCandidates: candidateProjects,
    selectMatchingProjects,
    resolveProjectsByIds,
    selectionScopeKey: [identity.organizationId, identity.userId, identity.accessContext, tab, status, groupId, projectLens].join('\u001f'),
    pageSnapshotAt: projectPageQuery.dataUpdatedAt,
    setGroup: (nextGroup) => updateParams({ filter: null, project: null, group: nextGroup || null }),
    showAllProjects: () => updateParams({ filter: null, group: null, project: null }),
    showArchivedProjects: () => updateParams({ tab: null, filter: 'archived', group: null, project: null }),
    showProjectParts: (projectId) => {
      updatePreferences((draft) => { draft.parts.sort = 'assembly' })
      updateParams({ tab: 'parts', project: projectId, group: null, filter: null, sort: null, q: null })
    },
    items,
    totalCount,
    offset: tab === 'projects' ? projectPageQuery.data?.offset ?? 0
      : partsNested ? (effectivePage - 1) * PROJECT_VIEW_PAGE_SIZE : partPageQuery.data?.offset ?? 0,
    restarted: Boolean(catalog?.restarted || projectPageQuery.data?.restarted || partPageQuery.data?.restarted),
    hasNext: effectivePage * PROJECT_VIEW_PAGE_SIZE < totalCount,
    hasPrevious: effectivePage > 1,
    isLoading: catalogQuery.isLoading || (tab === 'projects' ? projectPageQuery.isLoading
      : partsNested ? detailsLoading : partPageQuery.isLoading),
    isFetching: catalogQuery.isFetching || (tab === 'projects' ? projectPageQuery.isFetching
      : partsNested ? detailsQuery.isFetching || lensQuery.isFetching : partPageQuery.isFetching),
    error: catalogQuery.error ?? (tab === 'projects' ? projectPageQuery.error
      : partsNested ? lensQuery.error ?? detailsQuery.error : partPageQuery.error),
    setTab: (nextTab) => {
      if (nextTab === 'parts' && projectLens) {
        updatePreferences((draft) => { draft.parts.sort = 'assembly' })
      }
      updateParams({
        tab: nextTab === 'parts' ? 'parts' : null,
        filter: nextTab === 'parts' ? null : status || null,
        sort: null,
        direction: null,
        density: null,
        groupBy: null,
      })
    },
    submitSearch: (nextQ) => {
      setSearchPage(1)
      updateParams({ q: nonEmpty(nextQ) || null })
    },
    setStatus: (nextStatus) => updateParams({ filter: nextStatus === 'archived' ? 'archived' : null }),
    setSort: (nextSort) => {
      if (tab === 'projects' && PROJECT_SORTS.has(nextSort as ProjectViewProjectSort)) {
        updatePreferences((draft) => { draft.projects.sort = nextSort as ProjectViewProjectSort })
      }
      if (tab === 'parts' && PART_SORTS.has(nextSort as ProjectViewPartSort)) {
        updatePreferences((draft) => {
          draft.parts.sort = nextSort as ProjectViewPartSort
          if (nextSort !== 'assembly' && !draft.parts.columns.includes('parent')) draft.parts.columns.push('parent')
        })
      }
      updateParams({ sort: null, direction: null }, true)
    },
    setDirection: () => updateParams({ direction: null }, false),
    setDensity: (nextDensity) => {
      updatePreferences((draft) => {
        if (tab === 'projects') draft.projects.density = nextDensity
        else draft.parts.density = nextDensity
      })
      updateParams({ density: null }, false)
    },
    setGroupBy: (nextGroupBy) => {
      updatePreferences((draft) => { draft.projects.groupBy = nextGroupBy })
      updateParams({ groupBy: null }, false)
    },
    toggleProjectColumn: (column) => {
      updatePreferences((draft) => { draft.projects.columns = toggleValue(draft.projects.columns, column) })
      updateParams({ projectColumns: null }, false)
    },
    togglePartColumn: (column) => {
      updatePreferences((draft) => { draft.parts.columns = toggleValue(draft.parts.columns, column) })
      updateParams({ partColumns: null }, false)
    },
    toggleProjectGroupFilter: (nextGroupId) => {
      updatePreferences((draft) => {
        draft.projectFilters.groupIds = toggleValue(draft.projectFilters.groupIds, nextGroupId)
      })
      updateParams({}, true)
    },
    setProjectUpdatedFilter: (updated) => {
      updatePreferences((draft) => { draft.projectFilters.updated = updated })
      updateParams({}, true)
    },
    togglePartKindFilter: (kind) => {
      updatePreferences((draft) => {
        draft.partFilters.kinds = toggleValue(draft.partFilters.kinds, kind)
      })
      updateParams({}, true)
    },
    togglePartProjectFilter: (projectId) => {
      updatePreferences((draft) => {
        draft.partFilters.projectIds = toggleValue(draft.partFilters.projectIds, projectId)
      })
      updateParams({}, true)
    },
    setPartUpdatedFilter: (updated) => {
      updatePreferences((draft) => { draft.partFilters.updated = updated })
      updateParams({}, true)
    },
    togglePartCollapse: (occurrenceKey) => {
      updatePreferences((draft) => {
        draft.parts.collapsed = toggleValue(draft.parts.collapsed, occurrenceKey)
      })
    },
    clearFilters: () => {
      updatePreferences((draft) => {
        if (tab === 'projects') draft.projectFilters = { updated: 'any', groupIds: [] }
        else draft.partFilters = { kinds: [], projectIds: [], updated: 'any' }
      })
      updateParams({}, true)
    },
    resetViewPreferences: () => {
      updatePreferences((draft) => {
        const defaults = normalizeProjectViewPreferences(DEFAULT_PROJECT_VIEW_PREFERENCES)
        draft.projects = defaults.projects
        draft.parts = defaults.parts
      })
      updateParams({ sort: null, direction: null, density: null, groupBy: null, projectColumns: null, partColumns: null })
    },
    clearProjectLens: () => updateParams({ project: null }),
    setPage: (nextPage) => updateParams({ page: nextPage > 1 ? String(Math.trunc(nextPage)) : null }, false),
    nextPage: () => updateParams({ page: String(page + 1) }, false),
    previousPage: () => updateParams({ page: page > 2 ? String(page - 1) : null }, false),
    reload: () => {
      if (!hasScope) return
      void catalogQuery.refetch()
      if (tab === 'projects') void projectPageQuery.refetch()
      if (tab === 'parts' && !partsNested) void partPageQuery.refetch()
      if (needsDetails && detailProjects.length > 0) void detailsQuery.refetch()
      if (q) void searchQuery.refetch()
    },
    rememberSelection: (id, scrollTop) => updateParams({
      selection: id,
      scroll: String(Math.max(0, Math.round(scrollTop ?? window.scrollY))),
    }, false),
    restoredSelection: nonEmpty(params.get('selection')) || undefined,
    restoredScroll: Number(params.get('scroll') || '0') || undefined,
  }
}
