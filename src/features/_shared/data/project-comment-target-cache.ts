import type { QueryClient } from '@tanstack/react-query'

export function projectCommentTargetsProjectKey(projectId: string | undefined) {
  return ['project-comment-targets', projectId] as const
}

export function projectCommentTargetsQueryKey(
  projectId: string | undefined,
  userId: string | null | undefined,
) {
  return [...projectCommentTargetsProjectKey(projectId), '__user__', userId ?? null] as const
}

export function invalidateProjectCommentTargets(
  queryClient: QueryClient,
  projectId: string,
  userId?: string | null,
) {
  return queryClient.invalidateQueries({
    queryKey: userId === undefined
      ? projectCommentTargetsProjectKey(projectId)
      : projectCommentTargetsQueryKey(projectId, userId),
  })
}
