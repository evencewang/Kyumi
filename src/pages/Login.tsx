import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { FieldAlertGlyph, KyumiField, KyumiFieldSlot } from '@/components/ui/kyumi-forms'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { useAuth } from '@/hooks/use-auth'
import { authClient } from '@/lib/auth-client'
import {
  AuthCard,
  EmailLinkRequest,
  PasswordField,
  emailLinkRedirect,
  emailProblem,
  signInFailureLine,
  useEmailVerification,
  useFieldLines,
} from '@/features/auth'
import {
  bootstrapOrganizationRuntime,
  fetchAuthContextRuntime,
} from '@/features/org-context'

// The five seeded people (R182, R246): alex owns the org, dana and mika are
// core, jamie and maya occasional. scripts/seed_rebuild.py (40-seed-and-close)
// holds the same emails and password and runs before anyone signs in.
// The list lives inside the DEV check so a production build drops it.
type DevAccount = { label: string; email: string; password: string; orgName: string }
const DEV_ACCOUNTS: readonly DevAccount[] = import.meta.env.DEV
  ? [
      { label: 'Alex', email: 'alex@kyumi.test' },
      { label: 'Dana', email: 'dana@kyumi.test' },
      { label: 'Mika', email: 'mika@kyumi.test' },
      { label: 'Jamie', email: 'jamie@kyumi.test' },
      { label: 'Maya', email: 'maya@kyumi.test' },
    ].map((account) => ({ ...account, password: 'rebuild-2026', orgName: 'Kyumi Dev Organization' }))
  : []

type SignInMode = 'password' | 'link' | 'reset'

const TITLES: Record<SignInMode, string> = {
  password: 'Sign in',
  link: 'Sign in with an email link',
  reset: 'Reset your password',
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

async function ensureDevOrgMembership(devEmail: string) {
  const {
    data: { user },
    error: userError,
  } = await authClient.getUser()

  if (userError) throw userError
  if (!user) throw new Error('No authenticated user available for dev bootstrap.')

  const devAccount = DEV_ACCOUNTS.find((account) => account.email === devEmail)
  const emailLocalPart = devEmail.split('@')[0] ?? 'dev'
  const baseSlug = slugify(emailLocalPart) || 'dev-user'
  const suffix = crypto.randomUUID().slice(0, 8)
  const orgSlug = `dev-${baseSlug}-${suffix}`

  const context = await fetchAuthContextRuntime()
  if (context.org_memberships.length > 0) return
  // Organization names are Kyumi-wide and the seed already holds the shared
  // one, so an account's own carries its label and the slug's suffix.
  await bootstrapOrganizationRuntime({
    name: `${devAccount?.orgName ?? 'Kyumi Dev Organization'} (${devAccount?.label ?? 'Dev'} ${suffix})`,
    slug: orgSlug,
  })
}

export function Login() {
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const { user, isLoading, signIn, sendEmailLink, sendPasswordReset } = useAuth()
  const [mode, setMode] = useState<SignInMode>('password')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  // A refused sign-in: one line above Sign in until the next try.
  const [signInError, setSignInError] = useState<string | null>(null)
  // After a refusal the cleared password takes focus once the form is back.
  const [refocusPassword, setRefocusPassword] = useState(0)
  const passwordRef = useRef<HTMLInputElement>(null)
  const lines = useFieldLines(
    { email: emailProblem(email), password: password ? null : 'Enter your password.' },
    { email: !email.trim(), password: !password },
  )
  const [devLoadingEmail, setDevLoadingEmail] = useState<string | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  // A dev sign-in claims the page before anything awaits, so a second press in
  // the same task finds it taken; `devLoadingEmail` draws the held buttons.
  const devRunning = useRef(false)
  const stateRedirect = (location.state as { redirectTo?: string } | null)?.redirectTo
  const redirectTo = stateRedirect ?? '/projects'
  const { verifying, verifyCode } = useEmailVerification(redirectTo)

  // A visitor already signed in goes on. Held while a submit, a dev quick
  // sign-in or an emailed code runs (R301, R246): each navigates itself.
  useEffect(() => {
    if (user && !isSubmitting && !devLoadingEmail && !verifying) {
      navigate(redirectTo, { replace: true })
    }
  }, [devLoadingEmail, isSubmitting, navigate, redirectTo, user, verifying])

  useEffect(() => {
    if (refocusPassword > 0 && !isSubmitting) passwordRef.current?.focus()
  }, [isSubmitting, refocusPassword])

  const handleLogin = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (lines.showAll(e.currentTarget)) return
    setSignInError(null)
    setIsSubmitting(true)
    // A path that goes on stays busy: the navigation is a transition, and the
    // form handed back first would let the effect above win the race.
    let leaving = false

    try {
      const { error } = await signIn(email.trim(), password)
      // An identity change remounts the router. Its new Login owns navigation;
      // this old callback must not overwrite a restored shared-link fragment.
      if (!mounted.current) return
      if (error) {
        // The email stays; the password clears and takes focus.
        setSignInError(signInFailureLine(error))
        setPassword('')
        setRefocusPassword((count) => count + 1)
        return
      }
      toast.success('Signed in.')
      leaving = true
      navigate(redirectTo, { replace: true })
    } finally {
      if (!leaving && mounted.current) setIsSubmitting(false)
    }
  }

  // Seeded accounts are created confirmed; with email confirmation on, a
  // missing one cannot be made from here, so the seed is the only way in.
  const handleDevSignIn = async (devEmail: string, devPassword: string) => {
    if (devRunning.current || isSubmitting) return
    devRunning.current = true
    setDevLoadingEmail(devEmail)
    let leaving = false
    try {
      const { error } = await signIn(devEmail, devPassword)
      if (error) {
        if (mounted.current) toast.error(error.message)
        return
      }
      await ensureDevOrgMembership(devEmail)
      await queryClient.invalidateQueries({ queryKey: ['profile'] })
      if (!mounted.current) return
      toast.success(`Signed in as ${devEmail}`)
      leaving = true
      navigate(redirectTo, { replace: true })
    } catch (error) {
      if (mounted.current) toast.error(error instanceof Error ? error.message : 'Could not provision dev access.')
    } finally {
      if (!leaving && mounted.current) {
        setDevLoadingEmail(null)
        devRunning.current = false
      }
    }
  }

  const busy = isSubmitting || isLoading || verifying
  const devBlock = import.meta.env.DEV ? (
    <section aria-label="Dev quick sign-in" className="k-auth-dev">
      <p className="k-auth-dev__title">Dev quick sign-in</p>
      {DEV_ACCOUNTS.map((account) => (
        <KyumiButton
          disabled={devLoadingEmail !== null || busy}
          key={account.email}
          onClick={() => handleDevSignIn(account.email, account.password)}
          type="button"
        >
          {devLoadingEmail === account.email ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
          {account.label} · {account.email}
        </KyumiButton>
      ))}
    </section>
  ) : null

  const backToPassword = (
    <KyumiButton disabled={busy} onClick={() => setMode('password')} type="button" variant="ghost">
      Sign in with a password instead
    </KyumiButton>
  )

  const createAccount = (
    <p className="k-auth-card__switch">
      No account?
      <KyumiButton
        onClick={() => navigate('/signup', { state: { redirectTo } })}
        type="button"
        variant="ghost"
      >
        Create account
      </KyumiButton>
    </p>
  )

  return (
    <AuthCard
      after={devBlock}
      subtitle={mode === 'link'
        ? 'Sign-in links are for existing accounts. Create an account first if you are new to Kyumi.'
        : redirectTo === '/shared' ? 'Sign in to open the shared link.' : undefined}
      title={TITLES[mode]}
    >
      {mode === 'password' ? (
        // noValidate: the field family's lines speak, not the browser's bubbles.
        <form className="k-mnt-compact-dialog__body" noValidate onSubmit={handleLogin}>
          <KyumiField
            autoComplete="email"
            disabled={busy}
            error={lines.line('email') ?? undefined}
            id="email"
            label="Email"
            onBlur={lines.leave('email')}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            value={email}
          />

          <div className="k-field">
            <label className="k-field__label" htmlFor="password">Password</label>
            <PasswordField
              aria-describedby={lines.line('password') ? 'password-line' : undefined}
              aria-invalid={lines.line('password') ? true : undefined}
              id="password"
              name="password"
              autoComplete="current-password"
              ref={passwordRef}
              required
              value={password}
              onBlur={lines.leave('password')}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
            />
            <KyumiFieldSlot error={lines.line('password')} id="password-line" />
          </div>

          {signInError ? (
            <p className="k-field__message k-field__message--error" role="alert">
              <FieldAlertGlyph />
              <span>{signInError}</span>
            </p>
          ) : null}

          <KyumiButton disabled={busy} type="submit" variant="primary">
            {busy ? 'Signing in…' : 'Sign in'}
          </KyumiButton>

          <div className="k-auth-card__links">
            <KyumiButton disabled={busy} onClick={() => setMode('link')} type="button" variant="ghost">
              Email me a sign-in link
            </KyumiButton>
            <KyumiButton disabled={busy} onClick={() => setMode('reset')} type="button" variant="ghost">
              Forgot password?
            </KyumiButton>
          </div>

          {createAccount}
        </form>
      ) : (
        <>
          <EmailLinkRequest
            accountsOnly
            disabled={busy}
            initialEmail={email.trim()}
            key={mode}
            send={(address) => (mode === 'link'
              ? sendEmailLink(address, { createUser: false, redirectTo: emailLinkRedirect(redirectTo) })
              : sendPasswordReset(address, emailLinkRedirect(redirectTo)))}
            submitLabel={mode === 'link' ? 'Email me a sign-in link' : 'Email me a reset link'}
            verifyCode={verifyCode(mode === 'link' ? 'email' : 'recovery')}
          />
          {backToPassword}
          {createAccount}
        </>
      )}
    </AuthCard>
  )
}
