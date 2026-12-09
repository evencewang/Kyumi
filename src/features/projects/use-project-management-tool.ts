import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import type { ProjectCatalogIdentity, ProjectCatalogItemWire } from './project-catalog-runtime-client'
import {
  projectManagementRuntime,
  ProjectManagementRuntimeError,
  type ProjectGroup,
  type ProjectGroupInput,
  type ProjectGroupPatch,
  type ProjectGroupMembershipResult,
  type ProjectMutationWire,
} from './project-management-runtime-client'
import { fetchProjectViewCatalogRuntime, projectViewCatalogQueryKey } from './project-view-data'
import { projectViewGroupLabel, type ProjectViewCatalogData, type ProjectViewGroup, type ProjectViewProject } from './project-view-model'
import { evictProjectPersonalRecents, renameProjectPersonalRecent } from './project-personal-state-store'

function patchCatalogProject(
  catalog: ProjectViewCatalogData | undefined,
  projectId: string,
  patch: { name?: string; status?: 'active' | 'archived'; updatedAt: string },
): ProjectViewCatalogData | undefined {
  if (!catalog) return catalog
  let changedProject: ProjectViewProject | undefined
  const projects = catalog.projects.map((project) => {
    if (project.id !== projectId) return project
    changedProject = {
      ...project,
      name: patch.name ?? project.name,
      status: patch.status ?? project.status,
      updatedAt: patch.updatedAt,
      source: {
        ...project.source,
        name: patch.name ?? project.source.name,
        status: patch.status ?? project.source.status,
        updated_at: patch.updatedAt,
      },
    }
    return changedProject
  })
  if (!changedProject) return catalog
  return {
    ...catalog,
    projects,
    activeProjects: projects.filter((project) => project.status === 'active'),
    archivedProjects: projects.filter((project) => project.status === 'archived'),
  }
}

/** A project still importing refuses Archive and Restore with one line and
 * no retry (contract §6, PROJECT_IMPORTING). */
function archiveRefusal(error: unknown) {
  return error instanceof ProjectManagementRuntimeError && error.code === 'PROJECT_IMPORTING'
    ? new ProjectManagementRuntimeError('Still importing.', error.code, 'definite')
    : error
}

function normalizeGroup(group: ProjectGroup): ProjectViewGroup {
  if (!Number.isInteger(group.version) || !Array.isArray(group.project_ids)) {
    throw new ProjectManagementRuntimeError('Update the app to manage project groups.', 'GROUP_CONTRACT_OUTDATED', 'definite')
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

function replaceCatalogGroups(
  catalog: ProjectViewCatalogData | undefined,
  groups: ProjectViewGroup[],
): ProjectViewCatalogData | undefined {
  if (!catalog) return catalog
  const projects = catalog.projects.map((project) => {
    const memberships = groups.filter((group) => group.projectIds.includes(project.id))
    return {
      ...project,
      groupIds: memberships.map((group) => group.id),
      groupNames: memberships.map((group) => projectViewGroupLabel(group, groups)),
    }
  })
  return {
    ...catalog,
    groups,
    projects,
    activeProjects: projects.filter((project) => project.status === 'active'),
    archivedProjects: projects.filter((project) => project.status === 'archived'),
  }
}

function removeCatalogProjects(
  catalog: ProjectViewCatalogData | undefined,
  projectIds: ReadonlySet<string>,
): ProjectViewCatalogData | undefined {
  if (!catalog) return catalog
  const projects = catalog.projects.filter((project) => !projectIds.has(project.id))
  const groups = catalog.groups.map((group) => {
    const ids = group.projectIds.filter((projectId) => !projectIds.has(projectId))
    return { ...group, projectIds: ids, projectCount: ids.length }
  })
  return {
    ...catalog,
    projects,
    groups,
    activeProjects: projects.filter((project) => project.status === 'active'),
    archivedProjects: projects.filter((project) => project.status === 'archived'),
  }
}

export interface ProjectViewGroupCreateResult extends ProjectGroupMembershipResult {
  group: ProjectViewGroup
}

export interface ProjectViewGroupRestoreResult {
  group: ProjectViewGroup
  omittedMembershipCount: number
}

export interface ProjectBatchMutationFailure {
  projectId: string
  message: string
}

export interface ProjectBatchMutationSuccess {
  project: ProjectCatalogItemWire
  result: ProjectMutationWire
}

export interface ProjectBatchMutationResult {
  successes: ProjectBatchMutationSuccess[]
  failures: ProjectBatchMutationFailure[]
  unknown?: ProjectBatchMutationFailure[]
}

interface DirectCreateAttempt {
  beforeIds: Set<string>
  unresolved: boolean
}

// Keep unresolved creation identities alive while the Projects route swaps
// between /projects/new and /projects. This is intentionally scoped to the
// signed-in user and organisation, and disappears with the browser runtime.
const directCreateAttemptsByScope = new Map<string, Map<string, DirectCreateAttempt>>()

function directCreateAttemptStore(identity: ProjectCatalogIdentity) {
  const scope = JSON.stringify([
    identity.userId ?? null,
    identity.organizationId ?? null,
    identity.accessContext,
  ])
  let attempts = directCreateAttemptsByScope.get(scope)
  if (!attempts) {
    attempts = new Map()
    directCreateAttemptsByScope.set(scope, attempts)
  }
  return attempts
}

export function useProjectManagementTool(identity: ProjectCatalogIdentity) {
  const [properties, setProperties] = useState<ProjectCatalogItemWire | null>(null)
  const [membershipProject, setMembershipProject] = useState<ProjectCatalogItemWire | null>(null)
  const queryClient = useQueryClient()
  const runtime = projectManagementRuntime(identity)
  const directCreateAttempts = directCreateAttemptStore(identity)
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: projectViewCatalogQueryKey(identity) })
    void queryClient.invalidateQueries({
      queryKey: [
        'project-view-details',
        identity.organizationId ?? null,
        identity.userId ?? null,
        identity.accessContext,
      ],
    })
    for (const key of [
      'project-catalog',
      'part-catalog',
      'projects',
      'project',
      'project-permissions',
      'project-groups',
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] })
    }
  }

  const updateCachedGroups = (
    update: (groups: ProjectViewGroup[]) => ProjectViewGroup[],
  ) => {
    queryClient.setQueryData<ProjectViewCatalogData>(
      projectViewCatalogQueryKey(identity),
      (catalog) => replaceCatalogGroups(catalog, update(catalog?.groups ?? [])),
    )
  }

  const storeGroup = (group: ProjectGroup) => {
    const normalized = normalizeGroup(group)
    updateCachedGroups((groups) => {
      const index = groups.findIndex((candidate) => candidate.id === normalized.id)
      if (index < 0) return [...groups, normalized]
      const next = groups.slice()
      next[index] = normalized
      return next
    })
    return normalized
  }

  const applyMembershipResult = (
    groupId: string,
    result: ProjectGroupMembershipResult,
  ) => {
    updateCachedGroups((groups) => groups.map((group) => {
      if (group.id !== groupId) return group
      const projectIds = new Set(group.projectIds)
      for (const projectId of result.addedProjectIds) projectIds.add(projectId)
      for (const projectId of result.removedProjectIds) projectIds.delete(projectId)
      return { ...group, projectIds: [...projectIds], projectCount: projectIds.size }
    }))
  }

  const updateCachedProject = (
    projectId: string,
    patch: { name?: string; status?: 'active' | 'archived'; updatedAt: string },
  ) => {
    queryClient.setQueryData<ProjectViewCatalogData>(
      projectViewCatalogQueryKey(identity),
      (catalog) => patchCatalogProject(catalog, projectId, patch),
    )
  }

  const rename = async (project: ProjectCatalogItemWire, name: string): Promise<ProjectMutationWire> => {
    try {
      const result = await runtime.renameProject(project.id, name, project.updated_at)
      updateCachedProject(project.id, { name, updatedAt: result.updated_at })
      renameProjectPersonalRecent(identity, project.id, name)
      refresh()
      return result
    } catch (error) {
      refresh()
      throw error
    }
  }

  const applyPropertiesSaved = (
    project: ProjectCatalogItemWire,
    result: { name: string; updatedAt: string },
  ) => {
    updateCachedProject(project.id, { name: result.name, updatedAt: result.updatedAt })
    if (result.name !== project.name) renameProjectPersonalRecent(identity, project.id, result.name)
    refresh()
  }

  const createProject = async (input: { name: string; projectNumber: string | null }) => {
    const intentKey = JSON.stringify([
      input.name.trim().toLocaleLowerCase(),
      input.projectNumber,
    ])
    let attempt = directCreateAttempts.get(intentKey)
    if (!attempt) {
      const before = await fetchProjectViewCatalogRuntime(identity)
      attempt = { beforeIds: new Set(before.projects.map((project) => project.id)), unresolved: false }
      directCreateAttempts.set(intentKey, attempt)
    }

    const reconcile = async () => {
      const catalog = await fetchProjectViewCatalogRuntime(identity)
      const normalizedName = input.name.trim().toLocaleLowerCase()
      const matches = catalog.projects.filter((project) => (
        !attempt!.beforeIds.has(project.id)
        && project.name.trim().toLocaleLowerCase() === normalizedName
        && (project.number ?? null) === input.projectNumber
      ))
      if (matches.length !== 1) return null
      return runtime.project(matches[0]!.id)
    }

    if (attempt.unresolved) {
      const reconciled = await reconcile()
      if (reconciled) {
        directCreateAttempts.delete(intentKey)
        refresh()
        return reconciled
      }
      throw new ProjectManagementRuntimeError(
        'The project creation result is still unknown. Refresh the catalog before trying a different identity.',
        'project_create_uncertain',
        'uncertain',
      )
    }

    try {
      const result = await runtime.createProject(input)
      if ((result.name ?? '').trim().toLocaleLowerCase() !== input.name.trim().toLocaleLowerCase()
        || (result.project_number?.trim() || null) !== input.projectNumber) {
        attempt.unresolved = true
        throw new ProjectManagementRuntimeError(
          'The project service returned a different project identity. Refresh Projects before continuing.',
          'project_create_identity_mismatch',
          'uncertain',
        )
      }
      directCreateAttempts.delete(intentKey)
      refresh()
      return result
    } catch (error) {
      if (!(error instanceof ProjectManagementRuntimeError) || error.certainty !== 'uncertain') {
        directCreateAttempts.delete(intentKey)
        refresh()
        throw error
      }
      // [17 stand-in] reconcile an uncertain direct project create by its unique newly observed casefolded name and number without repeating the POST · replace with an idempotent project-create operation identity and lookup endpoint
      attempt.unresolved = true
      const reconciled = await reconcile()
      if (!reconciled) throw error
      directCreateAttempts.delete(intentKey)
      refresh()
      return reconciled
    }
  }

  const applyDeletedProjects = (projectIds: readonly string[]) => {
    const ids = new Set(projectIds)
    queryClient.setQueryData<ProjectViewCatalogData>(
      projectViewCatalogQueryKey(identity),
      (catalog) => removeCatalogProjects(catalog, ids),
    )
    evictProjectPersonalRecents(identity, ids)
    refresh()
  }

  const setArchived = async (
    project: ProjectCatalogItemWire,
    archived: boolean,
    expectedUpdatedAt = project.updated_at,
  ): Promise<ProjectMutationWire> => {
    try {
      const result = await runtime.setArchived(project.id, archived, expectedUpdatedAt)
      updateCachedProject(project.id, {
        status: archived ? 'archived' : 'active',
        updatedAt: result.updated_at,
      })
      if (archived) evictProjectPersonalRecents(identity, new Set([project.id]))
      refresh()
      return result
    } catch (error) {
      refresh()
      throw archiveRefusal(error)
    }
  }

  // Keep each selected project's captured version and report only confirmed outcomes.
  const setProjectsArchived = async (
    projects: ReadonlyArray<{ project: ProjectCatalogItemWire; expectedUpdatedAt?: string }>,
    archived: boolean,
  ): Promise<ProjectBatchMutationResult> => {
    const successes: ProjectBatchMutationSuccess[] = []
    const failures: ProjectBatchMutationFailure[] = []
    const unknown: ProjectBatchMutationFailure[] = []
    for (const entry of projects) {
      try {
        const result = await runtime.setArchived(
          entry.project.id,
          archived,
          entry.expectedUpdatedAt ?? entry.project.updated_at,
        )
        updateCachedProject(entry.project.id, {
          status: archived ? 'archived' : 'active',
          updatedAt: result.updated_at,
        })
        if (archived) evictProjectPersonalRecents(identity, new Set([entry.project.id]))
        successes.push({ project: entry.project, result })
      } catch (caught) {
        const error = archiveRefusal(caught)
        const outcome = {
          projectId: entry.project.id,
          message: error instanceof Error && error.message ? error.message : 'The project request failed.',
        }
        if (error instanceof ProjectManagementRuntimeError && error.certainty === 'uncertain') unknown.push(outcome)
        else failures.push(outcome)
      }
    }
    refresh()
    return { successes, failures, unknown }
  }

  const createGroup = async (
    input: ProjectGroupInput,
    projectIds: readonly string[],
    operationId: string,
  ): Promise<ProjectViewGroupCreateResult> => {
    try {
      const result = await runtime.createGroupWithProjects(input, projectIds, operationId)
      const group = storeGroup(result.group)
      refresh()
      return { ...result, group }
    } catch (error) {
      refresh()
      throw error
    }
  }

  const updateGroup = async (
    group: ProjectViewGroup,
    patch: ProjectGroupPatch,
  ): Promise<ProjectViewGroup> => {
    try {
      if (!Number.isInteger(group.version)) {
        throw new ProjectManagementRuntimeError('Update the app before changing this group.', 'GROUP_VERSION_REQUIRED', 'definite')
      }
      const result = await runtime.patchGroup(group.id, group.version, patch)
      const normalized = storeGroup(result)
      refresh()
      return normalized
    } catch (error) {
      refresh()
      throw error
    }
  }

  const setGroupMemberships = async (
    group: ProjectViewGroup,
    desiredProjectIds: readonly string[],
  ): Promise<ProjectGroupMembershipResult> => {
    try {
      const result = await runtime.reconcileMemberships(group.id, group.projectIds, desiredProjectIds)
      applyMembershipResult(group.id, result)
      refresh()
      return result
    } catch (error) {
      refresh()
      throw error
    }
  }

  const addProjectToGroup = async (group: ProjectViewGroup, projectId: string) => {
    if (group.projectIds.includes(projectId)) return
    try {
      await runtime.setMembership(group.id, projectId, true)
      applyMembershipResult(group.id, {
        addedProjectIds: [projectId],
        removedProjectIds: [],
        failures: [],
      })
      refresh()
    } catch (error) {
      refresh()
      throw error
    }
  }

  const deleteGroup = async (group: ProjectViewGroup) => {
    try {
      if (!Number.isInteger(group.version)) {
        throw new ProjectManagementRuntimeError('Update the app before deleting this group.', 'GROUP_VERSION_REQUIRED', 'definite')
      }
      await runtime.deleteGroup(group.id, group.version)
      updateCachedGroups((groups) => groups.filter((candidate) => candidate.id !== group.id))
      refresh()
    } catch (error) {
      refresh()
      throw error
    }
  }

  const restoreGroup = async (
    group: ProjectViewGroup,
    name?: string,
  ): Promise<ProjectViewGroupRestoreResult> => {
    try {
      if (!Number.isInteger(group.version)) {
        throw new ProjectManagementRuntimeError('This group cannot be restored by this app version.', 'GROUP_VERSION_REQUIRED', 'definite')
      }
      const result = await runtime.restoreGroup(group.id, group.version + 1, name)
      if (result.group.id !== group.id) {
        throw new ProjectManagementRuntimeError('The restore service returned another group.', 'GROUP_RESTORE_ID_MISMATCH', 'definite')
      }
      const restored = storeGroup(result.group)
      refresh()
      return { group: restored, omittedMembershipCount: result.omitted_membership_count }
    } catch (error) {
      refresh()
      throw error
    }
  }

  return {
    properties,
    setProperties,
    membershipProject,
    setMembershipProject,
    archive: (project: ProjectCatalogItemWire) => setArchived(project, true),
    restore: (project: ProjectCatalogItemWire, expectedUpdatedAt?: string) => setArchived(project, false, expectedUpdatedAt),
    archiveProjects: (projects: readonly ProjectCatalogItemWire[]) => setProjectsArchived(
      projects.map((project) => ({ project })),
      true,
    ),
    restoreProjects: (projects: ReadonlyArray<{ project: ProjectCatalogItemWire; expectedUpdatedAt: string }>) => setProjectsArchived(projects, false),
    rename,
    createProject,
    readProject: runtime.project,
    applyPropertiesSaved,
    applyDeletedProjects,
    refresh,
    createGroup,
    updateGroup,
    setGroupMemberships,
    addProjectToGroup,
    deleteGroup,
    restoreGroup,
  }
}
