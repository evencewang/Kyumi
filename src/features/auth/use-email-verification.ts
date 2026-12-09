import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { useAuth } from '@/hooks/use-auth'
import { captureAuthIdentity } from '@/lib/auth-identity'

import { afterEmailVerification, type EmailLinkType } from './lib/auth-redirect'

/** The mounted auth route owns navigation, even when SIGNED_IN remounts it. */
export function useEmailVerification(next: string) {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, emailVerification: flow, verifyEmailLink, verifyEmailCode } = useAuth()
  const current = useSyncExternalStore(flow.subscribe, flow.getSnapshot)
  const attempt = current?.origin === location.key ? current : null

  useEffect(() => {
    if (current && !attempt) flow.clear(current)
  }, [attempt, current, flow])

  useEffect(() => {
    if (!attempt) return
    let active = true
    void attempt.promise.then((result) => {
      if (!active || flow.getSnapshot() !== attempt || result.error || attempt.navigated) return
      // If the auth event is still pending, the new identity will reattach.
      // A result for a superseded identity must never redirect that account.
      const identity = captureAuthIdentity()
      if (result.userId && identity.generation > attempt.identityGeneration && identity.userId !== result.userId) {
        flow.clear(attempt)
        return
      }
      if (result.userId && result.userId !== user?.id) return
      attempt.navigated = true
      void navigate(afterEmailVerification({ type: attempt.type, setupPending: result.setupPending, next: attempt.next }), { replace: true })
    })
    return () => { active = false }
  }, [attempt, flow, navigate, user?.id])

  const finish = useCallback(
    async (type: EmailLinkType, verify: () => ReturnType<typeof verifyEmailLink>) => {
      const operation = flow.start(location.key, next, type, verify)
      const { error } = await operation.promise
      if (error) flow.clear(operation)
      return { error }
    },
    [flow, location.key, next],
  )

  const verifyLink = useCallback(
    (tokenHash: string, type: EmailLinkType) => finish(type, () => verifyEmailLink(tokenHash, type)),
    [finish, verifyEmailLink],
  )
  const verifyCode = useCallback(
    (type: EmailLinkType) => (email: string, code: string) => finish(type, () => verifyEmailCode(email, code, type)),
    [finish, verifyEmailCode],
  )
  return { verifying: Boolean(attempt), verifyLink, verifyCode }
}
