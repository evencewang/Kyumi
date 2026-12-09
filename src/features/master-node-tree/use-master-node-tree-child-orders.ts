import { useCallback, useMemo, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import {
  deleteMasterNodeTreeChildOrder,
  fetchMasterNodeTreeChildOrders,
  putMasterNodeTreeChildOrder,
  type MasterNodeTreeChildOrders,
} from './child-order-runtime-client'
import { CHILD_ORDER_TOAST_ID } from './lib/child-order'
import type { MasterNodeTreeChildOrdersInteraction } from './MasterNodeTreeBrowseSurface.types'

const NO_ORDERS: MasterNodeTreeChildOrders = {}

function masterNodeTreeChildOrdersQueryKey(projectId: string) {
  return ['master-node-tree', 'child-orders', projectId] as const
}

function withOrder(
  orders: MasterNodeTreeChildOrders,
  parentPartId: string,
  usageIds: readonly string[] | null,
): MasterNodeTreeChildOrders {
  const next = { ...orders }
  if (usageIds) next[parentPartId] = usageIds
  else delete next[parentPartId]
  return next
}

/**
 * The project's shared child orders (01f-order, 1A): every reader sees them;
 * `canArrange` (the caller's `part.move`) lets a project editor change one.
 * A change shows at once and is undone if the server refuses it; others see
 * it on their next read (no live push). Changes to one project run one after
 * another, so an Undo pressed straight after a drop lands after it. While a
 * change is on its way no read replaces what it shows (no flash back to the
 * old order); one read follows the last change of a run, kept or refused.
 */
export function useMasterNodeTreeChildOrders({
  projectId,
  canArrange,
}: {
  projectId?: string | null
  canArrange: boolean
}): MasterNodeTreeChildOrdersInteraction {
  const queryClient = useQueryClient()
  const queryKey = useMemo(
    () => masterNodeTreeChildOrdersQueryKey(projectId ?? ''),
    [projectId],
  )
  const mutationKey = useMemo(() => [...queryKey, 'write'] as const, [queryKey])
  // Changes asked for and not yet settled, counted from the ask, so a
  // queued Undo counts as soon as it is pressed.
  const pendingRef = useRef(0)
  const writing = useCallback(() => pendingRef.current > 0, [])
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const orders = await fetchMasterNodeTreeChildOrders(projectId!, signal)
      // A read that lands while a change is on its way keeps what the change
      // shows; the read after the last change brings the server's word.
      return writing()
        ? queryClient.getQueryData<MasterNodeTreeChildOrders>(queryKey) ?? orders
        : orders
    },
    enabled: Boolean(projectId),
    retry: false,
    refetchOnWindowFocus: () => !writing(),
    refetchOnReconnect: () => !writing(),
  })
  const mutation = useMutation({
    mutationKey,
    scope: { id: mutationKey.join(':') },
    mutationFn: ({ parentPartId, usageIds }: {
      parentPartId: string
      usageIds: readonly string[] | null
    }): Promise<unknown> => (usageIds
      ? putMasterNodeTreeChildOrder(projectId!, parentPartId, usageIds)
      : deleteMasterNodeTreeChildOrder(projectId!, parentPartId)),
    onMutate: async ({ parentPartId, usageIds }) => {
      await queryClient.cancelQueries({ queryKey })
      const previous = queryClient.getQueryData<MasterNodeTreeChildOrders>(queryKey) ?? NO_ORDERS
      queryClient.setQueryData(queryKey, withOrder(previous, parentPartId, usageIds))
      return { previous }
    },
    onError: (error, _variables, context) => {
      // The order goes back, and with it the toast offering to undo it.
      if (context) queryClient.setQueryData(queryKey, context.previous)
      toast.dismiss(CHILD_ORDER_TOAST_ID)
      toast.error(error instanceof Error ? error.message : 'Could not save the child order.')
    },
    onSettled: () => {
      // The last change in a run reads back what the server keeps.
      pendingRef.current = Math.max(0, pendingRef.current - 1)
      if (pendingRef.current === 0) void queryClient.invalidateQueries({ queryKey })
    },
  })
  const mutate = mutation.mutate
  const setOrder = useCallback((parentPartId: string, usageIds: readonly string[] | null) => {
    if (!projectId || !canArrange) return
    pendingRef.current += 1
    mutate({ parentPartId, usageIds })
  }, [canArrange, mutate, projectId])

  return useMemo(() => ({
    orders: query.data ?? NO_ORDERS,
    canArrange: Boolean(projectId) && canArrange,
    setOrder,
  }), [canArrange, projectId, query.data, setOrder])
}
