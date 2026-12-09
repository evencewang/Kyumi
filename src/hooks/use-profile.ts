import { useCallback } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import {
  fetchAuthContextRuntime,
  type AuthContextWire,
} from '@/features/org-context'

export interface Profile {
  full_name: string
  avatar_url: string | null
}

export interface OrgPermissionContext {
  org_id: string
  org_name: string
  org_slug: string
  role_key: string
  permissions: string[]
  assignable_role_keys?: string[]
  guest_access_expires_at?: string | null
}

export interface ProfileAuthContext {
  profile: Profile | null
  orgMemberships: string[]
  orgPermissionContexts: OrgPermissionContext[]
  policyRegistry: unknown
}

/**
 * What the route guard gates on. `loading` until the first read settles;
 * `failed` once it failed with no account to show, and while Try again runs;
 * `ready` as soon as there is an account, even if a later refresh fails.
 */
type AccountRead = 'loading' | 'failed' | 'ready'

// A failed account read is tried once more, a second later, and then stays
// failed until Try again: an observer that mounts afterwards (the account
// menu inside a page) must not start the next read, or the guard and the
// page remount each other in a loop of reads.
const AUTH_CONTEXT_RETRY_DELAY_MS = 1000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function readProfile(value: unknown): Profile | null {
  if (!isRecord(value)) return null

  return {
    full_name: readString(value.full_name) ?? '',
    avatar_url: readString(value.avatar_url) ?? null,
  }
}

function readOrgPermissionContexts(value: unknown): OrgPermissionContext[] {
  if (!Array.isArray(value)) return []

  return value.flatMap((item) => {
    if (!isRecord(item)) return []

    const orgId = readString(item.org_id)
    const roleKey = readString(item.role_key)
    if (!orgId || !roleKey) return []

    return [{
      org_id: orgId,
      org_name: readString(item.org_name) ?? orgId,
      org_slug: readString(item.org_slug) ?? orgId,
      role_key: roleKey,
      permissions: readStringArray(item.permissions),
      assignable_role_keys: readStringArray(item.assignable_role_keys),
      guest_access_expires_at: readString(item.guest_access_expires_at) ?? null,
    }]
  })
}

// How many reads of the account have landed: the query's own count, read
// when a read lands (its time is the trigger), so a later read always counts
// higher whatever the clock says.
function landedReads(queryClient: QueryClient, userId: string | undefined, landedAt: number) {
  return landedAt ? queryClient.getQueryState(['profile', userId])?.dataUpdateCount ?? 0 : 0
}

export function useProfile() {
  const { user } = useAuth()
  const queryClient = useQueryClient()

  const query = useQuery({
    queryKey: ['profile', user?.id],
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
    retry: 1,
    retryDelay: AUTH_CONTEXT_RETRY_DELAY_MS,
    retryOnMount: false,
    queryFn: async ({ signal }): Promise<ProfileAuthContext> => {
      const data: AuthContextWire | null = await fetchAuthContextRuntime(signal)

      if (!data) {
        return {
          profile: null,
          orgMemberships: [],
          orgPermissionContexts: [],
          policyRegistry: null,
        }
      }

      const orgPermissionContexts = readOrgPermissionContexts(data.org_memberships)
      return {
        profile: readProfile(data.profile),
        orgMemberships: orgPermissionContexts.map((membership) => membership.org_id),
        orgPermissionContexts,
        policyRegistry: data.policy_registry ?? null,
      }
    },
  })

  const orgMemberships = query.data?.orgMemberships ?? []
  const orgPermissionContexts = query.data?.orgPermissionContexts ?? []
  const isInternalParticipant = orgMemberships.length > 0
  const accountRead: AccountRead = query.data !== undefined
    ? 'ready'
    : query.errorUpdateCount > 0 ? 'failed' : 'loading'
  const { refetch } = query
  const retryAccountRead = useCallback(() => { void refetch() }, [refetch])

  return {
    profile: query.data?.profile ?? null,
    isLoading: query.isLoading,
    accountRead,
    accountReadCount: landedReads(queryClient, user?.id, query.dataUpdatedAt),
    isRetryingAccountRead: accountRead === 'failed' && query.isFetching,
    retryAccountRead,
    displayName: query.data?.profile?.full_name || user?.email?.split('@')[0] || '',
    orgMemberships,
    orgPermissionContexts,
    isInternalParticipant,
    policyRegistry: query.data?.policyRegistry ?? null,
  }
}
