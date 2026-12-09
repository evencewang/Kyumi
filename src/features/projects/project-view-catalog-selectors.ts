import type {
  ProjectViewGroup,
  ProjectViewPart,
  ProjectViewPartFilters,
  ProjectViewPartSort,
  ProjectViewProject,
  ProjectViewProjectDetails,
  ProjectViewProjectFilters,
  ProjectViewProjectSort,
  ProjectViewServerFacets,
} from './project-view-model'
import { displayProjectIdentity } from '@/features/_shared'

const DAY = 24 * 60 * 60 * 1_000

function compareNullable(a: string | null | undefined, b: string | null | undefined) {
  return (a ?? '').localeCompare(b ?? '')
}

function compareDatesDescending(a: string | null | undefined, b: string | null | undefined) {
  const aTime = a ? Date.parse(a) : Number.NaN
  const bTime = b ? Date.parse(b) : Number.NaN
  if (!Number.isFinite(aTime) && !Number.isFinite(bTime)) return 0
  if (!Number.isFinite(aTime)) return 1
  if (!Number.isFinite(bTime)) return -1
  return bTime - aTime
}

function inUpdatedWindow(value: string | null | undefined, days: 7 | 30, now: number) {
  if (!value) return false
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return false
  return timestamp <= now && timestamp >= now - days * DAY
}

export function projectViewProjectTimestamp(project: ProjectViewProject): string | null {
  return project.contentUpdatedAt ?? null
}

export function filterProjectViewProjects(
  projects: ProjectViewProject[],
  filters: ProjectViewProjectFilters,
  query: string,
  now = Date.now(),
): ProjectViewProject[] {
  // [17 stand-in] filter and sort the complete project catalog in the browser · replace with GET /project-catalog group/date filters and created/updated sorts
  const needle = query.trim().toLocaleLowerCase()
  return projects.filter((project) => {
    if (filters.groupIds.length && !filters.groupIds.some((groupId) => project.groupIds.includes(groupId))) return false
    if (filters.updated !== 'any' && !inUpdatedWindow(
      projectViewProjectTimestamp(project),
      filters.updated === '7d' ? 7 : 30,
      now,
    )) return false
    return !needle || `${project.name} ${project.number ?? ''}`.toLocaleLowerCase().includes(needle)
  })
}

export function sortProjectViewProjects(
  projects: ProjectViewProject[],
  sort: ProjectViewProjectSort,
): ProjectViewProject[] {
  return projects.slice().sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    if (sort === 'created') return compareDatesDescending(a.createdAt, b.createdAt) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    return compareDatesDescending(projectViewProjectTimestamp(a), projectViewProjectTimestamp(b)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  })
}

export function collectProjectViewParts(
  projects: ProjectViewProject[],
  detailsByProject: Record<string, ProjectViewProjectDetails>,
): ProjectViewPart[] {
  return projects.flatMap((project) => detailsByProject[project.id]?.parts ?? [])
}

export function filterProjectViewParts(
  parts: ProjectViewPart[],
  filters: ProjectViewPartFilters,
  query: string,
  now = Date.now(),
): ProjectViewPart[] {
  // [17 stand-in] filter and sort complete Parts details in the browser · replace with GET /part-catalog kind/group/date filters, part-number query, and updated/assembly sorts
  const needle = query.trim().toLocaleLowerCase()
  return parts.filter((part) => {
    if (filters.kinds.length && !filters.kinds.includes(part.kind)) return false
    if (filters.projectIds.length && !filters.projectIds.includes(part.projectId)) return false
    if (filters.updated !== 'any' && !inUpdatedWindow(
      part.updatedAt,
      filters.updated === '7d' ? 7 : 30,
      now,
    )) return false
    return !needle || `${part.name} ${part.number ?? ''}`.toLocaleLowerCase().includes(needle)
  })
}

export function sortProjectViewParts(
  parts: ProjectViewPart[],
  sort: ProjectViewPartSort,
): ProjectViewPart[] {
  return parts.slice().sort((a, b) => {
    if (sort === 'name') return a.name.localeCompare(b.name) || a.projectName.localeCompare(b.projectName) || a.id.localeCompare(b.id)
    if (sort === 'updated') {
      if (!a.updatedAt && !b.updatedAt) return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
      if (!a.updatedAt) return 1
      if (!b.updatedAt) return -1
      return compareDatesDescending(a.updatedAt, b.updatedAt) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
    }
    return a.projectName.localeCompare(b.projectName)
      || compareNullable(a.number, b.number) || a.id.localeCompare(b.id)
  })
}

export interface ProjectViewPartProjectFacet {
  id: string
  name: string
  count: number | null
}

export interface ProjectViewFacets {
  groups: Array<ProjectViewGroup & { count: number }>
  kinds: Record<ProjectViewPart['kind'], number>
  projects: ProjectViewPartProjectFacet[]
}

export function buildProjectViewFacets(
  activeProjects: ProjectViewProject[],
  groups: ProjectViewGroup[],
  serverFacets: ProjectViewServerFacets,
): ProjectViewFacets {
  const groupCounts = new Map(serverFacets.groups.map((group) => [group.id, group.count]))
  return {
    groups: groups.map((group) => ({ ...group, count: groupCounts.get(group.id) ?? 0 })),
    kinds: serverFacets.kinds,
    projects: serverFacets.projects?.map((project) => ({
      id: project.id,
      name: displayProjectIdentity(project.name),
      count: project.count,
    })) ?? activeProjects.map((project) => ({
      id: project.id,
      name: project.name,
      count: project.partCount ?? null,
    })),
  }
}

export function projectViewFilterCount(
  mode: 'projects' | 'parts',
  projectFilters: ProjectViewProjectFilters,
  partFilters: ProjectViewPartFilters,
): number {
  return mode === 'projects'
    ? Number(projectFilters.updated !== 'any')
      + Number(projectFilters.groupIds.length > 0)
    : Number(partFilters.kinds.length > 0)
      + Number(partFilters.projectIds.length > 0)
      + Number(partFilters.updated !== 'any')
}
