import { useEffect, useState } from 'react'

import { ENTER_KEYCAP, FieldAlertGlyph, pressPrimaryOnEnter } from '@/components/ui/kyumi-forms'
import { KyumiIcon } from '@/design-system'
import { useOptionalOrganization } from '@/features/org-context'

import { ProjectManagementRuntimeError, type ProjectGroupInput, type ProjectGroupMembershipResult, type ProjectGroupPatch } from './project-management-runtime-client'
import { projectViewGroupLabel, type ProjectViewGroup, type ProjectViewProject } from './project-view-model'
import { ProjectViewProjectGlyph } from './project-view-row'
import type { ProjectViewGroupCreateResult } from './use-project-management-tool'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

export type ProjectGroupLayer =
  | { kind: 'scope' }
  | { kind: 'create' }
  | { kind: 'members'; group: ProjectViewGroup; intendedProjectIds?: string[]; error?: string }
  | { kind: 'manage' }
  | { kind: 'restore'; group: ProjectViewGroup }
  | null

export interface ProjectGroupSurfaceToast {
  message: string
  undo?: () => void | Promise<void>
}

export interface ProjectGroupOperations {
  createGroup: (input: ProjectGroupInput, projectIds: readonly string[], operationId: string) => Promise<ProjectViewGroupCreateResult>
  updateGroup: (group: ProjectViewGroup, patch: ProjectGroupPatch) => Promise<ProjectViewGroup>
  setGroupMemberships: (group: ProjectViewGroup, desiredProjectIds: readonly string[]) => Promise<ProjectGroupMembershipResult>
  addProjectToGroup: (group: ProjectViewGroup, projectId: string) => Promise<void>
  deleteGroup: (group: ProjectViewGroup) => Promise<void>
  restoreGroup: (group: ProjectViewGroup, name?: string) => Promise<{ group: ProjectViewGroup; omittedMembershipCount: number }>
}

function groupAuthorLabel(
  group: ProjectViewGroup,
  currentUserId: string | null | undefined,
) {
  if (!group.creatorDisplayName) return 'unavailable'
  return group.creatorUserId === currentUserId ? 'you' : group.creatorDisplayName
}

export interface ProjectGroupsProps {
  activeProjects: Array<Pick<ProjectViewProject, 'id' | 'name' | 'number'>>
  activeProjectCount?: number
  archivedCount: number
  loadCandidates?: () => Promise<ProjectViewProject[]>
  authorNames?: Record<string, string>
  canCreate: boolean
  currentProjectId: string
  currentGroupId: string
  archivedSelected: boolean
  currentUserId?: string | null
  groups: ProjectViewGroup[]
  layer: ProjectGroupLayer
  mode: 'projects' | 'parts'
  onLayerChange: (layer: ProjectGroupLayer) => void
  onProjectScope: (projectId: string) => void
  onScopeChange: (groupId: string) => void
  onShowAll: () => void
  onShowArchived: () => void
  onToast: (toast: ProjectGroupSurfaceToast) => void
  operations: ProjectGroupOperations
}

/** A dialog's operation line: the field family's error line with its mark. */
function OperationError({ error }: { error: string }) {
  return (
    <p className="k-field__message k-field__message--error k-project-group-operation-error" role="alert">
      <FieldAlertGlyph />
      <span>{error}</span>
    </p>
  )
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function activeCount(group: ProjectViewGroup, projects: Array<Pick<ProjectViewProject, 'id'>>) {
  const activeIds = new Set(projects.map((project) => project.id))
  return group.projectIds.filter((projectId) => activeIds.has(projectId)).length
}

function groupErrorMessage(error: unknown, fallback: string) {
  if (error instanceof ProjectManagementRuntimeError) {
    if (error.code === 'GROUP_VERSION_CONFLICT') return 'This group changed. Review the latest group before saving again.'
    if (error.code === 'GROUP_NAME_CONFLICT') return 'That group name is already in use for this visibility.'
    if (error.code === 'GROUP_VERSION_REQUIRED' || error.code === 'GROUP_CONTRACT_OUTDATED') return 'Update the app before changing this group.'
  }
  return errorMessage(error, fallback)
}

function partialMembershipMessage(result: ProjectGroupMembershipResult) {
  return `${result.failures.length} membership ${result.failures.length === 1 ? 'change' : 'changes'} couldn’t be saved. Save retries the missing changes.`
}

function restoredGroupMessage(result: { group: ProjectViewGroup; omittedMembershipCount: number }) {
  const omitted = result.omittedMembershipCount
  return omitted
    ? `${result.group.name} restored · ${omitted} ${omitted === 1 ? 'membership' : 'memberships'} unavailable`
    : `${result.group.name} restored`
}

function restoreErrorMessage(error: unknown) {
  if (error instanceof ProjectManagementRuntimeError && (error.code === 'RESOURCE_NOT_FOUND' || error.code === 'GROUP_NOT_FOUND' || error.code === 'NOT_FOUND' || error.code === '404')) {
    return 'This group can no longer be restored.'
  }
  if (error instanceof ProjectManagementRuntimeError && error.code === 'GROUP_VERSION_CONFLICT') {
    return 'This group changed. Review its latest state before trying to restore it again.'
  }
  return groupErrorMessage(error, 'Could not restore the group.')
}

function GroupDialog({
  activeProjects,
  candidateError,
  candidateLoading,
  initial,
  onClose,
  onScopeChange,
  onRetryCandidates,
  operations,
}: {
  activeProjects: Array<Pick<ProjectViewProject, 'id' | 'name' | 'number'>>
  candidateError?: string | null
  candidateLoading?: boolean
  initial: Extract<ProjectGroupLayer, { kind: 'create' | 'members' }>
  onClose: () => void
  onScopeChange: (groupId: string) => void
  onRetryCandidates?: () => void
  operations: ProjectGroupOperations
}) {
  const canManageShared = useOptionalOrganization()?.hasPermission('projects.manage') ?? false
  const initialGroup = initial.kind === 'members' ? initial.group : null
  const [savedGroup, setSavedGroup] = useState<ProjectViewGroup | null>(initialGroup)
  const [name, setName] = useState(initialGroup?.name ?? '')
  const [description, setDescription] = useState(initialGroup?.description ?? '')
  const [visibility, setVisibility] = useState<ProjectGroupInput['visibility']>(initialGroup?.visibility ?? 'just_me')
  const [picked, setPicked] = useState<string[]>(
    initial.kind === 'members'
      ? initial.intendedProjectIds ?? initial.group.projectIds
      : [],
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(initial.kind === 'members' ? initial.error ?? null : null)
  const [createAttempt, setCreateAttempt] = useState<{
    operationId: string
    input: ProjectGroupInput
    projectIds: string[]
  } | null>(null)
  const [uncertainCreate, setUncertainCreate] = useState(false)
  const currentGroup = savedGroup
  const title = currentGroup ? 'Add projects to this group' : 'New group'
  const createDisabled = pending || candidateLoading || Boolean(candidateError) || !name.trim()
    || (!currentGroup && visibility === 'everyone' && !canManageShared)
  const input: ProjectGroupInput = {
    name: name.trim(),
    description: description.trim() || null,
    visibility,
  }

  const submit = async () => {
    if (createDisabled) return
    setPending(true)
    setError(null)
    try {
      if (!currentGroup) {
        const attempt = createAttempt ?? {
          operationId: crypto.randomUUID(), input, projectIds: [...picked],
        }
        if (!createAttempt) setCreateAttempt(attempt)
        const result = await operations.createGroup(attempt.input, attempt.projectIds, attempt.operationId)
        onScopeChange(result.group.id)
        onClose()
        return
      }

      const result = await operations.setGroupMemberships(currentGroup, picked)
      if (result.failures.length) {
        const projectIds = new Set(currentGroup.projectIds)
        for (const projectId of result.addedProjectIds) projectIds.add(projectId)
        for (const projectId of result.removedProjectIds) projectIds.delete(projectId)
        setSavedGroup({ ...currentGroup, projectIds: [...projectIds], projectCount: projectIds.size })
        setError(partialMembershipMessage(result))
      } else onClose()
    } catch (cause) {
      if (!currentGroup && cause instanceof ProjectManagementRuntimeError && cause.certainty === 'uncertain') {
        setUncertainCreate(true)
        setError('The create result is unknown. Retry this same group request to confirm it.')
      } else {
        if (!currentGroup) setCreateAttempt(null)
        if (!currentGroup) setUncertainCreate(false)
        setError(groupErrorMessage(cause, `Could not ${currentGroup ? 'save the group' : 'create the group'}.`))
      }
    } finally {
      setPending(false)
    }
  }

  useEffect(() => {
    if (!uncertainCreate) return
    const keepRetryAvailable = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', keepRetryAvailable, true)
    document.addEventListener('keydown', keepRetryAvailable, true)
    return () => {
      window.removeEventListener('keydown', keepRetryAvailable, true)
      document.removeEventListener('keydown', keepRetryAvailable, true)
    }
  }, [uncertainCreate])

  return (
    <div className="k-project-group-layer" role="presentation">
      <button aria-label="Close group dialog" className="k-project-group-soft-backdrop" onClick={pending || uncertainCreate ? undefined : onClose} type="button" />
      <section
        aria-label={title}
        aria-modal="true"
        className="k-project-group-dialog"
        onKeyDown={pressPrimaryOnEnter(() => {
          if (!createDisabled) void submit()
        })}
        role="dialog"
      >
        <header className="k-project-group-dialog-head">
          <KyumiIcon name="folder" />
          <h2>{title}</h2>
          <button aria-label="Close" className="k-project-group-hit" disabled={pending || uncertainCreate} onClick={onClose} type="button"><KyumiIcon name="close" /></button>
        </header>
        <div className="k-field">
          <label className="k-field__label" htmlFor="project-group-name">Name</label>
          <input autoComplete="off" autoFocus={!currentGroup} className="k-input" disabled={Boolean(currentGroup) || uncertainCreate} id="project-group-name" maxLength={200} onChange={(event) => { setName(event.target.value); setError(null) }} placeholder="Group name" value={name} />
        </div>
        <div className="k-field">
          <label className="k-field__label" htmlFor="project-group-description">Description <span className="k-field__optional">(optional)</span></label>
          <textarea className="k-input" disabled={Boolean(currentGroup) || uncertainCreate} id="project-group-description" onChange={(event) => { setDescription(event.target.value); setError(null) }} placeholder="What this group gathers" rows={2} value={description} />
        </div>
        <div className="k-project-group-field">
          <div className="k-project-group-picker-head">
            <span className="k-project-group-label">Projects in this group</span>
            <span>{picked.length ? `${picked.length} selected` : 'None selected'}</span>
          </div>
          <div className="k-project-group-projects">
            {candidateLoading ? <p role="status">Loading projects…</p> : null}
            {candidateError ? <p role="alert">{candidateError} <button onClick={onRetryCandidates} type="button">Retry</button></p> : null}
            {activeProjects.map((project) => {
              const checked = picked.includes(project.id)
              return (
                <label className="k-project-group-project-row" key={project.id}>
                  <span className="k-project-group-checkbox-hit">
                    <input
                      checked={checked}
                      disabled={uncertainCreate}
                      onChange={() => {
                        setPicked((current) => checked
                          ? current.filter((projectId) => projectId !== project.id)
                          : [...current, project.id])
                        setError(null)
                      }}
                      type="checkbox"
                    />
                    <span className="k-project-group-checkbox" aria-hidden="true">{checked ? '✓' : null}</span>
                  </span>
                  <ProjectViewProjectGlyph />
                  <span className="k-project-group-project-name">{project.name}</span>
                  <span className="k-project-group-project-number">{project.number ?? EMPTY_DISPLAY}</span>
                </label>
              )
            })}
          </div>
        </div>
        <div className="k-project-group-visibility">
          <span className="k-project-group-label">Visible to</span>
          <span className="k-project-group-segmented">
            <button aria-pressed={visibility === 'just_me'} disabled={Boolean(currentGroup) || uncertainCreate} onClick={() => setVisibility('just_me')} type="button">Just me</button>
            <button aria-pressed={visibility === 'everyone'} disabled={!canManageShared || Boolean(currentGroup) || uncertainCreate} onClick={() => setVisibility('everyone')} type="button">Everyone</button>
          </span>
        </div>
        {error ? <OperationError error={error} /> : null}
        <footer className="k-project-group-dialog-foot">
          <button className="k-button k-button--ghost" disabled={pending || uncertainCreate} onClick={onClose} type="button">Cancel</button>
          <button aria-keyshortcuts="Enter" className="k-button k-button--primary" disabled={createDisabled} onClick={() => { void submit() }} type="button">
            <span>{currentGroup ? 'Save' : uncertainCreate ? 'Retry create' : 'Create group'}</span>
            <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
          </button>
        </footer>
      </section>
    </div>
  )
}

function ManageGroupsDialog({
  currentGroupId,
  currentUserId,
  groups,
  onClose,
  onLayerChange,
  onScopeChange,
  onToast,
  operations,
}: {
  currentGroupId: string
  currentUserId?: string | null
  groups: ProjectViewGroup[]
  onClose: () => void
  onLayerChange: (layer: ProjectGroupLayer) => void
  onScopeChange: (groupId: string) => void
  onToast: (toast: ProjectGroupSurfaceToast) => void
  operations: ProjectGroupOperations
}) {
  const canManageShared = useOptionalOrganization()?.hasPermission('projects.manage') ?? false
  const [rename, setRename] = useState<{ group: ProjectViewGroup; value: string } | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const renameGroup = async (group: ProjectViewGroup) => {
    if (!rename || rename.group.id !== group.id || pendingId) return
    const name = rename.value.trim()
    if (!name) return
    if (name === rename.group.name) {
      setRename(null)
      return
    }
    setPendingId(group.id)
    setError(null)
    try {
      await operations.updateGroup(rename.group, { name })
      setRename(null)
    } catch (cause) {
      setError(groupErrorMessage(cause, 'Could not rename the group.'))
    } finally {
      setPendingId(null)
    }
  }

  const toggleVisibility = async (group: ProjectViewGroup) => {
    if (pendingId || !canManageShared) return
    setPendingId(group.id)
    setError(null)
    try {
      await operations.updateGroup(group, { visibility: group.visibility === 'just_me' ? 'everyone' : 'just_me' })
    } catch (cause) {
      setError(groupErrorMessage(cause, 'Could not change group visibility.'))
    } finally {
      setPendingId(null)
    }
  }

  const remove = async (group: ProjectViewGroup) => {
    if (pendingId) return
    setPendingId(group.id)
    setError(null)
    try {
      await operations.deleteGroup(group)
      if (currentGroupId === group.id) {
        onScopeChange('')
        onClose()
      }
      onToast({
        message: `${group.name} deleted · ${group.projectIds.length} ${group.projectIds.length === 1 ? 'project' : 'projects'} untouched`,
        undo: async () => {
          try {
            const result = await operations.restoreGroup(group)
            onToast({ message: restoredGroupMessage(result) })
          } catch (cause) {
            if (cause instanceof ProjectManagementRuntimeError && cause.code === 'GROUP_NAME_CONFLICT') {
              onLayerChange({ kind: 'restore', group })
              return
            }
            onToast({ message: restoreErrorMessage(cause) })
          }
        },
      })
    } catch (cause) {
      setError(groupErrorMessage(cause, 'Could not delete the group.'))
    } finally {
      setPendingId(null)
    }
  }

  return (
    <div className="k-project-group-layer" role="presentation">
      <button aria-label="Close Manage groups" className="k-project-group-soft-backdrop" onClick={pendingId ? undefined : onClose} type="button" />
      <section aria-label="Manage groups" aria-modal="true" className="k-project-group-dialog k-project-group-manage" role="dialog">
        <header className="k-project-group-dialog-head">
          <KyumiIcon name="folder" />
          <h2>Manage groups</h2>
          <button aria-label="Close" className="k-project-group-hit" disabled={Boolean(pendingId)} onClick={onClose} type="button"><KyumiIcon name="close" /></button>
        </header>
        <div className="k-project-group-manage-list">
          {groups.map((group) => {
            const editing = rename?.group.id === group.id
            const author = groupAuthorLabel(group, currentUserId)
            return (
              <div className="k-project-group-manage-row" key={group.id}>
                <KyumiIcon name="folder" />
                {editing ? (
                  <span className="k-project-group-manage-name-field">
                    <input
                      aria-label={`Rename ${group.name}`}
                      autoComplete="off"
                      autoFocus
                      className="k-input"
                      disabled={pendingId === group.id}
                      maxLength={200}
                      onChange={(event) => { setRename((current) => current ? { ...current, value: event.target.value } : current); setError(null) }}
                      onFocus={(event) => event.currentTarget.select()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.stopPropagation()
                          void renameGroup(group)
                        }
                      }}
                      value={rename.value}
                    />
                  </span>
                ) : (
                  <button className="k-project-group-manage-name" disabled={!group.canManage || Boolean(pendingId)} onClick={() => { setRename({ group, value: group.name }); setError(null) }} type="button">{projectViewGroupLabel(group, groups)}</button>
                )}
                <button className="k-project-group-manage-visibility" disabled={!canManageShared || !group.canManage || Boolean(pendingId)} onClick={() => { void toggleVisibility(group) }} type="button">{group.visibility === 'just_me' ? 'Just me' : 'Everyone'}</button>
                <span className="k-project-group-manage-author">by {author}</span>
                <span className="k-project-group-manage-count">{group.projectIds.length}</span>
                <span className="k-project-group-manage-actions">
                  {group.canManage ? <button aria-label={`Delete ${group.name}`} disabled={Boolean(pendingId)} onClick={() => { void remove(group) }} type="button"><KyumiIcon name="trash" /></button> : null}
                </span>
              </div>
            )
          })}
        </div>
        <p className="k-project-group-note">Deleting a group never touches a project. A group is a lens: its projects stay exactly where they are.</p>
        {error ? <OperationError error={error} /> : null}
        <footer className="k-project-group-dialog-foot"><button className="k-button k-button--primary" disabled={Boolean(pendingId)} onClick={onClose} type="button">Done</button></footer>
      </section>
    </div>
  )
}

function RestoreGroupDialog({
  group,
  onClose,
  onToast,
  operations,
}: {
  group: ProjectViewGroup
  onClose: () => void
  onToast: (toast: ProjectGroupSurfaceToast) => void
  operations: ProjectGroupOperations
}) {
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    const replacement = name.trim()
    if (!replacement || pending) return
    setPending(true)
    setError(null)
    try {
      const result = await operations.restoreGroup(group, replacement)
      onToast({ message: restoredGroupMessage(result) })
      onClose()
    } catch (cause) {
      setError(restoreErrorMessage(cause))
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="k-project-group-layer" role="presentation">
      <button aria-label="Close restore dialog" className="k-project-group-soft-backdrop" onClick={pending ? undefined : onClose} type="button" />
      <section
        aria-label="Restore group"
        aria-modal="true"
        className="k-project-group-dialog"
        onKeyDown={pressPrimaryOnEnter(() => { void submit() })}
        role="dialog"
      >
        <header className="k-project-group-dialog-head">
          <KyumiIcon name="folder" />
          <h2>Restore group</h2>
          <button aria-label="Close" className="k-project-group-hit" disabled={pending} onClick={onClose} type="button"><KyumiIcon name="close" /></button>
        </header>
        <p className="k-project-group-note">The name “{group.name}” is in use. Choose another name to restore this group.</p>
        <div className="k-field">
          <label className="k-field__label" htmlFor="project-group-replacement-name">Replacement name</label>
          <input autoComplete="off" autoFocus className="k-input" disabled={pending} id="project-group-replacement-name" maxLength={200} onChange={(event) => { setName(event.target.value); setError(null) }} placeholder="New group name" value={name} />
        </div>
        {error ? <OperationError error={error} /> : null}
        <footer className="k-project-group-dialog-foot">
          <button className="k-button k-button--ghost" disabled={pending} onClick={onClose} type="button">Cancel</button>
          <button aria-keyshortcuts="Enter" className="k-button k-button--primary" disabled={pending || !name.trim()} onClick={() => { void submit() }} type="button">
            <span>Restore group</span>
            <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
          </button>
        </footer>
      </section>
    </div>
  )
}

export function ProjectGroups({
  activeProjects,
  activeProjectCount,
  archivedCount,
  loadCandidates,
  canCreate,
  currentProjectId,
  currentGroupId,
  archivedSelected,
  currentUserId,
  groups,
  layer,
  mode,
  onLayerChange,
  onProjectScope,
  onScopeChange,
  onShowAll,
  onShowArchived,
  onToast,
  operations,
}: ProjectGroupsProps) {
  const [candidates, setCandidates] = useState<ProjectViewProject[] | null>(null)
  const [candidateLoading, setCandidateLoading] = useState(false)
  const [candidateError, setCandidateError] = useState<string | null>(null)
  const candidateLayer = layer?.kind === 'create' || layer?.kind === 'members'
  const candidateLayerId = layer?.kind === 'members' ? layer.group.id : layer?.kind === 'create' ? 'create' : ''
  useEffect(() => {
    if (!candidateLayer || !loadCandidates) return
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      setCandidates(null)
      setCandidateLoading(true)
      setCandidateError(null)
    })
    void loadCandidates().then((projects) => {
      if (!cancelled) setCandidates(projects)
    }).catch(() => {
      if (!cancelled) setCandidateError('Projects could not load.')
    }).finally(() => {
      if (!cancelled) setCandidateLoading(false)
    })
    return () => { cancelled = true }
  }, [candidateLayer, candidateLayerId, loadCandidates])
  const retryCandidates = () => {
    if (!loadCandidates) return
    setCandidateLoading(true)
    setCandidateError(null)
    void loadCandidates().then(setCandidates)
      .catch(() => setCandidateError('Projects could not load.'))
      .finally(() => setCandidateLoading(false))
  }
  useEffect(() => {
    if (!layer) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopImmediatePropagation()
      onLayerChange(null)
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [layer, onLayerChange])

  if (!layer) return null
  const close = () => onLayerChange(null)

  if (layer.kind === 'scope') {
    return (
      <>
        <button aria-label="Close scope picker" className="k-project-group-menu-dismiss" onClick={close} type="button" />
        <div aria-label="Project scope" className="k-project-group-scope-menu" role="menu">
          <button className={!currentGroupId && !currentProjectId && !archivedSelected ? 's-selected' : undefined} onClick={() => { onShowAll(); close() }} role="menuitem" type="button"><ProjectViewProjectGlyph /><span>All Projects</span><span className="k-project-group-count">{activeProjectCount ?? activeProjects.length}</span></button>
          {groups.map((group) => (
            <button className={currentGroupId === group.id ? 's-selected' : undefined} key={group.id} onClick={() => { onScopeChange(group.id); close() }} role="menuitem" type="button"><KyumiIcon name="folder" /><span>{projectViewGroupLabel(group, groups)}</span><span className="k-project-group-count">{activeCount(group, activeProjects) || '0'}</span></button>
          ))}
          <button className={archivedSelected ? 's-selected' : undefined} onClick={() => { onShowArchived(); close() }} role="menuitem" type="button"><KyumiIcon name="folder" /><span>Archived</span><span className="k-project-group-count">{archivedCount || '0'}</span></button>
          {mode === 'parts' ? (
            <>
              <div className="k-project-group-menu-separator" role="separator" />
              <div className="k-project-group-menu-label">Project</div>
              {activeProjects.map((project) => <button className={currentProjectId === project.id ? 's-selected' : undefined} key={project.id} onClick={() => { onProjectScope(project.id); close() }} role="menuitem" type="button"><ProjectViewProjectGlyph /><span>{project.name}</span></button>)}
            </>
          ) : null}
          {canCreate || groups.some((group) => group.canManage) ? (
            <>
              <div className="k-project-group-menu-separator" role="separator" />
              {canCreate ? <button onClick={() => onLayerChange({ kind: 'create' })} role="menuitem" type="button"><KyumiIcon name="plus" /><span>Create new group…</span></button> : null}
              {canCreate || groups.some((group) => group.canManage) ? <button onClick={() => onLayerChange({ kind: 'manage' })} role="menuitem" type="button"><span>Manage groups…</span></button> : null}
            </>
          ) : null}
        </div>
      </>
    )
  }

  if (layer.kind === 'manage') {
    return <ManageGroupsDialog currentGroupId={currentGroupId} currentUserId={currentUserId} groups={groups} onClose={close} onLayerChange={onLayerChange} onScopeChange={onScopeChange} onToast={onToast} operations={operations} />
  }

  if (layer.kind === 'restore') {
    return <RestoreGroupDialog group={layer.group} onClose={close} onToast={onToast} operations={operations} />
  }

  return <GroupDialog activeProjects={candidates ?? (loadCandidates ? [] : activeProjects)} candidateError={candidateError} candidateLoading={candidateLoading} initial={layer} onClose={close} onRetryCandidates={retryCandidates} onScopeChange={onScopeChange} operations={operations} />
}
