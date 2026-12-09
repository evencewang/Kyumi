import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { OrgRoleKey } from '@/types'
import type { components } from '@/features/_shared'
import { authIdentityChanged, captureAuthIdentity } from '@/lib/auth-identity'
import {
  OrganizationRuntimeError,
  acceptOrganizationInviteRuntime,
  changeOrganizationMemberRoleRuntime,
  createOrganizationInviteRuntime,
  fetchOrganizationInvitesRuntime,
  previewOrganizationMemberRemovalRuntime,
  removeOrganizationMemberRuntime,
  resolveOrganizationInviteRuntime,
  transferOrganizationOwnershipRuntime,
  withdrawOrganizationInviteRuntime,
  type MemberRemovalPreview,
} from './organization-runtime-client'
import type { InviteLifetime } from './lib/invite-lifetime'

export interface OrgInviteListItem {
  id: string
  org_id: string
  email: string
  role_key: string
  token: string | null
  can_copy_link: boolean
  /** Pending, unexpired, and the viewer is its inviter or the owner (#123). */
  can_withdraw: boolean
  invited_by: string | null
  invited_by_name: string | null
  status: string
  created_at: string
  expires_at: string
  accepted_at: string | null
}

export interface CreatedOrgInvite extends OrgInviteListItem {
  org_name: string
  /** Whether the backend mailed the invitee (#94); false leaves the copied link. */
  email_sent: boolean
}

/** The invite resolve's answer, `invited_by_name` included (R303). */
export type ResolvedOrgInvite = components['schemas']['InviteResolutionProjection']

export interface AcceptedOrgInvite {
  invite_id: string
  org_id: string
  role_key: string
}

const inviteTokenQueryScopes = new Map<string, string>()

function inviteTokenQueryScope(token: string | undefined): string {
  if (!token) return 'none'
  const existing = inviteTokenQueryScopes.get(token)
  if (existing) return existing
  const scope = crypto.randomUUID()
  inviteTokenQueryScopes.set(token, scope)
  return scope
}

function invalidateOrgQueries(queryClient: ReturnType<typeof useQueryClient>, orgId?: string | null) {
  queryClient.invalidateQueries({ queryKey: ['profile'] })
  queryClient.invalidateQueries({ queryKey: ['projects'] })

  if (orgId) {
    queryClient.invalidateQueries({ queryKey: ['organization-members', orgId] })
    queryClient.invalidateQueries({ queryKey: ['org-invites', orgId] })
  } else {
    queryClient.invalidateQueries({ queryKey: ['organization-members'] })
    queryClient.invalidateQueries({ queryKey: ['org-invites'] })
  }
}

export function useOrgInvites(orgId: string | null | undefined) {
  return useQuery({
    queryKey: ['org-invites', orgId],
    enabled: !!orgId,
    queryFn: async ({ signal }): Promise<OrgInviteListItem[]> => {
      return await fetchOrganizationInvitesRuntime(orgId!, signal) as unknown as OrgInviteListItem[]
    },
  })
}

export function useCreateOrgInvite() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: {
      orgId: string
      email: string
      roleKey: OrgRoleKey
      expiresIn?: InviteLifetime
    }): Promise<CreatedOrgInvite> => {
      return await createOrganizationInviteRuntime({
        organizationId: input.orgId,
        email: input.email,
        roleKey: input.roleKey,
        expiresIn: input.expiresIn,
      }) as unknown as CreatedOrgInvite
    },
    onMutate: () => captureAuthIdentity(),
    onSuccess: async (invite, _variables, identity) => {
      if (authIdentityChanged(identity)) return
      const key = ['org-invites', invite.org_id] as const
      const state = queryClient.getQueryState<OrgInviteListItem[]>(key)
      if (!state) return

      if (state.data === undefined) {
        await queryClient.refetchQueries(
          { queryKey: key, exact: true },
          { cancelRefetch: false },
        )
      } else {
        await queryClient.cancelQueries({ queryKey: key, exact: true })
      }
      if (authIdentityChanged(identity)) return
      queryClient.setQueryData<OrgInviteListItem[]>(
        key,
        (current) => current
          ? [invite, ...current.filter((item) => item.id !== invite.id)]
          : current,
      )
    },
  })
}

/**
 * Withdraw a pending invite (#123). The list keeps the answered row, now
 * revoked, until it is read again; Settings leaves revoked invites out.
 */
export function useWithdrawOrgInvite(orgId: string | null | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (inviteId: string): Promise<OrgInviteListItem> => {
      if (!orgId) throw new Error('No active organization.')
      return await withdrawOrganizationInviteRuntime({
        organizationId: orgId,
        inviteId,
      }) as unknown as OrgInviteListItem
    },
    onMutate: () => captureAuthIdentity(),
    onSuccess: async (withdrawn, _inviteId, identity) => {
      if (authIdentityChanged(identity)) return
      const key = ['org-invites', orgId] as const
      await queryClient.cancelQueries({ queryKey: key, exact: true })
      queryClient.setQueryData<OrgInviteListItem[]>(
        key,
        (current) => current?.map((item) => (item.id === withdrawn.id ? withdrawn : item)),
      )
      void queryClient.invalidateQueries({ queryKey: key, exact: true })
    },
  })
}

export function useResolveOrgInvite(token: string | undefined) {
  return useQuery({
    queryKey: ['org-invites', 'resolve', inviteTokenQueryScope(token)],
    enabled: !!token,
    queryFn: async ({ signal }): Promise<ResolvedOrgInvite | null> => {
      return await resolveOrganizationInviteRuntime(token!, signal) as unknown as ResolvedOrgInvite | null
    },
  })
}

export function useAcceptOrgInvite() {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (token: string): Promise<AcceptedOrgInvite> => {
      return await acceptOrganizationInviteRuntime(token) as unknown as AcceptedOrgInvite
    },
    onSuccess: (result) => {
      inviteTokenQueryScopes.clear()
      invalidateOrgQueries(queryClient, result.org_id)
      queryClient.invalidateQueries({ queryKey: ['org-invites', 'resolve'] })
    },
  })
}

/**
 * What removing a person takes (20-uprev F9): read afresh each time the
 * owner's confirm opens, and kept nowhere once it closes.
 */
export function useMemberRemovalPreview(orgId: string | null | undefined, userId: string | null | undefined) {
  return useQuery({
    queryKey: ['organization-member-removal-preview', orgId, userId],
    enabled: !!orgId && !!userId,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }): Promise<MemberRemovalPreview> => previewOrganizationMemberRemovalRuntime(
      { organizationId: orgId!, userId: userId! },
      signal,
    ),
  })
}

export function useRemoveOrgMember(orgId: string | null | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (targetUserId: string) => {
      if (!orgId) throw new Error('Choose an organization before removing members.')
      try {
        await removeOrganizationMemberRuntime({ organizationId: orgId, userId: targetUserId })
      } catch (error) {
        // A second removal answers 404 (contract §4.7): after an answer that
        // was lost, the person is already gone, so it reads as done.
        if (error instanceof OrganizationRuntimeError && error.status === 404) return
        throw error
      }
    },
    onSuccess: () => {
      invalidateOrgQueries(queryClient, orgId)
    },
  })
}

export function useTransferOrgOwnership(orgId: string | null | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (targetUserId: string) => {
      if (!orgId) throw new Error('Choose an organization before transferring ownership.')
      return transferOrganizationOwnershipRuntime({
        organizationId: orgId,
        userId: targetUserId,
      })
    },
    onSuccess: () => {
      invalidateOrgQueries(queryClient, orgId)
    },
  })
}

export function useChangeOrgMemberRole(orgId: string | null | undefined) {
  const queryClient = useQueryClient()

  return useMutation({
    mutationFn: async (input: { userId: string; roleKey: OrgRoleKey }) => {
      if (!orgId) throw new Error('Choose an organization before changing roles.')
      return changeOrganizationMemberRoleRuntime({ organizationId: orgId, ...input })
    },
    onMutate: () => captureAuthIdentity(),
    onSuccess: (_result, _input, identity) => {
      if (authIdentityChanged(identity)) return
      invalidateOrgQueries(queryClient, orgId)
    },
  })
}
