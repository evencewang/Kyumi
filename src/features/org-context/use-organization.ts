import { useContext } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { OrgRoleKey } from '@/types'
import { OrganizationContext } from './context'
import { fetchOrganizationMembersRuntime } from './organization-runtime-client'
import type { OrganizationMember } from './types'

export function useOrganization() {
  const value = useContext(OrganizationContext)
  if (!value) throw new Error('useOrganization must be used within an OrganizationProvider')
  return value
}

export function useOptionalOrganization() {
  return useContext(OrganizationContext)
}

export function useOrganizationMembers(orgId: string | null | undefined) {
  return useQuery({
    queryKey: ['organization-members', orgId],
    enabled: !!orgId,
    queryFn: async ({ signal }): Promise<OrganizationMember[]> => {
      const members = await fetchOrganizationMembersRuntime(orgId!, signal)
      return members.map((member) => ({
        id: String(member.id),
        userId: String(member.user_id),
        roleKey: member.role_key as OrgRoleKey,
        name: String(member.name),
        email: String(member.email ?? ''),
        avatarUrl: typeof member.avatar_url === 'string' ? member.avatar_url : null,
        joinedAt: String(member.created_at),
        availableRoleKeys: Array.isArray(member.available_role_keys)
          ? member.available_role_keys.filter((value): value is OrgRoleKey => typeof value === 'string')
          : [],
        canChangeRole: member.can_change_role === true,
        canRemove: member.can_remove === true,
        canTransferOwnership: member.can_transfer_ownership === true,
        controlReason: typeof member.control_reason === 'string' ? member.control_reason : null,
      }))
    },
  })
}
