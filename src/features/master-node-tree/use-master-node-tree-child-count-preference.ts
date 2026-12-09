import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import {
  fetchMasterNodeTreeChildCountPreference,
  putMasterNodeTreeChildCountPreference,
  type MasterNodeTreeChildCountPreference,
} from './child-count-preference-runtime-client'

export const MASTER_NODE_TREE_DEFAULT_CHILD_COUNT = 5

export function masterNodeTreeChildCountPreferenceQueryKey(
  userId: string,
  organizationId: string,
) {
  return ['master-node-tree', 'child-count-preference', userId, organizationId] as const
}

export function useMasterNodeTreeChildCountPreference({
  userId,
  organizationId,
}: {
  userId?: string
  organizationId?: string | null
}) {
  const queryClient = useQueryClient()
  const identityReady = Boolean(userId && organizationId)
  const queryKey = masterNodeTreeChildCountPreferenceQueryKey(
    userId ?? '',
    organizationId ?? '',
  )
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchMasterNodeTreeChildCountPreference(signal),
    enabled: identityReady,
    retry: false,
  })
  const mutation = useMutation({
    mutationFn: ({ childrenPerParent }: {
      childrenPerParent: number
      queryKey: ReturnType<typeof masterNodeTreeChildCountPreferenceQueryKey>
    }) => (
      putMasterNodeTreeChildCountPreference(childrenPerParent)
    ),
    onMutate: async ({ childrenPerParent, queryKey }) => {
      await queryClient.cancelQueries({ queryKey })
      const previous = queryClient.getQueryData<MasterNodeTreeChildCountPreference>(queryKey)
        ?? { childrenPerParent: MASTER_NODE_TREE_DEFAULT_CHILD_COUNT }
      queryClient.setQueryData(queryKey, { childrenPerParent })
      return { previous }
    },
    onError: (error, { queryKey }, context) => {
      queryClient.setQueryData(
        queryKey,
        context?.previous ?? { childrenPerParent: MASTER_NODE_TREE_DEFAULT_CHILD_COUNT },
      )
      toast.error(error instanceof Error
        ? error.message
        : 'Could not save the tree view preference.')
    },
    onSuccess: (preference, { queryKey }) => queryClient.setQueryData(queryKey, preference),
  })

  return {
    childrenPerParent: query.data?.childrenPerParent ?? MASTER_NODE_TREE_DEFAULT_CHILD_COUNT,
    isSaving: mutation.isPending || !identityReady,
    setChildrenPerParent: identityReady
      ? (childrenPerParent: number) => mutation.mutate({ childrenPerParent, queryKey })
      : () => undefined,
  }
}
