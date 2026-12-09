import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'

import { resolveProjectImportLanding } from '@/components/workspace/project-import-landing'
import { deleteProjectsRuntime } from '@/features/_shared'
import { useOrganization, useOrganizationMembers } from '@/features/org-context'
import {
  ProjectCatalog,
  ProjectCreationDialog,
  ProjectDeleteDialog,
  ProjectPropertiesDialog,
  projectViewOpenPartPath,
  projectViewOpenProjectAtPartPath,
  visitProjectPersonalRecent,
  useProjectActionsTool,
  useProjectCatalogTool,
  useProjectManagementTool,
  type ProjectViewPart,
  type ProjectViewProject,
} from '@/features/projects'
import { useAuth } from '@/hooks/use-auth'

export function ProjectsTable({ initialCreation }: { initialCreation?: 'project' }) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const organization = useOrganization()
  const identity = useMemo(() => ({
    organizationId: organization.activeOrganization?.id,
    userId: user?.id,
    accessContext: [
      organization.state ?? 'unknown',
      organization.activeOrganization?.id ?? 'project-access',
      ...(organization.activeOrganization?.permissions ?? []).slice().sort(),
    ].join('\u001f'),
  }), [organization.activeOrganization?.id, organization.activeOrganization?.permissions, organization.state, user?.id])
  const catalog = useProjectCatalogTool(identity)
  const management = useProjectManagementTool(identity)
  const [creating, setCreating] = useState(Boolean(initialCreation))
  const canCreateProject = organization.canCreateProjectsInActiveContext
  const showCreation = creating && canCreateProject
  const { data: organizationMembers = [] } = useOrganizationMembers(
    organization.activeOrganization?.permissions.includes('org.members.read') ? organization.activeOrganization.id : null,
  )
  const projectActions = useProjectActionsTool({
    identity,
    onDeleteSuccess: management.applyDeletedProjects,
  })
  const creationGroup = catalog.groups.find((group) => group.id === catalog.groupId)
  // A new project opens once it has left Importing, on its imported model
  // when the landing finds one and on the project otherwise; created from a
  // group, it joins that group first.
  const openCreatedProject = async (project: { id: string; name: string; rootPartId: string | null }) => {
    if (creationGroup) {
      await management.addProjectToGroup(creationGroup, project.id).catch(() => {
        toast.error(`“${project.name}” could not be added to ${creationGroup.name}.`)
      })
    }
    const address = await resolveProjectImportLanding({ projectId: project.id, rootPartId: project.rootPartId })
    management.refresh()
    setCreating(false)
    visitProjectPersonalRecent(identity, project.id)
    navigate(address)
  }
  const candidates = useQuery({
    queryKey: ['project-view-candidates', identity.organizationId ?? null, identity.userId ?? null, identity.accessContext],
    queryFn: () => catalog.loadProjectCandidates ? catalog.loadProjectCandidates() : Promise.resolve(catalog.allProjects),
    enabled: Boolean((showCreation || management.properties) && identity.userId && identity.organizationId),
    staleTime: 0,
  })
  const candidateProjects = candidates.data ?? catalog.allProjects

  const openPart = (part: ProjectViewPart) => {
    visitProjectPersonalRecent(identity, part.projectId)
    navigate(projectViewOpenPartPath(part))
  }

  const openProjectAtPart = (part: ProjectViewPart) => {
    visitProjectPersonalRecent(identity, part.projectId)
    navigate(projectViewOpenProjectAtPartPath(part))
  }

  return (
    <>
      <ProjectCatalog
        canCreateProject={canCreateProject}
        currentUserId={user?.id}
        deletedProjectIds={projectActions.deletedProjectIds}
        groupAuthorNames={Object.fromEntries(organizationMembers.map((member) => [member.userId, member.name]))}
        groupOperations={{
          createGroup: management.createGroup,
          updateGroup: management.updateGroup,
          setGroupMemberships: management.setGroupMemberships,
          addProjectToGroup: management.addProjectToGroup,
          deleteGroup: management.deleteGroup,
          restoreGroup: management.restoreGroup,
        }}
        isOrganizationMember={organization.state === 'member'}
        onCreateProject={() => { if (canCreateProject) setCreating(true) }}
        onDeleteProject={(project) => projectActions.requestDelete([{ id: project.id, name: project.name, project }])}
        onOpenPart={openPart}
        onOpenProjectAtPart={openProjectAtPart}
        onOpenProject={(project: ProjectViewProject) => {
          visitProjectPersonalRecent(identity, project.id)
          navigate(`/project/${project.id}`)
        }}
        tool={catalog}
        management={{
          archive: management.archive,
          restore: management.restore,
          archiveProjects: management.archiveProjects,
          restoreProjects: management.restoreProjects,
          rename: management.rename,
          properties: management.setProperties,
          showParts: catalog.showProjectParts,
          deleteSelected: (projects) => projectActions.requestDelete(projects.map((project) => ({ id: project.id, name: project.name, project }))),
          // Cancel import is the deletion route on a project still importing (R292).
          cancelImport: async (project) => {
            await deleteProjectsRuntime({ projectIds: [project.id], operationId: crypto.randomUUID() })
            management.applyDeletedProjects([project.id])
          },
        }}
      />

      {initialCreation && !canCreateProject ? <p role="alert">You do not have permission to create projects.</p> : null}
      {showCreation && candidates.isLoading ? <div aria-label="Loading project choices" role="status">Loading projects…</div> : null}
      {showCreation && candidates.isError ? <div role="alert">Project choices couldn’t load. <button onClick={() => { void candidates.refetch() }} type="button">Retry</button></div> : null}
      {showCreation && (!identity.organizationId || !identity.userId || candidates.isSuccess) ? <ProjectCreationDialog
        group={creationGroup}
        identity={identity}
        onClose={() => {
          setCreating(false)
          if (initialCreation) navigate('/projects', { replace: true })
        }}
        onProjectReady={openCreatedProject}
        projects={candidateProjects}
        readProjects={async () => (await candidates.refetch()).data ?? catalog.allProjects}
      /> : null}

      {management.properties && candidates.isSuccess && <ProjectPropertiesDialog allProjects={candidateProjects} key={management.properties.id} project={management.properties} onClose={() => management.setProperties(null)} onReadLatest={() => management.readProject(management.properties!.id)} onSaved={(result) => management.applyPropertiesSaved(management.properties!, result)} />}

      {projectActions.deleteTargets.length > 0 ? <ProjectDeleteDialog
        deleting={projectActions.deleteIsPending}
        error={projectActions.deleteError}
        outcome={projectActions.deleteOutcome}
        preview={projectActions.deletePreview}
        previewLoading={projectActions.deletePreviewLoading}
        projectNames={projectActions.deleteTargets.map((project) => project.name)}
        onConfirm={projectActions.confirmDelete}
        onClose={projectActions.dismissDelete}
      /> : null}
    </>
  )
}
