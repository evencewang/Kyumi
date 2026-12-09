import { useState } from 'react'
import { Building2, Check, ChevronDown, Copy, LogOut, Mail, Plus, Settings } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiIcon } from '@/design-system'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { KyumiMenuContent } from '@/components/ui/kyumi-overlays'
import {
  useHasAnyDfmComposerDraft,
  useHasAnyDfmReplyDraft,
  useHasPendingDfmPinDraft,
} from '@/features/dfm'
import { useHasAnyMarkupDraft } from '@/features/markup'
import { CreateOrganizationDialog, useOptionalOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { useConfirm } from '@/hooks/use-confirm'
import { useProfile } from '@/hooks/use-profile'
import { roleLabelFor } from '@/lib/author-utils'
import { authIdentityChanged, captureAuthIdentity } from '@/lib/auth-identity'
import { cn } from '@/lib/utils'

function getInitials(name: string | null | undefined, email: string | undefined): string {
  if (name) {
    const parts = name.trim().split(/\s+/)
    return parts.map((part) => part[0]).join('').toUpperCase().slice(0, 2)
  }
  if (email) return email[0].toUpperCase()
  return '?'
}

export interface AppAccountMenuProps {
  appearance?: 'header' | 'rail'
  collapsed?: boolean
}

export function AppAccountMenu({
  appearance = 'header',
  collapsed = false,
}: AppAccountMenuProps) {
  const navigate = useNavigate()
  const { user, signOut } = useAuth()
  const { profile, displayName } = useProfile()
  const organization = useOptionalOrganization()
  const [creatingOrganization, setCreatingOrganization] = useState(false)
  const confirm = useConfirm()
  const hasUnsavedCommentDraft = useHasAnyDfmComposerDraft()
  const hasUnsavedReplyDraft = useHasAnyDfmReplyDraft()
  const hasUnsavedMarkupDraft = useHasAnyMarkupDraft()
  const hasPendingPinDraft = useHasPendingDfmPinDraft()
  const hasUnsavedWork = hasUnsavedCommentDraft
    || hasUnsavedReplyDraft
    || hasUnsavedMarkupDraft
    || hasPendingPinDraft

  if (!user) {
    return (
      <div className="flex items-center gap-3">
        <a
          href="/signup"
          className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          Sign up
        </a>
        <a
          href="/login"
          className="text-xs font-medium text-primary transition-colors hover:text-primary/80"
        >
          Log in
        </a>
      </div>
    )
  }

  const handleSignOut = async () => {
    const initiatingIdentity = captureAuthIdentity(user.id)
    if (authIdentityChanged(initiatingIdentity)) return
    if (hasUnsavedWork) {
      const confirmed = await confirm({
        variant: 'destructive',
        title: 'Sign out with unsaved edits?',
        description:
          'You have an unsaved comment, markup, or pending comment save. It will stay on this browser for this account, but it is unavailable while you are signed out.',
        confirmLabel: 'Sign out',
      })
      if (!confirmed) return
    }
    if (authIdentityChanged(initiatingIdentity)) return
    try {
      await signOut()
    } catch {
      if (!authIdentityChanged(initiatingIdentity)) {
        toast.error('Could not sign out. Try again.')
      }
    }
  }

  const initials = getInitials(profile?.full_name, user.email)
  const firstName = displayName.trim().split(/\s+/)[0] || displayName
  const activeOrg = organization?.activeOrganization ?? null
  const orgRole = roleLabelFor(null, activeOrg?.roleKey)
  // Inviting people is the owner's alone (R209).
  const canInvite = activeOrg?.permissions.includes('org.members.invite') ?? false
  const isRail = appearance === 'rail'

  const copyOrganizationId = async (orgId: string) => {
    if (!navigator.clipboard) {
      toast.error('Clipboard is unavailable.')
      return
    }
    await navigator.clipboard.writeText(orgId)
    toast.success('Organization ID copied')
  }

  const menuContent = (
    <>
      <div className={cn('px-2.5 py-2', isRail && 'k-app-account-menu__identity')}>
        <p className={cn('text-sm font-medium text-foreground', isRail && 'k-app-account-menu__name')}>
          {displayName}
        </p>
        {user.email && (
          <p className={cn('mt-0.5 break-all text-xs text-muted-foreground', isRail && 'k-app-account-menu__email')}>
            {user.email}
          </p>
        )}
      </div>
      {activeOrg && organization && (
        <>
          <DropdownMenuSeparator />
          <div className={cn('flex items-center gap-2.5 px-2.5 py-2', isRail && 'k-app-account-menu__organization')}>
            <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent text-primary', isRail && 'k-app-account-menu__org-mark')}>
              <Building2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <p className={cn('text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground', isRail && 'k-app-account-menu__eyebrow')}>
                Organization
              </p>
              <div className="mt-0.5 flex min-w-0 items-baseline gap-1.5">
                <p
                  className={cn('min-w-0 truncate text-sm font-medium text-foreground', isRail && 'k-app-account-menu__name')}
                  title={activeOrg.name}
                >
                  {activeOrg.name}
                </p>
                {orgRole && <span className={cn('shrink-0 text-xs text-muted-foreground', isRail && 'k-app-account-menu__email')}>{orgRole}</span>}
              </div>
            </div>
          </div>
          <DropdownMenuItem className={cn(isRail && 'k-menu__item')} onClick={() => navigate('/settings')}>
            <Settings className="h-4 w-4" />
            Organization settings
          </DropdownMenuItem>
          {canInvite && (
            <DropdownMenuItem className={cn(isRail && 'k-menu__item')} onClick={() => navigate('/settings?tab=members&invite=1')}>
              <Mail className="h-4 w-4" />
              Invite members
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className={cn(isRail && 'k-menu__item')} onClick={() => void copyOrganizationId(activeOrg.id)}>
            <Copy className="h-4 w-4" />
            Copy organization ID
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {organization.hasMultipleOrganizations && (
            <>
              <div className={cn('px-2.5 py-1.5 text-xs font-medium text-muted-foreground', isRail && 'k-app-account-menu__email')}>
                Switch organization
              </div>
              {organization.memberships.map((membership) => (
                <DropdownMenuItem
                  className={cn(isRail && 'k-menu__item')}
                  key={membership.id}
                  onClick={() => organization.setActiveOrganizationId(membership.id)}
                >
                  <Building2 className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate" title={membership.name}>{membership.name}</span>
                  {roleLabelFor(null, membership.roleKey) ? <span className="text-xs text-muted-foreground">{roleLabelFor(null, membership.roleKey)}</span> : null}
                  {membership.id === activeOrg.id && <Check className="h-4 w-4 shrink-0" />}
                </DropdownMenuItem>
              ))}
            </>
          )}
          <DropdownMenuItem className={cn(isRail && 'k-menu__item')} onClick={() => setCreatingOrganization(true)}>
            <Plus className="h-4 w-4" />
            Create organization
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => void handleSignOut()}
        className={cn(
          !isRail && 'text-kyumi-critical-text data-[highlighted]:bg-kyumi-critical-bg data-[highlighted]:text-kyumi-critical-text',
          isRail && 'k-menu__item k-app-account-menu__sign-out',
        )}
      >
        <LogOut className="h-4 w-4" />
        Sign out
      </DropdownMenuItem>
    </>
  )

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label="Account menu"
          className={cn(
            appearance === 'header'
              ? 'flex h-8 items-center gap-1 rounded-full text-left'
              : 'k-app-account-trigger',
            isRail && collapsed && 'k-app-account-trigger--collapsed',
          )}
          title={`${displayName} account menu`}
        >
          <span className={cn(
            appearance === 'header'
              ? 'flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-medium text-primary-foreground'
              : 'k-app-account-avatar',
          )}>
            {initials}
          </span>
          {appearance === 'header' ? (
            <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
          ) : !collapsed ? (
            <>
              <span className="k-app-account-name">{firstName}</span>
              <KyumiIcon className="k-app-account-chevron" name="chevron" />
            </>
          ) : null}
        </DropdownMenuTrigger>
        {isRail ? (
          <KyumiMenuContent align="start" className="k-app-account-menu max-w-[320px]" side="right">
            {menuContent}
          </KyumiMenuContent>
        ) : (
          <DropdownMenuContent className="min-w-[260px] max-w-[320px]">
            {menuContent}
          </DropdownMenuContent>
        )}
      </DropdownMenu>
      {creatingOrganization && (
        <CreateOrganizationDialog
          onClose={() => setCreatingOrganization(false)}
          onCreated={(created) => {
            setCreatingOrganization(false)
            // The new organisation is the active one; nothing of the old one's
            // pages belongs to it.
            navigate('/projects')
            toast.success(`${created.name} created`)
          }}
        />
      )}
    </>
  )
}
