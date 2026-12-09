import { Navigate, useLocation } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { AuthenticatedAppShell } from '@/components/layout/AuthenticatedAppShell'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { isAccountSetupPending } from '@/features/auth'
import { useOrganization } from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'
import { useProfile } from '@/hooks/use-profile'

interface RouteGuardProps {
  children: React.ReactNode
  /**
   * The route draws its own shell (the workspace, a review), so a failed
   * account read is drawn inside the app shell here, with the way back.
   */
  shell?: boolean
  /** The organisation step itself: an account that has one goes on to /projects. */
  organizationStep?: boolean
}

export function RouteGuard({ children, shell = false, organizationStep = false }: RouteGuardProps) {
  const { user, isLoading: authLoading } = useAuth()
  const { accountRead, isRetryingAccountRead, retryAccountRead } = useProfile()
  const { activeOrganization } = useOrganization()
  const location = useLocation()

  // The one gate is the account's first read. A read that fails stays on its
  // line below, so the page never mounts and never starts another read.
  if (authLoading || (user && accountRead === 'loading')) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="inline-flex items-center gap-3 rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading...
        </div>
      </div>
    )
  }

  const returnUrl = `${location.pathname}${location.search}${location.hash}`
  if (!user) {
    return <Navigate to="/login" state={{ redirectTo: returnUrl }} replace />
  }

  // An account made by an emailed sign-up link sets its name and password
  // before any app page, the organisation step included.
  if (isAccountSetupPending(user)) {
    return <Navigate to={`/account/setup?next=${encodeURIComponent(returnUrl)}`} replace />
  }

  if (accountRead === 'failed') {
    const failure = (
      <div className="flex min-h-screen items-center justify-center">
        <section
          aria-label="Couldn't load your account"
          className="inline-flex items-center gap-3 rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground"
          role="alert"
        >
          <p>Couldn't load your account.</p>
          <KyumiButton disabled={isRetryingAccountRead} onClick={retryAccountRead} type="button">
            {isRetryingAccountRead ? 'Trying again…' : 'Try again'}
          </KyumiButton>
        </section>
      </div>
    )
    return shell ? <AuthenticatedAppShell>{failure}</AuthenticatedAppShell> : failure
  }

  // The organisation step (R299, R300): an account with no organisation meets
  // it before any app page. Only a ready read gets here, so a failed read never
  // looks like no organisation; a fresh create or accept counts at once.
  if (organizationStep) {
    return activeOrganization ? <Navigate to="/projects" replace /> : <>{children}</>
  }
  if (!activeOrganization) return <Navigate to="/organization/new" replace />

  return <>{children}</>
}
