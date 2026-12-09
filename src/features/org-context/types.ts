import type { OrgRoleKey } from '@/types'

/**
 * An account with no organisation never reaches a page that reads the state
 * (the guard sends it to the organisation step), so it reads as loading until
 * its organisation lands.
 */
export type OrganizationContextState =
  | 'signed_out'
  | 'loading'
  | 'member'

export interface OrganizationMembership {
  id: string
  name: string
  slug: string
  roleKey: OrgRoleKey | null
  permissions: string[]
  assignableRoleKeys: string[]
  guestAccessExpiresAt?: string | null
}

export interface OrganizationMember {
  id: string
  userId: string
  roleKey: OrgRoleKey
  name: string
  email: string
  avatarUrl: string | null
  joinedAt: string
  availableRoleKeys: OrgRoleKey[]
  canChangeRole: boolean
  canRemove: boolean
  canTransferOwnership: boolean
  controlReason: string | null
}

export interface OrganizationContextValue {
  state: OrganizationContextState
  memberships: OrganizationMembership[]
  activeOrganization: OrganizationMembership | null
  activeOrganizationId: string | null
  hasMultipleOrganizations: boolean
  staleActiveOrganizationId: string | null
  /** The account read has landed or failed, or no one is signed in: the memberships, and so the
   * active organization, will not change without a new read or a choice. */
  membershipsSettled: boolean
  policyRegistry: import('./lib/policy-projection').PolicyRegistryPresentation | null
  canCreateProjectsInActiveContext: boolean
  hasPermission: (permission: string) => boolean
  setActiveOrganizationId: (orgId: string) => void
  clearActiveOrganizationSelection: () => void
  /** Reads the account again: its organisations, or null when the read failed. */
  rereadAccount: () => Promise<OrganizationMembership[] | null>
  /** An accepted invite's organisation made the active one, from a fresh account read. */
  joinOrganization: (joined: { id: string; name: string; slug: string; roleKey: OrgRoleKey }) => Promise<void>
  /** One operation id per name, so a retry of a lost create is the same command. */
  bootstrapOrganization: (input: { name: string; operationId: string }) => Promise<OrganizationMembership>
  isBootstrappingOrganization: boolean
}
