import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { AuthError, Session } from '@/lib/auth-client'
import {
  ACCOUNT_SETUP_COMPLETE,
  ACCOUNT_SETUP_PENDING,
  isAccountSetupPending,
  createEmailVerificationFlow,
} from '@/features/auth'
import { syncAnalyticsPerson } from '@/lib/analytics'
import { authClient } from '@/lib/auth-client'
import {
  captureAuthIdentity,
  setCurrentAuthIdentity,
  type AuthIdentityTransition,
} from '@/lib/auth-identity'
import {
  AuthContext,
  type EmailLinkOptions,
  type EmailLinkType,
} from '@/providers/auth-context'

interface AuthProviderProps {
  children: React.ReactNode
  onIdentityChange?: (transition: AuthIdentityTransition) => void
}

/**
 * Whether two sessions are identical in every way this app can observe.
 *
 * Supabase registers its own `visibilitychange` listener and, on every
 * hidden→visible transition, re-reads the session out of localStorage and
 * re-emits `SIGNED_IN` with a structurally identical but referentially new
 * object. Publishing that re-rendered the entire tree and handed every
 * `useAuth()` consumer a brand-new `user` — which is what turned a tab-in into
 * a full refetch burst.
 *
 * Wider than "same user" on purpose. `access_token` / `refresh_token` /
 * `expires_at` are read by callers that mint their own requests, and
 * `email` / `updated_at` are rendered, so a `USER_UPDATED` that leaves the
 * token alone must still publish. Comparing only the id would make this a
 * correctness bug instead of a fix.
 */
function sameSession(current: Session | null, next: Session | null): boolean {
  if (current === next) return true
  if (!current || !next) return false
  return current.access_token === next.access_token
    && current.refresh_token === next.refresh_token
    && current.expires_at === next.expires_at
    && current.user.id === next.user.id
    && current.user.email === next.user.email
    && current.user.updated_at === next.user.updated_at
    && current.user.user_metadata?.account_setup === next.user.user_metadata?.account_setup
}

// Supabase's answer when a sign-in link is asked for an address with no
// account. Answered as a success so the page reads the same either way.
function isUnknownAccount(error: AuthError | null): boolean {
  return error?.code === 'otp_disabled'
}

export function AuthProvider({ children, onIdentityChange }: AuthProviderProps) {
  const queryClient = useQueryClient()
  const [emailVerification] = useState(createEmailVerificationFlow)
  const [session, setSession] = useState<Session | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const currentUserIdRef = useRef<string | null>(captureAuthIdentity().userId)

  useEffect(() => {
    let mounted = true
    let receivedAuthEvent = false

    const applySession = (nextSession: Session | null) => {
      if (!mounted) return

      const nextUserId = nextSession?.user.id ?? null
      const previousUserId = currentUserIdRef.current
      if (previousUserId && !nextUserId) emailVerification.clear()
      setCurrentAuthIdentity(nextUserId)
      // On every session read, not only on a change: a load that resolves signed out must clear an
      // identity PostHog kept from an earlier session (add-product-analytics D8).
      syncAnalyticsPerson(nextUserId)
      if (previousUserId !== nextUserId) {
        void queryClient.cancelQueries()
        queryClient.clear()
        onIdentityChange?.({
          previousUserId,
          nextUserId,
          generation: captureAuthIdentity().generation,
        })
      }
      currentUserIdRef.current = nextUserId
      // Bail out when nothing observable changed, so a tab-in that merely
      // re-reads storage does not re-render. This also makes the common case of
      // the `getSession()`/`onAuthStateChange` double-apply below a no-op — but
      // it does not *fix* that race: if `getSession()` resolves after a newer
      // event has applied, the sessions differ and the stale one still wins.
      setSession((current) => (sameSession(current, nextSession) ? current : nextSession))
      setIsLoading(false)
    }

    authClient.getSession().then(({ data: { session } }) => {
      if (!receivedAuthEvent) applySession(session)
    })

    const { data: { subscription } } = authClient.onAuthStateChange(
      (_event, session) => {
        receivedAuthEvent = true
        applySession(session)
      },
    )

    return () => {
      mounted = false
      subscription.unsubscribe()
    }
  }, [emailVerification, onIdentityChange, queryClient])

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await authClient.signInWithPassword({ email, password })
    return { error: error as Error | null }
  }, [])

  const sendEmailLink = useCallback(async (email: string, { redirectTo, createUser, metadata }: EmailLinkOptions) => {
    const { error } = await authClient.signInWithOtp({
      email,
      options: {
        shouldCreateUser: createUser,
        emailRedirectTo: redirectTo,
        ...(createUser ? { data: { ...ACCOUNT_SETUP_PENDING, ...metadata } } : {}),
      },
    })
    if (!createUser && isUnknownAccount(error)) return { error: null }
    return { error: error as Error | null }
  }, [])

  const sendPasswordReset = useCallback(async (email: string, redirectTo: string) => {
    const { error } = await authClient.resetPasswordForEmail(email, { redirectTo })
    return { error: error as Error | null }
  }, [])

  const verifyEmailLink = useCallback(async (tokenHash: string, type: EmailLinkType) => {
    const { data, error } = await authClient.verifyOtp({ token_hash: tokenHash, type })
    return { error: error as Error | null, setupPending: isAccountSetupPending(data.user), userId: data.user?.id }
  }, [])

  const verifyEmailCode = useCallback(async (email: string, code: string, type: EmailLinkType) => {
    const { data, error } = await authClient.verifyOtp({ email, token: code, type })
    return { error: error as Error | null, setupPending: isAccountSetupPending(data.user), userId: data.user?.id }
  }, [])

  const updatePassword = useCallback(async (password: string, options?: { completeSetup?: boolean }) => {
    const { error } = await authClient.updateUser({
      password,
      ...(options?.completeSetup ? { data: ACCOUNT_SETUP_COMPLETE } : {}),
    })
    return { error: error as Error | null }
  }, [])

  const signOut = useCallback(async () => {
    emailVerification.clear()
    const { error } = await authClient.signOut()
    if (error) throw error
  }, [emailVerification])

  // Keyed on the user's observable fields, deliberately not on `session`.
  //
  // A token rotation is a real change — `session` must be republished, because
  // several callers read `session.access_token` to mint their own requests — but
  // it is not a change of *user*, and supabase rebuilds the nested user object
  // along with the session every time. Memoizing both together would therefore
  // memoize nothing: `user` would still get a new identity every rotation, and
  // any effect depending on it would re-run. Splitting them is what lets the
  // token stay live while the user stays stable.
  //
  // INVARIANT: these deps must be exactly the user-half of `sameSession`'s
  // tuple. Keying on the id alone looks equivalent and is not — `sameSession`
  // republishes the session on a same-id profile change precisely so the
  // rendered email updates, and an id-only memo would then hand every consumer
  // the stale user object, freezing `email` and `updated_at` until the id
  // itself changed. `AppHeader` renders that email verbatim. If a field is
  // added to `sameSession`'s user comparison, add it here too, or the change
  // it propagates is discarded here.
  //
  // Of `user_metadata`, only `account_setup` is in this tuple and in
  // `sameSession`'s (the route guard and the account setup step read it); the
  // rest of it and `app_metadata` stay out, since nothing in `src/` reads them.
  // A new reader has to add its field in both places, which is what the
  // invariant above is for.
  const user = useMemo(
    () => session?.user ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the observable user fields, not the object: see above
    [session?.user.id, session?.user.email, session?.user.updated_at, session?.user.user_metadata?.account_setup],
  )
  const value = useMemo(
    () => ({
      user,
      session,
      isLoading,
      emailVerification,
      signIn,
      sendEmailLink,
      sendPasswordReset,
      verifyEmailLink,
      verifyEmailCode,
      updatePassword,
      signOut,
    }),
    [
      user,
      session,
      isLoading,
      emailVerification,
      signIn,
      sendEmailLink,
      sendPasswordReset,
      verifyEmailLink,
      verifyEmailCode,
      updatePassword,
      signOut,
    ],
  )

  return (
    <AuthContext key={session?.user.id ?? 'signed-out'} value={value}>
      {children}
    </AuthContext>
  )
}
