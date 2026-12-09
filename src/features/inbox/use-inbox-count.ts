import { useQuery } from '@tanstack/react-query'

import { useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { rebuildInboxKey } from '@/hooks/use-rebuild-freshness'

import { fetchInboxCountRuntime } from './inbox-runtime-client'

/**
 * The badge count's key: inside the signed-in person's Inbox family, so the
 * freshness hook's `inbox.changed.v1` branch refetches it, and under the
 * organisation, so a switch reads again while the family's prefix still
 * matches. The list writes its page's unread count here too.
 */
export function inboxCountKey(userId: string, organizationId: string) {
  return [...rebuildInboxKey(userId), organizationId, 'count'] as const
}

/**
 * The rail's unread count for the active organisation (`GET /me/inbox?limit=0`).
 * It subscribes to nothing of its own and never polls.
 *
 * The read waits for both the person and the active organisation, read
 * optionally so the shell renders without the provider and simply draws no
 * badge: the route refuses a request without one.
 */
export function useInboxCount() {
  const { user } = useAuth()
  const organization = useOptionalOrganization()
  const userId = user?.id
  const organizationId = organization?.activeOrganization?.id
  return useQuery({
    queryKey: inboxCountKey(userId ?? '', organizationId ?? ''),
    queryFn: ({ signal }) => fetchInboxCountRuntime(organizationId ?? '', signal),
    enabled: Boolean(userId) && Boolean(organizationId),
    staleTime: 30_000,
  })
}
