import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useEffect } from 'react'
import { assertAuthIdentityUnchanged, captureAuthIdentity } from '@/lib/auth-identity'
import { fetchSecurityAuditPage, SecurityAuditRuntimeError } from './security-audit-runtime-client'
import type { AuditFilters, SecurityAuditPage } from './types'

export function securityAuditKey(userId: string, organizationId: string) {
  return ['security-audit', userId, organizationId] as const
}

export function useSecurityAudit(userId: string, organizationId: string, allowed: boolean, filters: AuditFilters) {
  const client = useQueryClient()
  const validDates = !filters.from || !filters.to || filters.from <= filters.to
  const query = useInfiniteQuery({
    queryKey: [...securityAuditKey(userId, organizationId), filters],
    initialPageParam: null as string | null,
    enabled: allowed && !!userId && !!organizationId && validDates,
    retry: false,
    gcTime: 0,
    queryFn: async ({ pageParam, signal }) => {
      const identity = captureAuthIdentity(userId)
      try {
        const page = await fetchSecurityAuditPage(organizationId, filters, pageParam, signal)
        assertAuthIdentityUnchanged(identity)
        if (signal.aborted) throw new DOMException('The audit request was cancelled.', 'AbortError')
        return page
      } catch (error) {
        if (error instanceof SecurityAuditRuntimeError && (error.status === 403 || error.status === 404)) {
          client.setQueriesData<InfiniteData<SecurityAuditPage>>(
            { queryKey: securityAuditKey(userId, organizationId) },
            { pages: [], pageParams: [] },
          )
        }
        throw error
      }
    },
    getNextPageParam: (page) => page.next_cursor,
  })
  const denied = query.error instanceof SecurityAuditRuntimeError && (query.error.status === 403 || query.error.status === 404)

  useEffect(() => {
    if (!allowed) {
      const key = securityAuditKey(userId, organizationId)
      void client.cancelQueries({ queryKey: key })
      client.removeQueries({ queryKey: key })
    }
  }, [allowed, client, organizationId, userId])

  useEffect(() => () => {
    const key = securityAuditKey(userId, organizationId)
    void client.cancelQueries({ queryKey: key })
    client.removeQueries({ queryKey: key })
  }, [client, organizationId, userId])

  return {
    ...query,
    denied,
    validDates,
    coverageStartedAt: allowed && !denied ? query.data?.pages[0]?.coverage_started_at ?? null : null,
    items: allowed && !denied && validDates ? query.data?.pages.flatMap((page) => page.items) ?? [] : [],
  }
}
