import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import { useProfile, type ProfileAuthContext } from '@/hooks/use-profile'
import type { OrgRoleKey } from '@/types'
import {
  readSavedActiveOrgId,
  removeSavedActiveOrgId,
  publishActiveOrganizationSelection,
  writeSavedActiveOrgId,
} from '@/features/_shared'
import { OrganizationContext } from './context'
import type { OrganizationMembership, OrganizationContextValue } from './types'
import { bootstrapOrganizationRuntime } from './organization-runtime-client'
import { readPolicyRegistryPresentation } from './lib/policy-projection'

interface ActiveOrganizationSelection {
  userId: string
  orgId: string | null
}

// An organisation just created or joined counts at once (R300), so the guard
// never sends the person back to the organisation step; the next account read
// replaces it with the backend's membership, or proves it gone, and clears it.
// Stamped with the count of reads landed so far, never with a clock.
interface PendingOrganization {
  userId: string
  membership: OrganizationMembership
  accountReadCount: number
}

interface PublishedTenantContext {
  userId: string | null
  orgId: string | null
}

function normalizeMemberships(profileMemberships: ProfileAuthContext['orgPermissionContexts']): OrganizationMembership[] {
  return profileMemberships.map((membership) => ({
    id: membership.org_id,
    name: membership.org_name,
    slug: membership.org_slug,
    roleKey: membership.role_key as OrgRoleKey,
    permissions: membership.permissions,
    assignableRoleKeys: membership.assignable_role_keys ?? [],
    guestAccessExpiresAt: membership.guest_access_expires_at ?? null,
  }))
}

function pendingBootstrapMembership(org: { id: string; name: string; slug: string }): OrganizationMembership {
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    roleKey: 'org.owner',
    permissions: [],
    assignableRoleKeys: [],
  }
}

export function OrganizationProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const currentUserId = user?.id ?? null
  const profile = useProfile()
  const policyRegistry = useMemo(
    () => readPolicyRegistryPresentation(profile.policyRegistry),
    [profile.policyRegistry],
  )
  const profileMemberships = useMemo(
    () => normalizeMemberships(profile.orgPermissionContexts),
    [profile.orgPermissionContexts],
  )
  const [activeOrgSelection, setActiveOrgSelection] = useState<ActiveOrganizationSelection | null>(null)
  const [pendingOrganization, setPendingOrganization] = useState<PendingOrganization | null>(null)

  const guestExpiry = profileMemberships.reduce<number | null>((earliest, membership) => {
    if (!membership.guestAccessExpiresAt) return earliest
    const expiry = Date.parse(membership.guestAccessExpiresAt)
    return Number.isFinite(expiry) && (earliest === null || expiry < earliest) ? expiry : earliest
  }, null)
  useEffect(() => {
    if (!currentUserId || guestExpiry === null) return
    const timer = window.setTimeout(() => {
      void queryClient.invalidateQueries({ queryKey: ['profile', currentUserId] })
    }, Math.min(Math.max(guestExpiry - Date.now() + 25, 0), 2_147_000_000))
    return () => window.clearTimeout(timer)
  }, [currentUserId, guestExpiry, profile.accountReadCount, queryClient])

  // A later read confirms or replaces the remembered organisation, and another
  // person never inherits it: either way it goes.
  if (pendingOrganization && (
    pendingOrganization.userId !== currentUserId
    || profile.accountReadCount > pendingOrganization.accountReadCount
  )) {
    setPendingOrganization(null)
  }

  const memberships = useMemo(() => {
    const available = profileMemberships
    if (!pendingOrganization || pendingOrganization.userId !== currentUserId) return available
    if (available.some((membership) => membership.id === pendingOrganization.membership.id)) {
      return available
    }
    return [pendingOrganization.membership, ...available]
  }, [currentUserId, pendingOrganization, profileMemberships])

  const savedOrgId = useMemo(() => {
    if (!currentUserId) return null
    if (activeOrgSelection?.userId === currentUserId) return activeOrgSelection.orgId
    return readSavedActiveOrgId(currentUserId)
  }, [activeOrgSelection, currentUserId])

  const activeOrganization = useMemo(() => {
    if (memberships.length === 0) return null
    return memberships.find((membership) => membership.id === savedOrgId) ?? memberships[0]
  }, [memberships, savedOrgId])

  // Dispatch metadata is updated before descendants can start tenant queries.
  publishActiveOrganizationSelection(currentUserId, activeOrganization?.id ?? null)

  const publishedTenantContextRef = useRef<PublishedTenantContext | null>(null)
  useLayoutEffect(() => {
    const nextContext = {
      userId: currentUserId,
      orgId: activeOrganization?.id ?? null,
    }
    const previousContext = publishedTenantContextRef.current
    publishedTenantContextRef.current = nextContext

    if (!previousContext || (
      previousContext.userId === nextContext.userId
      && previousContext.orgId === nextContext.orgId
    )) return

    // Capability-scoped reads do not depend on the selected organization. Keep
    // their active observers alive when membership loads or an org is switched,
    // but never preserve their data across a change of signed-in identity.
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== 'profile'
        && !(previousContext.userId === nextContext.userId && query.meta?.organizationIndependent === true),
    })
  }, [activeOrganization?.id, currentUserId, queryClient])

  const savedOrgStillAvailable = savedOrgId
    ? memberships.some((membership) => membership.id === savedOrgId)
    : false
  // A failed account read looks like no memberships; it proves nothing about
  // the saved organisation, so a person in two orgs keeps their choice.
  const accountReadFailed = profile.accountRead === 'failed'
  const staleActiveOrganizationId = !profile.isLoading && !accountReadFailed && savedOrgId && !savedOrgStillAvailable
    ? savedOrgId
    : null

  useEffect(() => {
    if (!currentUserId || profile.isLoading || accountReadFailed) return

    if (memberships.length === 0) {
      removeSavedActiveOrgId(currentUserId)
      return
    }

    if (activeOrganization && savedOrgId !== activeOrganization.id) {
      writeSavedActiveOrgId(currentUserId, activeOrganization.id)
    }
  }, [
    accountReadFailed,
    activeOrganization,
    currentUserId,
    memberships.length,
    profile.isLoading,
    savedOrgId,
    savedOrgStillAvailable,
  ])

  const setActiveOrganizationId = useCallback((orgId: string) => {
    if (!currentUserId) return
    if (!memberships.some((membership) => membership.id === orgId)) return
    writeSavedActiveOrgId(currentUserId, orgId)
    setActiveOrgSelection({ userId: currentUserId, orgId })
  }, [currentUserId, memberships])

  const clearActiveOrganizationSelection = useCallback(() => {
    if (currentUserId) removeSavedActiveOrgId(currentUserId)
    setActiveOrgSelection(currentUserId ? { userId: currentUserId, orgId: null } : null)
    queryClient.invalidateQueries({ queryKey: ['profile'] })
  }, [currentUserId, queryClient])

  // Stamped with the reads landed by now, so only a later one replaces it.
  const rememberPendingOrganization = useCallback((membership: OrganizationMembership) => {
    if (!currentUserId) return
    const accountReadCount = queryClient.getQueryState(['profile', currentUserId])?.dataUpdateCount ?? 0
    setPendingOrganization({ userId: currentUserId, membership, accountReadCount })
  }, [currentUserId, queryClient])

  const selectOrganization = useCallback((orgId: string) => {
    if (!currentUserId) return
    writeSavedActiveOrgId(currentUserId, orgId)
    setActiveOrgSelection({ userId: currentUserId, orgId })
  }, [currentUserId])

  // Reads the account again and answers its organisations, or null when the
  // read failed and proves nothing.
  const rereadAccount = useCallback(async (): Promise<OrganizationMembership[] | null> => {
    if (!currentUserId) return null
    const key = ['profile', currentUserId]
    // Refetch alone reuses a pending first read when there is no cached data.
    // After a grant changes, start a new read instead of accepting that older snapshot.
    await queryClient.cancelQueries({ queryKey: key, exact: true })
    const before = queryClient.getQueryState(key)?.dataUpdateCount ?? 0
    await queryClient.refetchQueries({ queryKey: key, exact: true })
    const state = queryClient.getQueryState<ProfileAuthContext>(key)
    if (!state?.data || state.dataUpdateCount === before) return null
    return normalizeMemberships(state.data.orgPermissionContexts)
  }, [currentUserId, queryClient])

  // After Accept invite: the account read names the organisation with its
  // permissions, and it becomes the active one. A read that lags counts the
  // organisation with its role's permissions from the policy registry.
  const joinOrganization = useCallback(async (joined: {
    id: string
    name: string
    slug: string
    roleKey: OrgRoleKey
  }) => {
    const read = await rereadAccount()
    if (!read?.some((membership) => membership.id === joined.id)) {
      const role = policyRegistry?.organizationRoleOptions.find((option) => option.key === joined.roleKey)
      rememberPendingOrganization({
        ...joined,
        permissions: role?.capabilityKeys ?? [],
        assignableRoleKeys: [],
      })
    }
    selectOrganization(joined.id)
  }, [policyRegistry, rememberPendingOrganization, rereadAccount, selectOrganization])

  const bootstrapMutation = useMutation({
    mutationFn: async (input: { name: string; operationId: string }): Promise<OrganizationMembership> => {
      const data = await bootstrapOrganizationRuntime({
        name: input.name.trim(),
        operationId: input.operationId,
      })
      const memberships = await rereadAccount()
      return memberships?.find((membership) => membership.id === String(data.id)) ?? pendingBootstrapMembership({
        id: String(data.id),
        name: String(data.name),
        slug: String(data.slug),
      })
    },
    onSuccess: (membership) => {
      selectOrganization(membership.id)
      rememberPendingOrganization(membership)
    },
  })

  const hasPermission = useCallback(
    (permission: string) => activeOrganization?.permissions.includes(permission) ?? false,
    [activeOrganization],
  )

  const state = !user ? 'signed_out' : activeOrganization ? 'member' : 'loading'
  // The account read has landed or failed, or no one is signed in: the active organization is as
  // known as it will get, so a load's first page view can carry it (refine-product-analytics D2).
  const membershipsSettled = !currentUserId || profile.accountRead !== 'loading'

  const value = useMemo<OrganizationContextValue>(() => ({
    state,
    memberships,
    activeOrganization,
    activeOrganizationId: activeOrganization?.id ?? null,
    hasMultipleOrganizations: memberships.length > 1,
    staleActiveOrganizationId,
    membershipsSettled,
    policyRegistry,
    canCreateProjectsInActiveContext: hasPermission('project.create'),
    hasPermission,
    setActiveOrganizationId,
    clearActiveOrganizationSelection,
    rereadAccount,
    joinOrganization,
    bootstrapOrganization: bootstrapMutation.mutateAsync,
    isBootstrappingOrganization: bootstrapMutation.isPending,
  }), [
    activeOrganization,
    bootstrapMutation.isPending,
    bootstrapMutation.mutateAsync,
    clearActiveOrganizationSelection,
    hasPermission,
    joinOrganization,
    memberships,
    membershipsSettled,
    policyRegistry,
    rereadAccount,
    setActiveOrganizationId,
    staleActiveOrganizationId,
    state,
  ])

  return (
    <OrganizationContext.Provider value={value}>
      {children}
    </OrganizationContext.Provider>
  )
}
