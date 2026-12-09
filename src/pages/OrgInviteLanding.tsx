import { useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { AuthCard } from '@/features/auth'
import { useAuth } from '@/hooks/use-auth'
import {
  useAcceptOrgInvite,
  useOrganization,
  useResolveOrgInvite,
  type ResolvedOrgInvite,
} from '@/features/org-context'
import type { OrgRoleKey } from '@/types'

/**
 * The invite page (R299, R303): the organisation step for a person who came
 * by an invite. Signed out, Accept invite sends them to sign in and back here.
 * The resolve answers only an open invite, so any other reads as one line.
 */
export function OrgInviteLanding() {
  const location = useLocation()
  const navigate = useNavigate()
  const { token } = useParams()
  const { user, isLoading: authLoading, signOut } = useAuth()
  const { data: resolved, isLoading, error, refetch } = useResolveOrgInvite(token)
  const acceptInvite = useAcceptOrgInvite()
  const { activeOrganization, joinOrganization, rereadAccount } = useOrganization()
  const [phase, setPhase] = useState<'idle' | 'joining' | 'signing-out'>('idle')
  const [line, setLine] = useState<string | null>(null)
  // The card keeps the invite it was accepting while the join lands: the
  // resolve is re-read on success and no longer answers an accepted invite.
  const [joining, setJoining] = useState<ResolvedOrgInvite | null>(null)
  const invite = joining ?? resolved
  // Each press claims the card before anything awaits; the phase draws it.
  const running = useRef(false)
  const busy = phase !== 'idle'

  const join = (target: ResolvedOrgInvite, roleKey: string) => joinOrganization({
    id: target.org_id,
    name: target.org_name,
    slug: target.org_slug,
    roleKey: roleKey as OrgRoleKey,
  })

  const handleAccept = async () => {
    if (!token || !invite || running.current) return

    if (!user) {
      navigate('/login', { state: { redirectTo: location.pathname } })
      return
    }

    running.current = true
    setLine(null)
    setPhase('joining')
    setJoining(invite)
    try {
      const accepted = await acceptInvite.mutateAsync(token)
      // The account is read before /projects, so the new member arrives with
      // their permissions and New project is there (R300).
      await join(invite, accepted.role_key)
      toast.success('Organisation invite accepted.')
      navigate('/projects', { replace: true })
    } catch (cause) {
      // A refused or lost accept may have joined after all (another tab, an
      // answer lost on the way): the invite and the account say so first.
      const [, organisations] = await Promise.all([refetch(), rereadAccount()])
      if (organisations?.some((membership) => membership.id === invite.org_id)) {
        await join(invite, invite.role_key)
        navigate('/projects', { replace: true })
        return
      }
      setJoining(null)
      setLine(cause instanceof Error && cause.message ? cause.message : 'The invite could not be accepted.')
      setPhase('idle')
      running.current = false
    }
  }

  const leave = async () => {
    if (running.current) return
    running.current = true
    setLine(null)
    setPhase('signing-out')
    try {
      await signOut()
    } catch {
      setLine('Could not sign out. Try again.')
      setPhase('idle')
      running.current = false
    }
  }

  const refusal = line ? (
    <div className="k-mnt-compact-dialog__body">
      <p className="k-mnt-compact-dialog__error" role="alert">
        <AlertTriangle aria-hidden="true" />
        {line}
      </p>
    </div>
  ) : null
  const signOutButton = (
    <KyumiButton disabled={busy} onClick={() => void leave()} type="button" variant="ghost">
      {phase === 'signing-out' ? 'Signing out…' : 'Sign out'}
    </KyumiButton>
  )

  if (!joining && (authLoading || isLoading)) {
    return (
      <main className="k-auth-page">
        <p className="k-auth-status" role="status">Loading…</p>
      </main>
    )
  }

  if (!invite) {
    return (
      <AuthCard title="Invite unavailable">
        <p className="k-mnt-compact-dialog__status" role="alert">
          {error instanceof Error && error.message ? error.message : 'This invite is no longer open.'}
        </p>
        {refusal}
        {user ? (
          <footer className="k-mnt-compact-dialog__footer">
            {activeOrganization ? (
              <KyumiButton onClick={() => navigate('/projects', { replace: true })} type="button" variant="primary">
                Open projects
              </KyumiButton>
            ) : signOutButton}
          </footer>
        ) : null}
      </AuthCard>
    )
  }

  return (
    <AuthCard
      subtitle={invite.invited_by_name ? `Invited by ${invite.invited_by_name}` : null}
      title={`Join ${invite.org_name}`}
    >
      {refusal}
      <footer className="k-mnt-compact-dialog__footer">
        {user ? signOutButton : null}
        <KyumiButton disabled={busy} onClick={() => void handleAccept()} type="button" variant="primary">
          {phase === 'joining' ? 'Joining…' : 'Accept invite'}
        </KyumiButton>
      </footer>
    </AuthCard>
  )
}
