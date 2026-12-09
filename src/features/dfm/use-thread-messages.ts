import { useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import { isCurrentAuthUser } from '@/lib/auth-identity'
import type { ThreadMessage } from '@/types'
import {
  addCollaborationMessage,
  fetchIssueMessages,
  invalidateProjectCommentTargets,
} from '@/features/_shared'

function isCurrentThreadUser(userId: string | null | undefined): userId is string {
  return isCurrentAuthUser(userId)
}

export function useThreadMessages(threadId: string | undefined) {
  return useQuery({
    queryKey: ['issue-messages', threadId],
    enabled: !!threadId,
    queryFn: async ({ signal }): Promise<ThreadMessage[]> => {
      const page = await fetchIssueMessages(threadId!, { signal })
      return (page.messages ?? []).map((message) => ({
        id: message.id,
        thread_id: message.thread_id,
        author_id: message.author_id ?? undefined,
        body: message.body,
        message_type: message.message_type,
        created_at: message.created_at,
        updated_at: message.updated_at,
        author: message.author ? {
          id: message.author.id,
          email: message.author.email,
          full_name: message.author.full_name,
          avatar_url: message.author.avatar_url ?? undefined,
          created_at: message.author.created_at ?? '',
        } : undefined,
      }))
    },
  })
}

export function useAddThreadMessage() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null
  const operationIdsRef = useRef(new Map<string, string>())

  return useMutation({
    mutationFn: async ({
      threadId,
      projectId,
      body,
      operationId,
    }: {
      threadId: string
      projectId: string
      body: string
      operationId?: string
    }) => {
      if (!isCurrentThreadUser(initiatingUserId)) {
        throw new Error('Your account changed. Please retry the reply from the current workspace.')
      }
      const operationKey = `${threadId}\u0000${body}`
      const stableOperationId = operationId
        ?? operationIdsRef.current.get(operationKey)
        ?? crypto.randomUUID()
      operationIdsRef.current.set(operationKey, stableOperationId)
      const data = await addCollaborationMessage({
        issueId: threadId,
        body,
        operationId: stableOperationId,
      })

      if (!isCurrentThreadUser(initiatingUserId)) {
        throw new Error('Your account changed. Please retry the reply from the current workspace.')
      }
      if (
        data.thread_id !== threadId
        || data.author_id !== initiatingUserId
        || data.body !== body
        || data.message_type !== 'comment'
      ) {
        throw new Error('The reply returned an unexpected result.')
      }
      operationIdsRef.current.delete(operationKey)
      return { ...data, projectId }
    },
    onMutate: () => {
      if (!isCurrentThreadUser(initiatingUserId)) {
        throw new Error('Your account changed. Please retry the reply from the current workspace.')
      }
      return { initiatingUserId }
    },
    onSettled: (_data, _error, variables, context) => {
      if (!context?.initiatingUserId || !isCurrentThreadUser(context.initiatingUserId)) return
      queryClient.invalidateQueries({ queryKey: ['issue-messages', variables.threadId] })
      queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__')
          && query.queryKey.includes(context.initiatingUserId),
      })
      void invalidateProjectCommentTargets(
        queryClient,
        variables.projectId,
        context.initiatingUserId,
      )
    },
  })
}
