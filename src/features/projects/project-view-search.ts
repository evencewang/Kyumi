import { collectProjectViewParts } from './project-view-catalog-selectors'
import { serializeOccurrencePath } from '@/features/_shared'
import type { CatalogSearchPageWire } from './project-catalog-runtime-client'
import { normalizeProjectViewCatalogPart, normalizeProjectViewProject } from './project-view-model'
import type {
  ProjectViewFile,
  ProjectViewPart,
  ProjectViewProject,
  ProjectViewProjectDetails,
  ProjectViewGroup,
} from './project-view-model'

export type ProjectViewSearchResult =
  | { kind: 'project'; key: string; project: ProjectViewProject }
  | { kind: 'part'; key: string; part: ProjectViewPart }
  | {
      kind: 'file'
      key: string
      file: ProjectViewFile
      project: ProjectViewProject
      part: ProjectViewPart | null
    }

export interface ProjectViewSearchResults {
  projects: Array<Extract<ProjectViewSearchResult, { kind: 'project' }>>
  parts: Array<Extract<ProjectViewSearchResult, { kind: 'part' }>>
  files: Array<Extract<ProjectViewSearchResult, { kind: 'file' }>>
  totalCount: number
  page?: number
}

export const EMPTY_PROJECT_VIEW_SEARCH_RESULTS: ProjectViewSearchResults = {
  projects: [],
  parts: [],
  files: [],
  totalCount: 0,
}

/** The search service returns one hit per placement. Use its usage path as
 * the workspace destination; never infer a placement from a Part ID. */
export function normalizeProjectViewSearchPage(
  page: CatalogSearchPageWire,
  groups: ProjectViewGroup[],
): ProjectViewSearchResults {
  const projects: ProjectViewSearchResults['projects'] = []
  const parts: ProjectViewSearchResults['parts'] = []
  const files: ProjectViewSearchResults['files'] = []
  for (const hit of page.items ?? []) {
    const project = normalizeProjectViewProject(hit.project, groups)
    const usagePath = hit.usage_path ?? []
    const parentPath = (hit.parent_path ?? []).slice()
    if (parentPath[0]?.trim().toLocaleLowerCase() === project.name.trim().toLocaleLowerCase()) parentPath.shift()
    const part = hit.part ? {
      ...normalizeProjectViewCatalogPart(hit.part),
      parentPartId: hit.parent_part_id ?? null,
      parentName: parentPath.at(-1) ?? project.name,
      assemblyPath: parentPath,
      occurrencePath: usagePath.length ? serializeOccurrencePath(usagePath) : undefined,
      occurrenceKey: usagePath.length ? serializeOccurrencePath(usagePath) : undefined,
    } : null
    if (hit.kind === 'project') projects.push({ kind: 'project', key: hit.key, project })
    if (hit.kind === 'part' && part) parts.push({ kind: 'part', key: hit.key, part })
    if (hit.kind === 'file' && hit.file) files.push({ kind: 'file', key: hit.key, file: hit.file, project, part })
  }
  return { projects, parts, files, totalCount: page.total_count, page: page.page }
}

export function buildProjectViewSearchResults(
  activeProjects: ProjectViewProject[],
  detailsByProject: Record<string, ProjectViewProjectDetails>,
  query: string,
  additionalParts: readonly ProjectViewPart[] = [],
): ProjectViewSearchResults {
  // [17 stand-in] combine project, part-number, and filename matches in the browser · replace with GET /search?q= returning project and parent-path identities
  const needle = query.trim().toLocaleLowerCase()
  if (!needle) return EMPTY_PROJECT_VIEW_SEARCH_RESULTS
  const projects = activeProjects
    .filter((project) => `${project.name} ${project.number ?? ''}`.toLocaleLowerCase().includes(needle))
    .map((project) => ({ kind: 'project' as const, key: `project:${project.id}`, project }))
  const activeProjectIds = new Set(activeProjects.map((project) => project.id))
  const allParts = [
    ...collectProjectViewParts(activeProjects, detailsByProject),
    ...additionalParts.filter((part) => activeProjectIds.has(part.projectId)),
  ]
  const parts = allParts
    .filter((part) => `${part.name} ${part.number ?? ''}`.toLocaleLowerCase().includes(needle))
    .map((part) => ({ kind: 'part' as const, key: `part:${part.projectId}:${part.id}`, part }))
  const files = activeProjects.flatMap((project) => {
    const details = detailsByProject[project.id]
    if (!details) return []
    return details.files
      .filter((file) => file.name.toLocaleLowerCase().includes(needle))
      .map((file) => ({
        kind: 'file' as const,
        key: `file:${project.id}:${file.id}`,
        file,
        project,
        // [17 stand-in] project files expose no part_id; use summary member links when present and otherwise open the project · replace with a combined catalog search endpoint returning each file hit's project and parent assembly path
        part: details.parts.find((candidate) => candidate.fileIds.includes(file.id)) ?? null,
      }))
  })
  return {
    projects,
    parts,
    files,
    totalCount: projects.length + parts.length + files.length,
  }
}
