import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import type { DbEnum } from '@/types'
import { isCurrentAuthUser } from '@/lib/auth-identity'
import { deleteProjectsRuntime } from '@/features/_shared'
import {
  createProjectRuntime,
  fetchProjectRuntime,
  fetchProjectsRuntime,
  updateProjectRuntime,
} from '@/lib/project-runtime-client'
import type { Database } from '@/types/database'

type ProjectRow = Database['public']['Tables']['projects']['Row']
export type ProjectProperties = ProjectRow & {
  guest_scope?: boolean
  current_user_permissions?: string[]
  current_user_role_key?: string | null
  project_number?: string | null
  duplicate_project_numbers?: Array<{ id: string; name: string | null }>
}

function isCurrentAuthenticatedUser(userId: string | null | undefined): userId is string {
  return isCurrentAuthUser(userId)
}

function assertCurrentAuthenticatedUser(userId: string | null | undefined): asserts userId is string {
  if (!isCurrentAuthenticatedUser(userId)) {
    throw new Error('Your account changed. Please try again from the current session.')
  }
}

function projectQueryKey(projectId: string | undefined, userId: string | null | undefined) {
  return ['project', projectId, '__user__', userId ?? null] as const
}

const PROJECT_LIST_REUSE_WINDOW_MS = 30 * 1000

function recentProjectSummary(
  queryClient: QueryClient,
  projectId: string | undefined,
  userId: string | null,
): ProjectSummary | undefined {
  if (!projectId || !userId) return undefined
  const state = queryClient.getQueryState<ProjectSummary[]>(['projects', userId])
  if (
    !state?.data
    || state.isInvalidated
    || Date.now() - state.dataUpdatedAt >= PROJECT_LIST_REUSE_WINDOW_MS
  ) {
    return undefined
  }
  return state.data.find((project) => project.id === projectId)
}

export interface ProjectSummary {
  id: string
  name: string | null
  description: string | null
  /** `creating` while a new project's STEP imports (R292). */
  status: 'creating' | 'active' | 'archived'
  created_by: string | null
  created_at: string
  updated_at: string
  last_activity_at: string
  org_id: string
  file_count: number
  open_threads: number
  current_user_role_key: string | null
  current_user_permissions: string[]
  latest_review_id: string | null
  latest_review_title: string | null
  latest_review_status: DbEnum<'review_session_status'> | null
  latest_review_due_at: string | null
  latest_review_decision_outcome: DbEnum<'review_decision_outcome'> | null
  latest_review_decision_note: string | null
  latest_review_decided_at: string | null
  latest_decision_review_id: string | null
  latest_decision_review_title: string | null
  current_user_review_role: 'assigned_reviewer' | 'observer' | 'requester' | 'project_observer' | null
}

function hasProjectPermission(project: ProjectSummary, permission: string) {
  return project.current_user_permissions.includes(permission)
}

export function canDeleteProject(project: ProjectSummary) {
  return hasProjectPermission(project, 'project.delete')
}

export function canUpdateProject(project: ProjectSummary) {
  return hasProjectPermission(project, 'project.update')
}

export function useProjects(enabled: boolean) {
  const { user } = useAuth()
  const userId = user?.id ?? null

  return useQuery({
    queryKey: ['projects', userId],
    enabled: enabled && !!userId,
    queryFn: async (): Promise<ProjectSummary[]> => {
      assertCurrentAuthenticatedUser(userId)
      const projects = await fetchProjectsRuntime()
      assertCurrentAuthenticatedUser(userId)
      return projects as unknown as ProjectSummary[]
    },
  })
}

export function useProject(projectId: string | undefined) {
  const { user } = useAuth()
  const userId = user?.id ?? null
  const queryClient = useQueryClient()

  return useQuery({
    queryKey: projectQueryKey(projectId, userId),
    enabled: !!projectId && !!userId,
    initialData: () => recentProjectSummary(queryClient, projectId, userId) as unknown as ProjectProperties | undefined,
    initialDataUpdatedAt: () => queryClient.getQueryState(['projects', userId])?.dataUpdatedAt,
    queryFn: async (): Promise<ProjectProperties> => {
      assertCurrentAuthenticatedUser(userId)
      const project = await fetchProjectRuntime(projectId!)
      assertCurrentAuthenticatedUser(userId)
      return project as unknown as ProjectProperties
    },
  })
}

export function useUpdateProject() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async (input: { projectId: string; name?: string; projectNumber?: string | null; description?: string | null; expectedUpdatedAt?: string }) => {
      assertCurrentAuthenticatedUser(initiatingUserId)
      const cached = queryClient.getQueryData<ProjectRow>(
        projectQueryKey(input.projectId, initiatingUserId),
      )
      const current = input.expectedUpdatedAt ? { updated_at: input.expectedUpdatedAt } : cached ?? await fetchProjectRuntime(input.projectId) as unknown as ProjectRow
      const data = await updateProjectRuntime({
        projectId: input.projectId,
        name: input.name,
        projectNumber: input.projectNumber,
        description: input.description,
        expectedUpdatedAt: current.updated_at,
        operationId: crypto.randomUUID(),
      }) as unknown as ProjectProperties
      assertCurrentAuthenticatedUser(initiatingUserId)
      if (!data || data.id !== input.projectId) throw new Error('The project update returned an unexpected result.')
      return data
    },
    onMutate: () => {
      assertCurrentAuthenticatedUser(initiatingUserId)
      return { initiatingUserId }
    },
    onSuccess: (project, _variables, context) => {
      if (!context || !isCurrentAuthenticatedUser(context.initiatingUserId)) return
      queryClient.setQueryData(projectQueryKey(project.id, context.initiatingUserId), project)
      queryClient.invalidateQueries({ queryKey: ['projects', context.initiatingUserId] })
      queryClient.invalidateQueries({ queryKey: ['project-catalog'] })
      queryClient.invalidateQueries({ queryKey: ['part-catalog'] })
    },
  })
}

export function useCreateProject() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async (input: { name: string; description?: string; org_id: string }) => {
      assertCurrentAuthenticatedUser(initiatingUserId)
      if (!input.org_id) throw new Error('Choose an organization before creating a project.')
      const project = await createProjectRuntime({
        organizationId: input.org_id,
        name: input.name,
        description: input.description,
      })
      assertCurrentAuthenticatedUser(initiatingUserId)
      if (typeof project.id !== 'string') throw new Error('Project creation returned an unexpected result.')
      return project as { id: string }
    },
    onMutate: () => {
      assertCurrentAuthenticatedUser(initiatingUserId)
      return { initiatingUserId }
    },
    onSuccess: (project: { id: string }, _variables, context) => {
      if (!context || !isCurrentAuthenticatedUser(context.initiatingUserId)) return
      queryClient.invalidateQueries({ queryKey: ['projects', context.initiatingUserId] })
      queryClient.invalidateQueries({ queryKey: projectQueryKey(project.id, context.initiatingUserId) })
    },
  })
}

export function useDeleteProjects() {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async (projectIds: string[]): Promise<string[]> => {
      const initiatingUserId = user?.id
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try deleting the project again.')
      }
      const operationId = crypto.randomUUID()
      const operation = await deleteProjectsRuntime({ projectIds, operationId })
      return operation.project_ids
    },
    onMutate: () => {
      const initiatingUserId = user?.id ?? null
      assertCurrentAuthenticatedUser(initiatingUserId)
      return { initiatingUserId }
    },
    onSettled: async (deletedIds, _error, requestedIds, context) => {
      if (
        !context?.initiatingUserId
        || !isCurrentAuthUser(context.initiatingUserId)
      ) return

      if (deletedIds) {
        await queryClient.cancelQueries({
          queryKey: ['projects', context.initiatingUserId],
          exact: true,
        })
        if (!isCurrentAuthUser(context.initiatingUserId)) return
        const deleted = new Set(deletedIds)
        queryClient.setQueryData<ProjectSummary[]>(
          ['projects', context.initiatingUserId],
          (current) => current?.filter((project) => !deleted.has(project.id)),
        )
      } else {
        queryClient.invalidateQueries({ queryKey: ['projects', context.initiatingUserId] })
      }
      for (const projectId of deletedIds ?? requestedIds) {
        if (deletedIds) {
          queryClient.removeQueries({ queryKey: projectQueryKey(projectId, context.initiatingUserId) })
          queryClient.removeQueries({ queryKey: ['files', projectId] })
          queryClient.removeQueries({ queryKey: ['issues', projectId] })
        } else {
          queryClient.invalidateQueries({ queryKey: projectQueryKey(projectId, context.initiatingUserId) })
          queryClient.invalidateQueries({ queryKey: ['files', projectId] })
          queryClient.invalidateQueries({ queryKey: ['issues', projectId] })
        }
      }
    },
  })
}
