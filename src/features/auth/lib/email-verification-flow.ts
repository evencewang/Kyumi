import { captureAuthIdentity } from '@/lib/auth-identity'
import type { EmailVerification } from '@/providers/auth-context'
import { safeNextPath, type EmailLinkType } from './auth-redirect'

export interface EmailVerificationAttempt {
  origin: string
  identityGeneration: number
  next: string
  type: EmailLinkType
  promise: Promise<EmailVerification>
  navigated: boolean
}

/** Owned by AuthProvider, which survives its identity-keyed child tree. */
export function createEmailVerificationFlow() {
  let current: EmailVerificationAttempt | null = null
  const listeners = new Set<() => void>()
  const publish = (attempt: EmailVerificationAttempt | null) => {
    current = attempt
    listeners.forEach((listener) => listener())
  }
  const clear = (attempt = current) => {
    if (current === attempt) publish(null)
  }
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        // StrictMode and identity remounts reattach synchronously. Leaving all
        // auth routes cancels ownership, so late results cannot send us back.
        queueMicrotask(() => { if (!listeners.size) clear() })
      }
    },
    clear,
    start: (origin: string, next: string, type: EmailLinkType, verify: () => Promise<EmailVerification>) => {
      if (current?.origin === origin) return current
      const attempt: EmailVerificationAttempt = {
        identityGeneration: captureAuthIdentity().generation,
        origin, next: safeNextPath(next), type, navigated: false,
        // Publish ownership before Supabase can emit an identity change.
        promise: Promise.resolve().then(verify).catch((error: unknown) => ({
          error: error instanceof Error ? error : new Error('Could not verify the email. Please try again.'),
          setupPending: false,
        })),
      }
      publish(attempt)
      return attempt
    },
  }
}

export type EmailVerificationFlow = ReturnType<typeof createEmailVerificationFlow>
