import { useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Bell, Building2, Check, Copy, Crown, ExternalLink, KeyRound, Loader2, Mail, Palette, Search, ShieldCheck, Undo2, UserMinus, Users } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { KyumiField, KyumiInput } from '@/components/ui/kyumi-forms'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs'
import { useAuth } from '@/hooks/use-auth'
import { useConfirm } from '@/hooks/use-confirm'
import { useFieldLines } from '@/hooks/use-field-lines'
import {
  DEFAULT_INVITE_LIFETIME,
  InviteLifetimeField,
  OrganizationRuntimeError,
  readInviteLifetime,
  useChangeOrgMemberRole,
  useCreateOrgInvite,
  memberRemovalLine,
  useMemberRemovalPreview,
  useOrgInvites,
  useOrganization,
  useOrganizationMembers,
  useRemoveOrgMember,
  useTransferOrgOwnership,
  useWithdrawOrgInvite,
  type InviteLifetimeUnit,
} from '@/features/org-context'
import { avatarColorFor, initialsFor, roleLabelFor } from '@/lib/author-utils'
import type { OrgRoleKey } from '@/types'
import { ApiKeysSettings } from '@/features/api-keys'
import { AppearanceSettings } from '@/features/appearance'
import { NotificationsSettings } from '@/features/notifications'
import { SecurityAuditSettings } from '@/features/security-audit'

type SettingsTab = 'organization' | 'members' | 'api-keys' | 'audit-log' | 'notifications' | 'appearance'

const settingsSections: Array<{ value: SettingsTab; label: string; icon: LucideIcon }> = [
  { value: 'organization', label: 'Organization', icon: Building2 },
  { value: 'members', label: 'Members', icon: Users },
  { value: 'api-keys', label: 'API keys', icon: KeyRound },
  { value: 'audit-log', label: 'Audit log', icon: ShieldCheck },
  { value: 'notifications', label: 'Notifications', icon: Bell },
  { value: 'appearance', label: 'Appearance', icon: Palette },
]

function isSettingsTab(value: string | null): value is SettingsTab {
  return value === 'organization' || value === 'members' || value === 'api-keys'
    || value === 'audit-log' || value === 'notifications' || value === 'appearance'
}

// function PermissionPill({ permission }: { permission: string }) {
//   return (
//     <span className="rounded-full border border-primary bg-accent px-2 py-0.5 text-[11px] font-medium text-primary">
//       {permission}
//     </span>
//   )
// }

function RolePill({ roleKey, label, testId }: { roleKey: OrgRoleKey; label?: string; testId?: string }) {
  const owner = roleKey === 'org.owner'
  return (
    <span
      data-testid={testId}
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
        owner ? 'bg-kyumi-warning-bg text-kyumi-warning-text' : 'bg-kyumi-teal-light text-kyumi-teal dark:text-foreground',
      )}
    >
      {owner && <Crown className="h-3 w-3" aria-hidden="true" />}
      {label ?? roleLabel(roleKey)}
    </span>
  )
}

function roleLabel(roleKey: OrgRoleKey | string | null | undefined) {
  return roleKey ? (roleLabelFor(null, roleKey as OrgRoleKey) ?? roleKey) : 'Refreshing from database'
}

function isValidEmail(value: string) {
  return /\S+@\S+\.\S+/.test(value)
}

function orgInviteUrl(token: string) {
  return `${window.location.origin}/org/invite/${token}`
}

// "Jamie Tan" reads "Jamie T", as people are named across the app.
function shortMemberName(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length < 2) return parts[0] ?? name
  return `${parts[0]} ${parts.at(-1)![0]!.toUpperCase()}`
}

export function SettingsPage() {
  const { user } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedTab = searchParams.get('tab')
  const {
    activeOrganization,
    activeOrganizationId,
    hasPermission,
    policyRegistry,
  } = useOrganization()
  const canInvite = hasPermission('org.members.invite')
  const canRemoveMembers = hasPermission('org.members.remove')
  const canChangeMemberRoles = hasPermission('org.members.manage')
  const canTransferOrganization = hasPermission('org.ownership.transfer')
  // Current API-key capability determines whether this section is available.
  const canUseApiKeys = hasPermission('org.api_keys.create')
  const canReadMembers = hasPermission('org.members.read')
  const canReadAudit = hasPermission('org.audit.read')
  const visibleSections = settingsSections.filter((item) => (item.value !== 'api-keys' || canUseApiKeys) && (item.value !== 'members' || canReadMembers) && (item.value !== 'audit-log' || canReadAudit))
  const activeTab: SettingsTab = isSettingsTab(requestedTab) && visibleSections.some((item) => item.value === requestedTab)
    ? requestedTab
    : 'organization'
  const membersTabOrganizationId = canReadMembers && activeTab === 'members' ? activeOrganizationId : null
  const { data: members = [], isLoading: membersLoading, error: membersError } = useOrganizationMembers(membersTabOrganizationId)
  const { data: invites = [], isLoading: invitesLoading, error: invitesError } = useOrgInvites(
    canInvite ? membersTabOrganizationId : null,
  )
  const createInvite = useCreateOrgInvite()
  const withdrawInvite = useWithdrawOrgInvite(activeOrganizationId)
  const removeMember = useRemoveOrgMember(activeOrganizationId)
  const changeMemberRole = useChangeOrgMemberRole(activeOrganizationId)
  const transferOwnership = useTransferOrgOwnership(activeOrganizationId)
  const confirm = useConfirm()
  const [memberSearch, setMemberSearch] = useState('')
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRoleSelection, setInviteRoleSelection] = useState<{ orgId: string; roleKey: string } | null>(null)
  const roleOptions = policyRegistry?.organizationRoleOptions ?? []
  const presentedRoleLabel = (key: string | null | undefined) => roleOptions.find((option) => option.key === key)?.label ?? roleLabel(key)
  const inviteRoles = roleOptions.filter((option) => option.assignmentRule !== 'grant_only'
    && activeOrganization?.assignableRoleKeys.includes(option.key))
  const selectedInviteRole = inviteRoleSelection?.orgId === activeOrganizationId
    && inviteRoles.some((option) => option.key === inviteRoleSelection.roleKey) ? inviteRoleSelection.roleKey
      : inviteRoles.find((option) => option.key === 'org.user')?.key ?? inviteRoles[0]?.key
  // How long the next invite's link lasts (#126); kept between invites.
  const [inviteLifetimeValue, setInviteLifetimeValue] = useState(String(DEFAULT_INVITE_LIFETIME.value))
  const [inviteLifetimeUnit, setInviteLifetimeUnit] = useState<InviteLifetimeUnit>(DEFAULT_INVITE_LIFETIME.unit)
  // The invite's lines show as the field family's G4A: a problem on leaving
  // its field or on Invite (an empty email only on Invite); each goes the
  // moment its field is valid.
  const inviteFormRef = useRef<HTMLDivElement>(null)
  const inviteEmailKey = inviteEmail.trim().toLowerCase()
  const inviteLines = useFieldLines(
    {
      email: isValidEmail(inviteEmailKey) ? null : 'Enter a valid email address.',
      lifetime: readInviteLifetime(inviteLifetimeValue, inviteLifetimeUnit).problem,
    },
    { email: !inviteEmailKey },
  )
  const [removeTarget, setRemoveTarget] = useState<{ orgId: string | null; userId: string; name: string } | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const canRemoveTarget = Boolean(removeTarget && removeTarget.orgId === activeOrganizationId && canRemoveMembers
    && members.some((member) => member.userId === removeTarget.userId && member.canRemove))
  if (removeTarget && !canRemoveTarget) setRemoveTarget(null)
  // What removing the person takes, read as the confirm opens (20-uprev F9).
  const removalPreview = useMemberRemovalPreview(activeOrganizationId, canRemoveTarget ? removeTarget?.userId : undefined)
  const [copiedField, setCopiedField] = useState<'slug' | 'id' | null>(null)
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null)
  const inviteDeepLink = activeTab === 'members' && searchParams.get('invite') === '1'

  const handleTabChange = (value: unknown) => {
    if (typeof value !== 'string' || !isSettingsTab(value)) return

    const nextParams = new URLSearchParams(searchParams)
    if (value === 'organization') {
      nextParams.delete('tab')
    } else {
      nextParams.set('tab', value)
    }
    if (value !== 'members') {
      nextParams.delete('invite')
    }
    setSearchParams(nextParams, { replace: true })
  }

  const filteredMembers = useMemo(() => {
    const query = memberSearch.trim().toLowerCase()
    if (!query) return members
    return members.filter((member) => [
      member.name,
      member.email,
      roleLabel(member.roleKey),
    ].some((value) => value.toLowerCase().includes(query)))
  }, [memberSearch, members])

  // A withdrawn invite leaves the list (#123); accepted ones stay as before.
  const pendingInvites = useMemo(() => invites.filter((invite) => invite.status !== 'revoked'), [invites])

  const copySupportValue = async (field: 'slug' | 'id', value: string) => {
    await navigator.clipboard.writeText(value)
    setCopiedField(field)
    toast.success(field === 'slug' ? 'Organization slug copied' : 'Organization ID copied')
    setTimeout(() => setCopiedField(null), 1600)
  }

  const copyInviteLink = async (inviteId: string, token: string | null | undefined) => {
    if (!token) return
    await navigator.clipboard.writeText(orgInviteUrl(token))
    setCopiedInviteId(inviteId)
    toast.success('Organization invite link copied')
    setTimeout(() => setCopiedInviteId(null), 1600)
  }

  const handleCreateInvite = async () => {
    if (!canInvite || !activeOrganizationId || !selectedInviteRole) return
    const normalizedEmail = inviteEmailKey
    // Invite shows every problem and focuses the first.
    if (inviteFormRef.current && inviteLines.showAll(inviteFormRef.current)) return
    const lifetime = readInviteLifetime(inviteLifetimeValue, inviteLifetimeUnit)
    if (lifetime.lifetime === null) return

    try {
      const createdInvite = await createInvite.mutateAsync({
        orgId: activeOrganizationId,
        email: normalizedEmail,
        roleKey: selectedInviteRole,
        expiresIn: lifetime.lifetime,
      })
      setInviteEmail('')
      if (createdInvite.email_sent) {
        toast.success(`Invite sent to ${createdInvite.email}`)
      } else {
        toast.warning(
          `Invite created for ${createdInvite.email}, but the email could not be sent. Copy the link below to share it.`,
        )
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create organization invite.')
    }
  }

  const handleChangeMemberRole = async (userId: string, roleKey: string) => {
    const member = members.find((item) => item.userId === userId)
    if (!canChangeMemberRoles || !member?.canChangeRole || !member.availableRoleKeys.includes(roleKey) || member.roleKey === roleKey) return
    try {
      await changeMemberRole.mutateAsync({ userId, roleKey })
      toast.success('Role updated')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not change this role.')
    }
  }

  const handleWithdrawInvite = async (invite: { id: string; email: string }) => {
    const confirmed = await confirm({
      variant: 'destructive',
      title: `Withdraw the invite for ${invite.email}?`,
      description: 'Its link stops working. You can invite them again later.',
      confirmLabel: 'Withdraw',
    })
    if (!confirmed) return

    try {
      await withdrawInvite.mutateAsync(invite.id)
      toast.success(`Invite for ${invite.email} withdrawn`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not withdraw the invite.')
    }
  }

  const handleRemoveMember = async () => {
    if (!removeTarget || !canRemoveTarget) return
    setRemoveError(null)
    try {
      await removeMember.mutateAsync(removeTarget.userId)
      toast.success('Member removed')
    } catch (err) {
      // The org moved under the confirm, or its counts did (contract §6):
      // its line, and the counts read again before Remove is live.
      const code = err instanceof OrganizationRuntimeError ? err.code : null
      if (code === 'REMOVAL_STATE_CONFLICT' || code === 'stale_target') {
        setRemoveError('The org changed. Try again.')
        void removalPreview.refetch()
      } else {
        setRemoveError(`Couldn’t remove ${removeTarget.name}. Try again.`)
      }
      throw err
    }
  }
  // The confirm reads the counts it will act on (G4 fix 12, 13): a line while
  // they read, the sentence once they land ("Nothing else goes." when none),
  // and Remove live only on counts read afresh. A failed read says so beside
  // a Retry and wins over an older refusal's line.
  const removalName = removeTarget?.name ?? ''
  const countsFresh = Boolean(removalPreview.data) && !removalPreview.isFetching && !removalPreview.isError
  const removalDescription = removalPreview.isFetching || (!removalPreview.data && !removalPreview.isError)
    ? `Checking what goes with ${removalName}…`
    : countsFresh && removalPreview.data ? memberRemovalLine(removalPreview.data) : undefined
  const removalReadFailed = removalPreview.isError && !removalPreview.isFetching

  const handleTransferOwnership = async (targetUserId: string, label: string) => {
    const confirmed = await confirm({
      title: `Transfer ownership of the org to ${label}?`,
      confirmLabel: 'Transfer',
    })
    if (!confirmed) return

    try {
      await transferOwnership.mutateAsync(targetUserId)
      toast.success('Ownership transferred')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not transfer ownership.')
    }
  }

  return (
    <div className="min-h-screen bg-background font-sans">
      <main className="overflow-auto p-4 sm:p-6 lg:p-8">
        <div className="mx-auto max-w-6xl">
          <div className="mb-6">
            <h1 className="text-2xl font-medium text-foreground">
              Organization settings
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Manage organization membership, invites, API keys, and the role context available to your account.
            </p>
          </div>

          {activeOrganization ? (
            <Tabs
              value={activeTab}
              onValueChange={handleTabChange}
              orientation="vertical"
              className="grid gap-6 lg:grid-cols-[224px_minmax(0,1fr)]"
            >
              <aside className="shrink-0">
                <TabsList
                  aria-label="Settings sections"
                  className="flex-col gap-1 rounded-xl border border-border bg-background p-1 lg:border-0 lg:p-0"
                >
                  {visibleSections.map((item) => {
                    const Icon = item.icon
                    return (
                      <TabsTab
                        key={item.value}
                        value={item.value}
                        className="flex h-9 w-full shrink-0 items-center justify-start gap-2.5 rounded-lg px-3 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[active]:bg-accent data-[active]:text-primary"
                      >
                        <Icon className="h-4 w-4" />
                        <span className="min-w-0 whitespace-nowrap">{item.label}</span>
                      </TabsTab>
                    )
                  })}
                </TabsList>
              </aside>

              <div className="min-w-0">
                <TabsPanel value="organization" className="space-y-6">
                  <Card className="border border-border shadow-sm">
                    <CardHeader>
                      <CardTitle className="text-base font-medium text-foreground">
                        Organization profile
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="grid gap-4 md:grid-cols-2">
                        <ProfileField label="Organization name" value={activeOrganization.name} />
                        <ProfileField label="Your role" value={presentedRoleLabel(activeOrganization.roleKey)} />
                        <CopyableProfileField
                          label="Slug"
                          value={activeOrganization.slug}
                          copied={copiedField === 'slug'}
                          onCopy={() => void copySupportValue('slug', activeOrganization.slug)}
                        />
                        <CopyableProfileField
                          label="Organization ID"
                          value={activeOrganization.id}
                          copied={copiedField === 'id'}
                          onCopy={() => void copySupportValue('id', activeOrganization.id)}
                        />
                      </div>
                    </CardContent>
                  </Card>

                  {/* <Card className="border border-border shadow-sm">
                    <CardHeader>
                      <CardTitle className="text-base font-medium text-foreground">
                        Active permissions
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {activeOrganization.permissions.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {activeOrganization.permissions.map((permission) => (
                            <PermissionPill key={permission} permission={permission} />
                          ))}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          No organization permissions are currently exposed for this role.
                        </p>
                      )}
                    </CardContent>
                  </Card> */}
                </TabsPanel>

                <TabsPanel value="members" className="space-y-6">
                  <div className={cn('grid items-start gap-6', canInvite && 'xl:grid-cols-[minmax(0,1fr)_360px]')}>
                    <Card className="border border-border shadow-sm">
                      <CardHeader>
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <CardTitle className="text-base font-medium text-foreground">
                            Members
                          </CardTitle>
                          <div className="relative w-full sm:w-72">
                            <Search className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-muted-foreground" />
                            <KyumiInput
                              value={memberSearch}
                              onChange={(event) => setMemberSearch(event.target.value)}
                              placeholder="Search members"
                              className="pl-8!"
                              aria-label="Search organization members"
                            />
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent>
                        {membersLoading ? (
                          <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Loading members...
                          </p>
                        ) : membersError ? (
                          <p className="text-sm text-kyumi-critical-text">
                            Could not load organization members.
                          </p>
                        ) : filteredMembers.length === 0 ? (
                          <p className="text-sm text-muted-foreground">
                            No organization members match this search.
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {filteredMembers.map((member) => {
                              const avatarName = member.name || member.email
                              const isSelf = member.userId === user?.id
                              const canTransfer = canTransferOrganization && member.canTransferOwnership
                              const canRemove = canRemoveMembers && member.canRemove
                              const availableRoles = roleOptions.filter((option) => member.availableRoleKeys.includes(option.key)
                                && option.assignmentRule !== 'grant_only')
                              const canChangeRole = canChangeMemberRoles && member.canChangeRole && availableRoles.length > 0
                              const rowBusy = removeMember.isPending || transferOwnership.isPending || changeMemberRole.isPending
                              const memberLabel = member.name || member.email || 'this member'

                              return (
                                <div key={member.id} className="rounded-xl border border-border bg-background p-4">
                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                                    <div className="flex min-w-[min(100%,22rem)] flex-1 items-center gap-3">
                                      <div
                                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-medium text-white"
                                        style={{ backgroundColor: avatarColorFor(avatarName) }}
                                      >
                                        {initialsFor(avatarName)}
                                      </div>
                                      <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                          <span className="break-words text-sm font-medium text-foreground">
                                            {member.name}
                                          </span>
                                          {isSelf && <span className="text-xs text-muted-foreground">You</span>}
                                          <RolePill roleKey={member.roleKey} label={presentedRoleLabel(member.roleKey)} testId={`member-role-pill-${member.id}`} />
                                        </div>
                                        <p className="break-all text-[13px] text-muted-foreground">
                                          {member.email || 'Email unavailable'}
                                        </p>
                                      </div>
                                    </div>

                                    {(canTransfer || canRemove || canChangeRole) && (
                                      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                                        {canChangeRole && <select
                                          aria-label={`Role for ${memberLabel}`}
                                          className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                                          disabled={rowBusy}
                                          value={member.roleKey}
                                          onChange={(event) => { void handleChangeMemberRole(member.userId, event.target.value) }}
                                        >
                                          {!availableRoles.some((option) => option.key === member.roleKey) ? <option value={member.roleKey}>{presentedRoleLabel(member.roleKey)}</option> : null}
                                          {availableRoles.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                                        </select>}
                                        {canTransfer && (
                                          <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={rowBusy}
                                            onClick={() => void handleTransferOwnership(member.userId, shortMemberName(memberLabel))}
                                            className="h-8 gap-1.5 text-xs"
                                          >
                                            <Crown className="h-3.5 w-3.5" />
                                            Transfer
                                          </Button>
                                        )}
                                        {canRemove && (
                                          <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={rowBusy}
                                            onClick={() => {
                                              setRemoveError(null)
                                              // The confirm names the person as their row does.
                                              setRemoveTarget({ orgId: activeOrganizationId, userId: member.userId, name: memberLabel })
                                            }}
                                            className="h-8 gap-1.5 text-xs text-kyumi-critical-text"
                                          >
                                            <UserMinus className="h-3.5 w-3.5" />
                                            Remove
                                          </Button>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </CardContent>
                    </Card>

                    {canInvite && (
                      <div className="space-y-6">
                        <Card
                          id="organization-invite"
                          className={cn(
                            'border border-border shadow-sm',
                            inviteDeepLink && 'ring-2 ring-ring/30',
                          )}
                        >
                          <CardHeader>
                            <CardTitle className="text-base font-medium text-foreground">
                              Organization invite
                            </CardTitle>
                          </CardHeader>
                          <CardContent>
                            <div className="flex flex-col gap-4" ref={inviteFormRef}>
                              <KyumiField
                                aria-label="Invite email"
                                autoComplete="off"
                                error={inviteLines.line('email') ?? undefined}
                                label="Email"
                                onBlur={inviteLines.leave('email')}
                                type="email"
                                value={inviteEmail}
                                onChange={(event) => setInviteEmail(event.target.value)}
                              />
                              <InviteLifetimeField
                                disabled={createInvite.isPending}
                                error={inviteLines.line('lifetime')}
                                onBlur={inviteLines.leave('lifetime')}
                                onUnitChange={setInviteLifetimeUnit}
                                onValueChange={setInviteLifetimeValue}
                                unit={inviteLifetimeUnit}
                                value={inviteLifetimeValue}
                              />
                              <label className="space-y-1 text-sm">Role
                                <select aria-label="Invite role" className="mt-1 block h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                                  disabled={createInvite.isPending || !inviteRoles.length} value={selectedInviteRole ?? ''}
                                  onChange={(event) => { if (activeOrganizationId) setInviteRoleSelection({ orgId: activeOrganizationId, roleKey: event.target.value }) }}>
                                  {!inviteRoles.length ? <option value="">Roles unavailable</option> : null}
                                  {inviteRoles.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
                                </select>
                              </label>
                              <Button
                                onClick={() => void handleCreateInvite()}
                                disabled={createInvite.isPending || !selectedInviteRole}
                                className="w-full gap-1.5"
                              >
                                {createInvite.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                                Invite to organization
                              </Button>
                            </div>
                          </CardContent>
                        </Card>

                        <Card className="border border-border shadow-sm">
                          <CardHeader>
                            <CardTitle className="text-base font-medium text-foreground">
                              Pending org invites
                            </CardTitle>
                          </CardHeader>
                          <CardContent>
                            {invitesLoading ? (
                              <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                                <Loader2 className="h-4 w-4 animate-spin" />
                                Loading invites...
                              </p>
                            ) : invitesError ? (
                              <p className="text-sm text-kyumi-critical-text">Could not load organization invites.</p>
                            ) : pendingInvites.length === 0 ? (
                              <p className="text-sm text-muted-foreground">No pending organization invites.</p>
                            ) : (
                              <div className="space-y-2">
                                {pendingInvites.map((invite) => {
                                  const inviteToken = invite.can_copy_link ? invite.token : null
                                  const inviteUrl = inviteToken ? orgInviteUrl(inviteToken) : null
                                  const inviteCopied = copiedInviteId === invite.id

                                  return (
                                    <div key={invite.id} className="rounded-xl border border-border bg-background p-3">
                                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                                        <div className="min-w-0">
                                          <p className="break-all text-sm font-medium text-foreground">{invite.email}</p>
                                          <div className="mt-2 flex flex-wrap gap-1.5">
                                            <RolePill roleKey={invite.role_key} label={presentedRoleLabel(invite.role_key)} />
                                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                              {invite.status}
                                            </span>
                                          </div>
                                        </div>
                                        {inviteUrl ? (
                                          <div className="flex shrink-0 flex-wrap gap-2">
                                            <button
                                              type="button"
                                              onClick={() => void copyInviteLink(invite.id, inviteToken)}
                                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-[var(--k-text-secondary)] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                                              aria-label={`Copy org invite link for ${invite.email}`}
                                            >
                                              {inviteCopied ? <Check className="h-3.5 w-3.5 text-primary" /> : <Copy className="h-3.5 w-3.5" />}
                                              Copy link
                                            </button>
                                            <a
                                              href={inviteUrl}
                                              target="_blank"
                                              rel="noreferrer"
                                              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-[var(--k-text-secondary)] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                                              aria-label={`Open org invite for ${invite.email}`}
                                            >
                                              <ExternalLink className="h-3.5 w-3.5" />
                                              Open
                                            </a>
                                            {invite.can_withdraw ? (
                                              <button
                                                type="button"
                                                onClick={() => void handleWithdrawInvite(invite)}
                                                disabled={withdrawInvite.isPending}
                                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium text-kyumi-critical-text transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50"
                                                aria-label={`Withdraw org invite for ${invite.email}`}
                                              >
                                                <Undo2 className="h-3.5 w-3.5" />
                                                Withdraw
                                              </button>
                                            ) : null}
                                          </div>
                                        ) : null}
                                      </div>
                                      {inviteUrl ? (
                                        <p className="mt-2 break-all rounded-lg bg-muted px-2 py-1.5 text-xs text-muted-foreground">
                                          {inviteUrl}
                                        </p>
                                      ) : (
                                        <p className="mt-2 rounded-lg bg-muted px-2 py-1.5 text-xs text-muted-foreground">
                                          Invite link visible to the inviter and organization owner.
                                        </p>
                                      )}
                                      <p className="mt-2 text-xs text-muted-foreground">
                                        Expires {new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(invite.expires_at))}
                                      </p>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </CardContent>
                        </Card>
                      </div>
                    )}
                  </div>
                </TabsPanel>

                {canUseApiKeys && activeOrganizationId ? (
                  <TabsPanel value="api-keys" className="space-y-6">
                    {activeTab === 'api-keys' ? <ApiKeysSettings organizationId={activeOrganizationId} /> : null}
                  </TabsPanel>
                ) : null}

                {canReadAudit && activeOrganizationId && user ? (
                  <TabsPanel value="audit-log" className="space-y-6">
                    {activeTab === 'audit-log' ? (
                      <SecurityAuditSettings key={`${user.id}:${activeOrganizationId}`} userId={user.id} organizationId={activeOrganizationId} allowed={canReadAudit} />
                    ) : null}
                  </TabsPanel>
                ) : null}

                {activeOrganizationId ? (
                  <TabsPanel value="notifications" className="space-y-6">
                    {activeTab === 'notifications' ? (
                      <NotificationsSettings
                        organizationId={activeOrganizationId}
                        organizationName={activeOrganization?.name ?? 'this organization'}
                      />
                    ) : null}
                  </TabsPanel>
                ) : null}

                <TabsPanel value="appearance" className="space-y-6">
                  <AppearanceSettings />
                </TabsPanel>
              </div>
            </Tabs>
          ) : null}
        </div>
      </main>
      <ConfirmDialog
        open={canRemoveTarget}
        onOpenChange={(open) => {
          if (open) return
          setRemoveTarget(null)
          setRemoveError(null)
        }}
        title={`Remove ${removalName}?`}
        description={removalDescription}
        confirmLabel="Remove"
        busyLabel="Removing…"
        variant="destructive"
        error={removalReadFailed ? `Couldn’t check what goes with ${removalName}. Try again.` : removeError}
        onRetry={removalReadFailed ? () => { void removalPreview.refetch() } : undefined}
        confirmDisabled={!countsFresh}
        reserveLines
        onConfirm={handleRemoveMember}
      />
    </div>
  )
}

function ProfileField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <div className="rounded-lg border border-border bg-muted px-3 py-2 text-sm text-foreground">
        {value}
      </div>
    </div>
  )
}

function CopyableProfileField({
  label,
  value,
  copied,
  onCopy,
}: {
  label: string
  value: string
  copied: boolean
  onCopy: () => void
}) {
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-sm text-foreground">
        <span className="min-w-0 flex-1 truncate">{value}</span>
        <button
          type="button"
          onClick={onCopy}
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`Copy ${label}`}
        >
          {copied ? <Check className="h-3.5 w-3.5 text-kyumi-resolved" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  )
}
