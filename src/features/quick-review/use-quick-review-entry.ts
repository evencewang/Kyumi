import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { createQuickReviewRuntime, type QuickReviewRuntime } from './quick-review-runtime-client'
import type { QuickReviewIdentity } from './types'

export function useQuickReviewEntry(identity: QuickReviewIdentity | null, injected?: QuickReviewRuntime): boolean {
  const organizationId = identity?.organizationId
  const userId = identity?.userId
  const runtime = useMemo(() => injected ?? (organizationId && userId ? createQuickReviewRuntime({ organizationId, userId }) : null),
    [injected, organizationId, userId])
  const query = useQuery({ queryKey: ['quick-review-entry', identity?.organizationId, identity?.userId],
    enabled: !!runtime, queryFn: ({ signal }) => runtime!.list(0, signal, undefined, 1),
    retry: false, staleTime: 30_000, refetchInterval: 30_000 })
  return !!identity && !query.isError && query.data?.capabilities.entry_enabled === true
}
