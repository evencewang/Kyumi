import { useQuery } from '@tanstack/react-query'

import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { rebuildQueueKey } from '@/hooks/use-rebuild-freshness'

import { fetchQueueCountRuntime } from './queue-runtime-client'

/**
 * The sidebar badge's count, keyed inside the signed-in person's Queue
 * family, so the freshness hook's `queue.changed.v1` branch refetches it
 * (R157). It subscribes to nothing of its own and never polls.
 *
 * The read waits for the active organisation, read optionally so the shell
 * renders without the provider and simply draws no badge (code 7): the route
 * refuses a request without one (400 ORG_CONTEXT_REQUIRED). The organisation
 * sits at the end of the key, so a switch reads again and the family's
 * prefix still matches.
 */
export function useQueueCount() {
  const { user } = useAuth()
  const organization = useOptionalOrganization()
  const userId = user?.id
  const organizationId = organization?.activeOrganization?.id
  return useQuery({
    queryKey: [...rebuildQueueKey(userId ?? ''), 'count', organizationId ?? ''],
    queryFn: ({ signal }) => fetchQueueCountRuntime(signal),
    enabled: Boolean(userId) && Boolean(organizationId),
    staleTime: 30_000,
  })
}
