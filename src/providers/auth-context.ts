import { createContext } from 'react'
import type { Session, User } from '@/lib/auth-client'
import type { EmailLinkType, EmailVerificationFlow } from '@/features/auth'

export type { EmailLinkType }

export interface EmailLinkOptions {
  /** `<origin>/auth/confirm?next=…`, on the Supabase redirect allowlist. */
  redirectTo: string
  /** Sign-up creates the account; sign-in never does. */
  createUser: boolean
  /** Sign-up only: stored on the new account's user metadata (the consent record). */
  metadata?: Record<string, string | boolean>
}

export interface EmailVerification {
  error: Error | null
  setupPending: boolean
  userId?: string
}

export interface AuthContextValue {
  user: User | null
  session: Session | null
  isLoading: boolean
  emailVerification: EmailVerificationFlow
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>
  sendEmailLink: (email: string, options: EmailLinkOptions) => Promise<{ error: Error | null }>
  sendPasswordReset: (email: string, redirectTo: string) => Promise<{ error: Error | null }>
  verifyEmailLink: (tokenHash: string, type: EmailLinkType) => Promise<EmailVerification>
  verifyEmailCode: (email: string, code: string, type: EmailLinkType) => Promise<EmailVerification>
  updatePassword: (password: string, options?: { completeSetup?: boolean }) => Promise<{ error: Error | null }>
  signOut: () => Promise<void>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
