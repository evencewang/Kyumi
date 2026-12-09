import { useEffect, useMemo, useRef, useState } from 'react'

import { KyumiEmptyState, KyumiSkeleton } from '@/components/ui/kyumi-content'
import { KyumiIcon } from '@/design-system'

import type { ProjectCatalogItemWire } from './project-catalog-runtime-client'
import type { ProjectMutationWire } from './project-management-runtime-client'
import { ProjectManagementRuntimeError } from './project-management-runtime-client'
import {
  ProjectGroups,
  type ProjectGroupLayer,
  type ProjectGroupOperations,
  type ProjectGroupSurfaceToast,
} from './ProjectGroups'
import { buildProjectViewRows, projectViewGroupLabel, type ProjectViewGroup, type ProjectViewPart, type ProjectViewProject } from './project-view-model'
import { ProjectViewAdjustMenu, ProjectViewFilterMenu, ProjectViewSearchPanel } from './project-view-menus'
import { ProjectViewPagination } from './project-view-pagination-controls'
import {
  sameProjectViewSelection,
  toggleProjectViewPageSelection,
  PROJECT_VIEW_PAGE_SIZE,
} from './project-view-pagination'
import { ProjectViewPartRow, ProjectViewProjectGlyph, ProjectViewProjectRow } from './project-view-row'
import { ProjectViewSelectionBar } from './project-view-selection-bar'
import { ProjectViewTopBar } from './project-view-top-bar'
import type { ProjectCatalogTool } from './use-project-catalog-tool'
import type { ProjectBatchMutationResult } from './use-project-management-tool'

import './project-catalog.css'

export interface ProjectCatalogProps {
  groupAuthorNames?: Record<string, string>
  groupOperations?: ProjectGroupOperations
  currentUserId?: string | null
  management?: {
    archive: (project: ProjectCatalogItemWire) => Promise<ProjectMutationWire>
    restore: (project: ProjectCatalogItemWire, expectedUpdatedAt?: string) => Promise<ProjectMutationWire>
    archiveProjects?: (projects: readonly ProjectCatalogItemWire[]) => Promise<ProjectBatchMutationResult>
    restoreProjects?: (projects: ReadonlyArray<{ project: ProjectCatalogItemWire; expectedUpdatedAt: string }>) => Promise<ProjectBatchMutationResult>
    rename: (project: ProjectCatalogItemWire, name: string) => Promise<ProjectMutationWire>
    properties: (project: ProjectCatalogItemWire) => void
    moveToGroup?: (project: ProjectCatalogItemWire) => void
    showParts: (projectId: string) => void
    deleteSelected: (projects: ProjectViewProject[]) => void
    /** Deletes a project still importing (R292); the Importing row's menu needs it. */
    cancelImport: (project: ProjectCatalogItemWire) => Promise<void>
  }
  canCreateProject: boolean
  isOrganizationMember?: boolean
  onCreateProject: () => void
  onDeleteProject: (project: ProjectViewProject) => void
  deletedProjectIds?: readonly string[]
  onOpenDisplayOptions?: () => void
  onOpenFilter?: () => void
  onOpenPart: (part: ProjectViewPart) => void
  onOpenProject: (project: ProjectViewProject) => void
  onOpenProjectAtPart?: (part: ProjectViewPart) => void
  onOpenScope?: () => void
  tool: ProjectCatalogTool
}

interface InlineRenameState {
  projectId: string
  value: string
  pending: boolean
  error: string | null
}

interface ProjectViewToastState {
  message: string
  undo?: () => void | Promise<void>
  retry?: () => void | Promise<void>
}

type ProjectViewCatalogLayer = null
  | { kind: 'filter' }
  | { kind: 'adjust'; sortOpen: boolean }

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function projectCountLabel(count: number) {
  return `${count} ${count === 1 ? 'project' : 'projects'}`
}

function bulkOutcomeMessage(successCount: number, failureCount: number, verb: 'archived' | 'restored', unknownCount = 0) {
  const success = `${projectCountLabel(successCount)} ${verb}`
  return `${success}${failureCount ? ` · ${failureCount} failed` : ''}${unknownCount ? ` · ${unknownCount} ${unknownCount === 1 ? 'outcome' : 'outcomes'} unknown` : ''}`
}

function ProjectTableHead({
  allSelected,
  onToggleAll,
  selectionEnabled,
  someSelected,
  tool,
}: {
  allSelected: boolean
  onToggleAll: () => void
  selectionEnabled: boolean
  someSelected: boolean
  tool: ProjectCatalogTool
}) {
  const projectMode = tool.tab === 'projects'
  return (
    <div className="k-project-view-table-head" role="row">
      <span className="k-project-view-checkbox-slot" role="columnheader">
        {projectMode && selectionEnabled ? (
          <button
            aria-checked={someSelected && !allSelected ? 'mixed' : allSelected}
            aria-label="Select all projects"
            className={`k-project-view-checkbox${allSelected ? ' s-checked' : ''}${someSelected && !allSelected ? ' s-mixed' : ''}`}
            onClick={onToggleAll}
            role="checkbox"
            type="button"
          >
            {allSelected ? '✓' : someSelected ? '−' : null}
          </button>
        ) : null}
      </span>
      <span className="k-project-view-glyph" role="columnheader" />
      <span className="k-project-view-name" role="columnheader">Name</span>
      {(projectMode ? tool.projectColumns : tool.partColumns).map((column) => {
        const labels = {
          pn: 'Part number',
          rev: 'Rev',
          updated: 'Updated',
          group: 'Group',
          parts: 'Parts',
          project: 'Project',
          parent: 'Parent',
        } as const
        return <span className={`k-project-view-cell k-project-view-cell--${column}`} key={column} role="columnheader">{labels[column]}</span>
      })}
      <span className="k-project-view-row-actions" role="columnheader" />
    </div>
  )
}

function ProjectTableSkeleton() {
  return (
    <div aria-label="Loading catalog" className="k-project-view-loading" role="status">
      {Array.from({ length: 6 }, (_, index) => (
        <div className="k-project-view-skeleton-row" key={index} role="row">
          <span className="k-project-view-checkbox-slot" role="cell" />
          <span className="k-project-view-glyph" role="cell"><KyumiSkeleton className="k-project-view-skeleton-glyph" /></span>
          <span className="k-project-view-name k-project-view-skeleton-name" role="cell"><KyumiSkeleton /></span>
          <span className="k-project-view-cell k-project-view-cell--pn" role="cell"><KyumiSkeleton /></span>
          <span className="k-project-view-cell k-project-view-cell--rev" role="cell"><KyumiSkeleton className="k-project-view-skeleton-revision" /></span>
          <span className="k-project-view-cell k-project-view-cell--updated" role="cell"><KyumiSkeleton /></span>
          <span className="k-project-view-row-actions" role="cell" />
        </div>
      ))}
      <span className="sr-only">Loading catalog…</span>
    </div>
  )
}

export function ProjectCatalog({
  canCreateProject,
  currentUserId,
  deletedProjectIds = [],
  groupAuthorNames,
  groupOperations,
  management,
  onCreateProject,
  onDeleteProject,
  onOpenDisplayOptions,
  onOpenFilter,
  onOpenPart,
  onOpenProject,
  onOpenProjectAtPart,
  onOpenScope,
  tool,
}: ProjectCatalogProps) {
  const projectMode = tool.tab === 'projects'
  const [searchOpen, setSearchOpen] = useState(Boolean(tool.q))
  const [searchEdit, setSearchEdit] = useState<{ source: string; value: string } | null>(null)
  const [rename, setRename] = useState<InlineRenameState | null>(null)
  const [toast, setToast] = useState<ProjectViewToastState | null>(null)
  const [groupLayer, setGroupLayer] = useState<ProjectGroupLayer>(null)
  const [catalogLayer, setCatalogLayer] = useState<ProjectViewCatalogLayer>(null)
  const [bulkPending, setBulkPending] = useState(false)
  const bulkPendingRef = useRef(false)
  const statusPendingIds = useRef(new Set<string>())
  const catalogRef = useRef<HTMLElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const search = searchEdit?.source === tool.q ? searchEdit.value : tool.q
  const selectionScopeKey = tool.selectionScopeKey ?? `${tool.tab}\u001f${tool.status}\u001f${tool.groupId}\u001f${tool.projectLens}`
  const [selectionState, setSelectionState] = useState<{
    scopeKey: string
    ids: Set<string>
    projects: Map<string, ProjectViewProject>
    allMatchIds: Set<string> | null
    allMatchAt: number
    allMatchQuery: string
  }>(() => ({
    scopeKey: selectionScopeKey,
    ids: new Set(),
    projects: new Map(),
    allMatchIds: null,
    allMatchAt: 0,
    allMatchQuery: '',
  }))

  useEffect(() => {
    if (!deletedProjectIds.length) return
    const deleted = new Set(deletedProjectIds)
    setSelectionState((current) => ({
      ...current,
      ids: new Set([...current.ids].filter((id) => !deleted.has(id))),
    }))
  }, [deletedProjectIds])
  let selectedIds = selectionState.ids
  if (selectionState.scopeKey !== selectionScopeKey) {
    selectedIds = new Set()
    setSelectionState({ scopeKey: selectionScopeKey, ids: selectedIds, projects: new Map(), allMatchIds: null, allMatchAt: 0, allMatchQuery: '' })
  }
  const setSelectedIds = (update: (current: Set<string>) => Set<string>) => {
    setSelectionState((current) => {
      const prior = current.scopeKey === selectionScopeKey ? current : {
        scopeKey: selectionScopeKey, ids: new Set<string>(), projects: new Map<string, ProjectViewProject>(),
        allMatchIds: null, allMatchAt: 0, allMatchQuery: '',
      }
      const ids = update(prior.ids)
      const pageSources = new Map((projectMode ? tool.items as ProjectViewProject[] : []).map((project) => [project.id, project]))
      const projects = new Map<string, ProjectViewProject>()
      for (const id of ids) {
        const source = prior.projects.get(id) ?? pageSources.get(id)
        if (source) projects.set(id, source)
      }
      return { ...prior, ids, projects }
    })
  }
  const scopedProjects = useMemo(
    () => projectMode ? tool.items as ProjectViewProject[] : [],
    [projectMode, tool.items],
  )
  const page = tool.page
  const pageProjects = scopedProjects
  const projectRows = useMemo(() => projectMode ? buildProjectViewRows(
    pageProjects,
    tool.groups,
    tool.groupBy,
  ) : [], [pageProjects, projectMode, tool.groupBy, tool.groups])
  const pageProjectIds = useMemo(() => pageProjects.map((project) => project.id), [pageProjects])
  const allPageSelected = pageProjectIds.length > 0 && pageProjectIds.every((id) => selectedIds.has(id))
  const currentQuerySignature = JSON.stringify([
    tool.status, tool.groupId, tool.q,
    tool.projectFilters.groupIds, tool.projectFilters.updated,
  ])
  const allScopedSelected = (tool.totalCount === pageProjectIds.length
    && sameProjectViewSelection(selectedIds, new Set(pageProjectIds))) || Boolean(selectionState.allMatchIds
    && selectionState.allMatchQuery === currentQuerySignature
    && selectionState.allMatchAt === tool.pageSnapshotAt
    && selectionState.allMatchIds.size === tool.totalCount
    && sameProjectViewSelection(selectedIds, selectionState.allMatchIds))
  const selectedProjects = useMemo(() => {
    const projects = new Map([...tool.allProjects.map((project) => [project.id, project] as const), ...selectionState.projects])
    return [...selectedIds].flatMap((id) => {
      const project = projects.get(id)
      return project ? [project] : []
    })
  }, [selectedIds, selectionState.projects, tool.allProjects])
  const paged = projectMode && tool.totalCount > PROJECT_VIEW_PAGE_SIZE
  const actionBarVisible = projectMode && (selectedIds.size >= 2 || (selectedIds.size >= 1 && paged))
  const selectionBarBottom = paged ? 76 : 24
  const toastBottom = actionBarVisible ? selectionBarBottom + 42 + 8 : 12
  const selectedGroup = tool.groups.find((group) => group.id === tool.groupId)
  const activeFacetIds = new Set(tool.facets.projects.map((project) => project.id))
  const allGroupProjectsArchived = Boolean((tool.detailFailures?.length ?? 0) === 0 && selectedGroup?.projectIds.length
    && selectedGroup.projectIds.every((id) => !activeFacetIds.has(id)))
  const emptySelectedGroup = Boolean(
    projectMode
    && selectedGroup
    && !selectedGroup.projectIds.length
    && !tool.q
    && tool.status !== 'archived'
  )
  const hasCatalogFilters = tool.filterCount > 0
  const detailFailures = tool.detailFailures ?? []
  const partialDetailsMessage = tool.items.length > 0
    ? `${detailFailures.length} ${detailFailures.length === 1 ? 'project' : 'projects'} could not be loaded. Other Parts remain visible.`
    : `${detailFailures.length} ${detailFailures.length === 1 ? 'project' : 'projects'} could not be loaded. Retry to load Parts.`

  useEffect(() => {
    if (tool.q) setSearchOpen(true)
  }, [tool.q])

  useEffect(() => {
    if (!searchOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (rename || groupLayer || catalogLayer) return
      if (document.querySelector('[role="menu"], [role="dialog"]')) return
      queueMicrotask(() => {
        if (event.defaultPrevented) return
        setSearchOpen(false)
        setSearchEdit(null)
        tool.submitSearch('')
      })
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [catalogLayer, groupLayer, rename, searchOpen, tool])

  useEffect(() => {
    if (!catalogLayer) return
    const closeOnPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (target.closest('.k-project-view-overlay, [data-project-view-trigger]')) return
      setCatalogLayer(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setCatalogLayer(null)
    }
    document.addEventListener('pointerdown', closeOnPointerDown)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [catalogLayer])

  useEffect(() => {
    if (!tool.restoredSelection) return
    const frame = requestAnimationFrame(() => {
      if (contentRef.current && tool.restoredScroll !== undefined) {
        contentRef.current.scrollTop = tool.restoredScroll
      }
      const rows = contentRef.current?.querySelectorAll<HTMLElement>('[data-project-id], [data-part-id]')
      const row = [...(rows ?? [])].find((candidate) => (
        candidate.dataset.projectId === tool.restoredSelection
        || candidate.dataset.partId === tool.restoredSelection
        || candidate.dataset.partOccurrenceKey === tool.restoredSelection
      ))
      row?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [tool.items, tool.restoredScroll, tool.restoredSelection])

  const emptyTitle = tool.q
    ? tool.searchResults.totalCount > 0
      ? projectMode ? `No matching projects for “${tool.q}”` : `No matching Parts for “${tool.q}”`
      : `Nothing matches “${tool.q}”`
    : hasCatalogFilters
      ? projectMode ? 'No projects match these filters' : 'No parts match these filters'
    : projectMode && allGroupProjectsArchived
      ? `Every project in ${selectedGroup?.name ?? 'this group'} is archived`
      : emptySelectedGroup
        ? `No projects in ${selectedGroup?.name ?? 'this group'} yet`
      : projectMode && tool.status === 'archived'
        ? 'Nothing archived'
    : projectMode
      ? 'No projects yet'
      : `No parts in ${tool.scopeLabel} yet`
  const emptyDescription = tool.q
    ? 'Search covers active projects, current Parts and Project Files. Choose a result above.'
    : hasCatalogFilters
      ? projectMode
        ? [
            tool.projectFilters.updated !== 'any'
              ? `Updated in the past ${tool.projectFilters.updated === '7d' ? '7 days' : '30 days'}`
              : '',
            tool.projectFilters.groupIds.length
              ? `Group ${tool.projectFilters.groupIds.map((id) => {
                const group = tool.groups.find((candidate) => candidate.id === id)
                return group ? projectViewGroupLabel(group, tool.groups) : 'Unknown'
              }).join(', ')}`
              : '',
          ].filter(Boolean).join(' · ')
        : [
            tool.partFilters.kinds.length ? `Kind ${tool.partFilters.kinds.join(', ')}` : '',
            tool.partFilters.projectIds.length
              ? `Project ${tool.partFilters.projectIds.map((id) => tool.allProjects.find((project) => project.id === id)?.name ?? 'Unknown').join(', ')}`
              : '',
            tool.partFilters.updated !== 'any'
              ? `Updated in the past ${tool.partFilters.updated === '7d' ? '7 days' : '30 days'}`
              : '',
          ].filter(Boolean).join(' · ')
    : projectMode && allGroupProjectsArchived
      ? 'The group still holds them; they are off the active list.'
      : emptySelectedGroup
        ? 'A group is a lens over projects that exist elsewhere; add some to see them here.'
      : projectMode && tool.status === 'archived'
        ? 'Archived projects leave every other scope and wait here for Restore.'
    : projectMode
      ? undefined
      : 'The master assembly is here; nothing has been added under it.'

  const firstRun = Boolean(
    projectMode
    && !tool.isLoading
    && !tool.error
    && detailFailures.length === 0
    && tool.items.length === 0
    && (tool.activeCount ?? tool.allProjects.filter((project) => project.status === 'active').length) === 0
    && !tool.q
    && !tool.groupId
    && !tool.projectLens
    && !tool.status
  )

  const cancelRename = () => setRename((current) => current?.pending ? current : null)

  const commitRename = async (project: ProjectViewProject) => {
    if (!rename || rename.projectId !== project.id || rename.pending || !management) return
    const name = rename.value.trim()
    if (!name || tool.projectNameTaken(project.id, name)) return
    if (name === project.name.trim()) {
      setRename(null)
      return
    }
    setRename((current) => current ? { ...current, pending: true, error: null } : current)
    try {
      await management.rename(project.source, name)
      setRename(null)
    } catch (error) {
      setRename((current) => current && current.projectId === project.id
        ? { ...current, pending: false, error: errorMessage(error, 'Could not rename the project.') }
        : current)
    }
  }

  const archiveProject = async (project: ProjectViewProject) => {
    if (!management || bulkPendingRef.current || statusPendingIds.current.has(project.id)) return
    statusPendingIds.current.add(project.id)
    try {
      const result = await management.archive(project.source)
      setSelectedIds((current) => {
        const next = new Set(current)
        next.delete(project.id)
        return next
      })
      setToast({
        message: `${project.name} archived`,
        undo: () => restoreProject(project, result.updated_at, false),
      })
    } catch (error) {
      setToast({ message: error instanceof ProjectManagementRuntimeError && error.certainty === 'uncertain'
        ? 'Archive result unknown. Refresh to check this project.'
        : errorMessage(error, 'Could not archive the project.') })
    } finally {
      statusPendingIds.current.delete(project.id)
    }
  }

  const restoreProject = async (
    project: ProjectViewProject,
    expectedUpdatedAt?: string,
    showSuccess = true,
  ) => {
    if (!management || bulkPendingRef.current || statusPendingIds.current.has(project.id)) return
    statusPendingIds.current.add(project.id)
    try {
      await management.restore(project.source, expectedUpdatedAt)
      if (showSuccess) setToast({ message: `${project.name} restored` })
    } catch (error) {
      setToast({ message: error instanceof ProjectManagementRuntimeError && error.certainty === 'uncertain'
        ? 'Restore result unknown. Refresh to check this project.'
        : errorMessage(error, 'Could not restore the project.') })
    } finally {
      statusPendingIds.current.delete(project.id)
    }
  }

  const runArchiveBatch = async (projects: ProjectViewProject[]): Promise<ProjectBatchMutationResult> => {
    if (!management) return { successes: [], failures: [] }
    if (management.archiveProjects) return management.archiveProjects(projects.map((project) => project.source))
    const successes: ProjectBatchMutationResult['successes'] = []
    const failures: ProjectBatchMutationResult['failures'] = []
    const unknown: NonNullable<ProjectBatchMutationResult['unknown']> = []
    for (const project of projects) {
      try {
        successes.push({ project: project.source, result: await management.archive(project.source) })
      } catch (error) {
        const outcome = { projectId: project.id, message: errorMessage(error, 'The archive request failed.') }
        if (error instanceof ProjectManagementRuntimeError && error.certainty === 'uncertain') unknown.push(outcome)
        else failures.push(outcome)
      }
    }
    return { successes, failures, unknown }
  }

  const runRestoreBatch = async (
    projects: ProjectBatchMutationResult['successes'],
  ): Promise<ProjectBatchMutationResult> => {
    if (!management) return { successes: [], failures: [] }
    const entries = projects.map((success) => ({
      project: success.project,
      expectedUpdatedAt: success.result.updated_at,
    }))
    if (management.restoreProjects) return management.restoreProjects(entries)
    const successes: ProjectBatchMutationResult['successes'] = []
    const failures: ProjectBatchMutationResult['failures'] = []
    const unknown: NonNullable<ProjectBatchMutationResult['unknown']> = []
    for (const entry of entries) {
      try {
        successes.push({
          project: entry.project,
          result: await management.restore(entry.project, entry.expectedUpdatedAt),
        })
      } catch (error) {
        const outcome = { projectId: entry.project.id, message: errorMessage(error, 'The restore request failed.') }
        if (error instanceof ProjectManagementRuntimeError && error.certainty === 'uncertain') unknown.push(outcome)
        else failures.push(outcome)
      }
    }
    return { successes, failures, unknown }
  }

  const restoreArchivedSelection = async (archived: ProjectBatchMutationResult['successes']) => {
    if (bulkPendingRef.current) return
    bulkPendingRef.current = true
    setBulkPending(true)
    try {
      const result = await runRestoreBatch(archived)
      setToast({ message: bulkOutcomeMessage(result.successes.length, result.failures.length, 'restored', result.unknown?.length) })
    } catch (error) {
      setToast({ message: errorMessage(error, 'Could not restore the selected projects.') })
    } finally {
      bulkPendingRef.current = false
      setBulkPending(false)
    }
  }

  const archiveSelection = async () => {
    if (!management || bulkPendingRef.current || selectedProjects.some((project) => statusPendingIds.current.has(project.id))) return
    // Every member may archive; the server judges each project (principle 13).
    bulkPendingRef.current = true
    setBulkPending(true)
    try {
      // An importing project cannot be archived (contract §6): it is skipped
      // and counted, never sent.
      const importingCount = selectedProjects.filter((project) => project.status === 'creating').length
      const result = await runArchiveBatch(selectedProjects.filter((project) => project.status !== 'creating'))
      const successfulIds = new Set(result.successes.map((success) => success.project.id))
      setSelectedIds((current) => new Set([...current].filter((id) => !successfulIds.has(id))))
      setToast({
        message: `${bulkOutcomeMessage(result.successes.length, result.failures.length, 'archived', result.unknown?.length)}${
          importingCount ? ` · ${importingCount} still importing` : ''}`,
        undo: result.successes.length ? () => restoreArchivedSelection(result.successes) : undefined,
      })
    } catch (error) {
      setToast({ message: errorMessage(error, 'Could not archive the selected projects.') })
    } finally {
      bulkPendingRef.current = false
      setBulkPending(false)
    }
  }

  const moveSelectionToGroup = async (group: ProjectViewGroup) => {
    if (!groupOperations || bulkPending) return
    if (!group.canManage) {
      setToast({ message: `${projectCountLabel(selectedProjects.length)} could not be added · ${selectedProjects.length} failed` })
      return
    }
    const desiredProjectIds = [...new Set([...group.projectIds, ...selectedProjects.map((project) => project.id)])]
    setBulkPending(true)
    try {
      const result = await groupOperations.setGroupMemberships(group, desiredProjectIds)
      const confirmedMemberships = new Set([...group.projectIds, ...result.addedProjectIds])
      const successCount = selectedProjects.filter((project) => confirmedMemberships.has(project.id)).length
      const message = `${projectCountLabel(successCount)} added to ${group.name}${result.failures.length ? ` · ${result.failures.length} failed` : ''}`
      setToast({ message })
    } catch (error) {
      setToast({ message: errorMessage(error, `Could not add the selected projects to ${group.name}.`) })
    } finally {
      setBulkPending(false)
    }
  }

  const deleteSelection = () => {
    if (!management) return
    if (selectedProjects.length) management.deleteSelected(selectedProjects)
  }

  return (
    <section className="k-catalog" data-testid="project-catalog" ref={catalogRef}>
      <ProjectViewTopBar
        activeTab={tool.tab}
        canCreate={projectMode && !firstRun && canCreateProject}
        displayOptionsOpen={catalogLayer?.kind === 'adjust'}
        filterCount={tool.filterCount}
        filterOpen={catalogLayer?.kind === 'filter'}
        onChangeTab={(tab) => {
          setCatalogLayer(null)
          setGroupLayer(null)
          tool.setTab(tab)
        }}
        onCloseSearch={() => {
          setSearchOpen(false)
          setSearchEdit(null)
          tool.submitSearch('')
        }}
        onCreateProject={onCreateProject}
        onOpenDisplayOptions={() => {
          onOpenDisplayOptions?.()
          setGroupLayer(null)
          setCatalogLayer((current) => current?.kind === 'adjust' ? null : { kind: 'adjust', sortOpen: false })
        }}
        onOpenFilter={() => {
          onOpenFilter?.()
          setGroupLayer(null)
          setCatalogLayer((current) => current?.kind === 'filter' ? null : { kind: 'filter' })
        }}
        onOpenScope={groupOperations
          ? () => {
              setCatalogLayer(null)
              setGroupLayer((current) => current?.kind === 'scope' ? null : { kind: 'scope' })
            }
          : onOpenScope}
        onOpenSearch={() => {
          setCatalogLayer(null)
          setGroupLayer(null)
          setSearchOpen(true)
        }}
        onSearchChange={(value) => {
          setSearchEdit({ source: tool.q, value })
          tool.submitSearch(value)
        }}
        onSearchEscape={() => {
          if (rename) {
            cancelRename()
            return true
          }
          if (groupLayer) {
            setGroupLayer(null)
            return true
          }
          if (catalogLayer) {
            setCatalogLayer(null)
            return true
          }
          if (document.querySelector('[role="menu"], [role="dialog"]')) return false
          setSearchOpen(false)
          setSearchEdit(null)
          tool.submitSearch('')
          return true
        }}
        resultCount={tool.searchResults.totalCount}
        scopeLabel={tool.scopeLabel}
        searchOpen={searchOpen}
        searchValue={search}
      />

      {searchOpen && tool.q ? <ProjectViewSearchPanel onOpenPart={onOpenPart} onOpenProject={onOpenProject} tool={tool} /> : null}
      {catalogLayer?.kind === 'filter' ? <ProjectViewFilterMenu tool={tool} /> : null}
      {catalogLayer?.kind === 'adjust' ? (
        <ProjectViewAdjustMenu
          onClose={() => setCatalogLayer(null)}
          sortOpen={catalogLayer.sortOpen}
          toggleSort={() => setCatalogLayer((current) => current?.kind === 'adjust'
            ? { ...current, sortOpen: !current.sortOpen }
            : current)}
          tool={tool}
        />
      ) : null}

      {firstRun ? (
        <div className="k-project-view-first-run" ref={contentRef}>
          <KyumiEmptyState
            action={canCreateProject ? (
              <button className="k-button k-button--primary" onClick={onCreateProject} type="button">
                <KyumiIcon name="plus" />
                New project
              </button>
            ) : undefined}
            description="A project is a master assembly. Create one and add its model, or add the model later."
            icon={<ProjectViewProjectGlyph />}
            title="No projects yet"
          />
        </div>
      ) : <div className="k-catalog-content" ref={contentRef}>
        <div className="k-project-view-table-scroll">
        <div aria-label={projectMode ? 'Projects catalog' : 'Parts catalog'} className="k-project-view-table" role="table">
          <ProjectTableHead
            allSelected={allPageSelected || allScopedSelected}
            onToggleAll={() => setSelectedIds((current) => toggleProjectViewPageSelection(current, pageProjectIds))}
            selectionEnabled={pageProjectIds.length > 0}
            someSelected={selectedIds.size > 0}
            tool={tool}
          />
          <div className="k-project-view-table-body" role="rowgroup">
            {tool.isLoading ? (
              <ProjectTableSkeleton />
            ) : null}
            {tool.error ? (
              <div className="k-project-view-message-row" role="row">
                <KyumiEmptyState
                  action={(
                    <button aria-busy={tool.isFetching} className="k-button k-button--secondary" disabled={tool.isFetching} onClick={tool.reload} type="button">
                      Retry
                    </button>
                  )}
                  className="k-project-view-empty-error"
                  description="The list didn’t come back. Check your connection and try again."
                  title="Projects couldn’t load"
                />
              </div>
            ) : null}
            {!tool.error && detailFailures.length > 0 ? (
              <div className="k-project-view-partial-error" data-testid="project-view-partial-error" role="alert">
                <span>{partialDetailsMessage}</span>
                <button className="k-button k-button--secondary" disabled={tool.isFetching} onClick={tool.reload} type="button">
                  {tool.isFetching ? 'Retrying…' : 'Retry'}
                </button>
              </div>
            ) : null}
            {!tool.isLoading && !tool.error && detailFailures.length === 0 && tool.items.length === 0 ? (
              <div className="k-project-view-message-row" role="row">
                <KyumiEmptyState
                  action={tool.q ? (
                    <button className="k-button k-button--secondary" onClick={() => tool.submitSearch('')} type="button">Clear</button>
                  ) : hasCatalogFilters ? (
                    <button className="k-button k-button--secondary" onClick={tool.clearFilters} type="button">Clear filters</button>
                  ) : projectMode && allGroupProjectsArchived ? (
                    <button className="k-button k-button--secondary" onClick={tool.showArchivedProjects} type="button">Show archived</button>
                  ) : emptySelectedGroup && selectedGroup?.canManage && groupOperations ? (
                    <button className="k-button k-button--secondary" onClick={() => setGroupLayer({ kind: 'members', group: selectedGroup })} type="button">Add projects to this group</button>
                  ) : projectMode && tool.status === 'archived' ? (
                    <button className="k-button k-button--secondary" onClick={tool.showAllProjects} type="button">All Projects</button>
                  ) : projectMode && canCreateProject ? (
                    <button className="k-button k-button--secondary" onClick={onCreateProject} type="button">New project</button>
                  ) : undefined}
                  description={emptyDescription}
                  className={tool.q || hasCatalogFilters ? 'k-project-view-empty-filter' : emptySelectedGroup ? 'k-project-view-empty-group' : 'k-project-view-empty-contextual'}
                  title={emptyTitle}
                />
              </div>
            ) : null}
            {!tool.error && projectMode ? projectRows.map((row) => {
              if (row.kind === 'band') {
                return (
                  <div className="k-project-view-band" key={row.key} role="row">
                    <span>{row.label}</span><span className="k-project-view-band-count">{row.count}</span>
                  </div>
                )
              }
              const rowRename = rename?.projectId === row.project.id ? rename : null
              return (
                <ProjectViewProjectRow
                  columns={tool.projectColumns}
                  density={tool.density}
                  focused={tool.restoredSelection === row.project.id}
                  key={row.key}
                  management={management ? {
                    archive: () => { void archiveProject(row.project) },
                    restore: () => { void restoreProject(row.project) },
                    cancelImport: () => {
                      void management.cancelImport(row.project.source).catch((error) => {
                        setToast({ message: errorMessage(error, 'Could not cancel the import.') })
                      })
                    },
                    properties: () => management.properties(row.project.source),
                    moveToGroup: management.moveToGroup
                      ? () => management.moveToGroup?.(row.project.source)
                      : undefined,
                    groupOptions: groupOperations && (tool.groups.length > 0 || tool.canCreateGroups)
                      ? tool.groups.map((group) => ({
                          id: group.id,
                          name: projectViewGroupLabel(group, tool.groups),
                          count: group.projectIds.length,
                          checked: group.projectIds.includes(row.project.id),
                          canManage: group.canManage,
                        }))
                      : undefined,
                    addToGroup: groupOperations ? (groupId) => {
                      const group = tool.groups.find((candidate) => candidate.id === groupId)
                      if (!group || group.projectIds.includes(row.project.id)) return
                      void groupOperations.addProjectToGroup(group, row.project.id).then(() => {
                        setToast({ message: `1 project added to ${group.name}` })
                      }).catch((error) => {
                        setToast({ message: errorMessage(error, `Could not add ${row.project.name} to ${group.name}.`) })
                      })
                    } : undefined,
                    createGroup: groupOperations && tool.canCreateGroups
                      ? () => setGroupLayer({ kind: 'create' })
                      : undefined,
                    showParts: () => management.showParts(row.project.id),
                    deleteProject: () => onDeleteProject(row.project),
                    rename: () => setRename({
                      projectId: row.project.id,
                      value: row.project.name,
                      pending: false,
                      error: null,
                    }),
                  } : undefined}
                  onOpen={() => {
                    tool.rememberSelection(row.project.id, contentRef.current?.scrollTop)
                    onOpenProject(row.project)
                  }}
                  onToggleSelected={() => setSelectedIds((current) => {
                    const next = new Set(current)
                    if (next.has(row.project.id)) next.delete(row.project.id)
                    else next.add(row.project.id)
                    return next
                  })}
                  project={row.project}
                  renaming={rowRename ? {
                    collision: tool.projectNameTaken(row.project.id, rowRename.value),
                    error: rowRename.error,
                    pending: rowRename.pending,
                    value: rowRename.value,
                    onCancel: cancelRename,
                    onChange: (value) => setRename((current) => current ? { ...current, value, error: null } : current),
                    onCommit: () => { void commitRename(row.project) },
                  } : undefined}
                  selected={selectedIds.has(row.project.id)}
                />
              )
            }) : null}
            {!tool.error && !projectMode ? (tool.items as ProjectViewPart[]).map((part) => (
              <ProjectViewPartRow
                columns={tool.partColumns}
                density={tool.density}
                focused={tool.restoredSelection === (part.occurrenceKey ?? part.id)}
                key={`${part.projectId}:${part.occurrenceKey ?? part.id}`}
                nested={tool.partsNested}
                onCopyPartNumber={() => {
                  if (!part.number) return
                  void navigator.clipboard.writeText(part.number).then(() => {
                    setToast({ message: `${part.number} copied` })
                  }).catch(() => {
                    setToast({ message: 'Could not copy the part number.' })
                  })
                }}
                onOpen={() => {
                  tool.rememberSelection(part.occurrenceKey ?? part.id, contentRef.current?.scrollTop)
                  onOpenPart(part)
                }}
                onOpenProject={() => {
                  tool.rememberSelection(part.occurrenceKey ?? part.id, contentRef.current?.scrollTop)
                  if (onOpenProjectAtPart) onOpenProjectAtPart(part)
                  else {
                    const project = tool.allProjects.find((candidate) => candidate.id === part.projectId)
                    if (project) onOpenProject(project)
                    else void tool.resolveProjectsByIds([part.projectId]).then((projects) => {
                      if (projects[0]) onOpenProject(projects[0])
                    }).catch(() => setToast({ message: 'This project could not be opened.' }))
                  }
                }}
                onToggleCollapsed={() => {
                  if (part.occurrenceKey) tool.togglePartCollapse?.(part.occurrenceKey)
                }}
                part={part}
              />
            )) : null}
          </div>
        </div>
        </div>
        {tool.totalCount > PROJECT_VIEW_PAGE_SIZE ? (
          <ProjectViewPagination
            currentPage={page}
            onChange={(nextPage) => {
              setCatalogLayer(null)
              tool.setPage(nextPage)
            }}
            totalItems={tool.totalCount}
          />
        ) : null}
      </div>}
      {projectMode && actionBarVisible ? (
        <ProjectViewSelectionBar
          allScopedSelected={allScopedSelected}
          busy={bulkPending}
          canCreateGroup={Boolean(groupOperations && tool.canCreateGroups)}
          canSelectAll={paged && allPageSelected && !allScopedSelected}
          groups={tool.groups}
          // A selection of Importing rows alone has nothing to archive.
          onArchive={selectedProjects.some((project) => project.status !== 'creating')
            ? () => { void archiveSelection() }
            : undefined}
          onClear={() => setSelectedIds(() => new Set())}
          onDelete={deleteSelection}
          onMoveToGroup={(group) => { void moveSelectionToGroup(group) }}
          onNewGroup={() => setGroupLayer({ kind: 'create' })}
          onSelectAll={() => {
            if (bulkPending) return
            setBulkPending(true)
            void tool.selectMatchingProjects().then((captured) => {
              const ids = new Set(captured.map((project) => project.id))
              setSelectionState((current) => current.scopeKey === selectionScopeKey
                ? {
                    ...current,
                    ids,
                    projects: new Map(captured.map((project) => [project.id, project])),
                    allMatchIds: ids,
                    allMatchAt: tool.pageSnapshotAt,
                    allMatchQuery: currentQuerySignature,
                  }
                : current)
            }).catch((error) => {
              setToast({ message: errorMessage(error, 'Could not select all matching projects.') })
            }).finally(() => setBulkPending(false))
          }}
          paged={paged}
          scopedCount={tool.totalCount}
          selectedCount={selectedIds.size}
          selectedIds={selectedIds}
          toastVisible={Boolean(toast)}
        />
      ) : null}
      {toast ? (
        <div className="k-project-view-toast-scope" data-testid="project-view-toast" role="status" style={{ bottom: toastBottom }}>
          <div className="k-project-view-toast">
            <span>{toast.message}</span>
            {toast.undo ? (
              <button
                className="k-button k-button--ghost"
                onClick={() => {
                  const undo = toast.undo
                  setToast(null)
                  if (undo) void undo()
                }}
                type="button"
              >
                Undo
              </button>
            ) : null}
            {toast.retry ? (
              <button
                className="k-button k-button--ghost"
                onClick={() => {
                  const retry = toast.retry
                  setToast(null)
                  if (retry) void retry()
                }}
                type="button"
              >
                Retry
              </button>
            ) : null}
            <button
              aria-label="Dismiss notification"
              className="k-project-view-toast-dismiss"
              onClick={() => setToast(null)}
              type="button"
            >
              <KyumiIcon name="close" />
            </button>
          </div>
        </div>
      ) : null}
      {groupOperations ? (
        <ProjectGroups
          activeProjects={tool.facets.projects.length
            ? tool.facets.projects.map((project) => ({ id: project.id, name: project.name, number: null }))
            : tool.allProjects.filter((project) => project.status === 'active')}
          activeProjectCount={tool.activeCount}
          archivedCount={tool.archivedCount ?? tool.allProjects.filter((project) => project.status === 'archived').length}
          authorNames={groupAuthorNames}
          canCreate={Boolean(tool.canCreateGroups)}
          archivedSelected={tool.status === 'archived'}
          currentGroupId={tool.groupId}
          currentProjectId={tool.projectLens}
          currentUserId={currentUserId}
          groups={tool.groups}
          layer={groupLayer}
          loadCandidates={tool.loadProjectCandidates}
          mode={tool.tab}
          onLayerChange={setGroupLayer}
          onProjectScope={tool.showProjectParts}
          onScopeChange={tool.setGroup}
          onShowAll={tool.showAllProjects}
          onShowArchived={tool.showArchivedProjects}
          onToast={(next: ProjectGroupSurfaceToast) => setToast(next)}
          operations={groupOperations}
        />
      ) : null}
    </section>
  )
}
