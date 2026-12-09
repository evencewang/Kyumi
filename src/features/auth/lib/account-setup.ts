import type { User } from '@/lib/auth-client'

/**
 * Set on an account created by an emailed sign-up link, until its first
 * password is saved. Supabase applies sign-in `data` only when it creates the
 * user, so every existing, seeded and admin-made account has no flag and
 * counts as set up. It steers navigation only: nothing is authorised by it.
 */
export const ACCOUNT_SETUP_PENDING = { account_setup: 'pending' } as const
export const ACCOUNT_SETUP_COMPLETE = { account_setup: 'complete' } as const

export function isAccountSetupPending(user: Pick<User, 'user_metadata'> | null | undefined): boolean {
  return user?.user_metadata?.account_setup === ACCOUNT_SETUP_PENDING.account_setup
}

export const PASSWORD_MIN_LENGTH = 8

/**
 * The password rule `supabase/config.toml` enforces (8 characters, letters
 * and digits), checked before the request so the message is ours. Each field
 * has its own line: too weak under Password, a mismatch under Confirm.
 */
export function newPasswordProblems(password: string, confirmation: string): {
  password: string | null
  confirmation: string | null
} {
  const weak = password.length < PASSWORD_MIN_LENGTH || !/[a-z]/i.test(password) || !/\d/.test(password)
  return {
    password: weak ? `Use at least ${PASSWORD_MIN_LENGTH} characters, with letters and digits.` : null,
    confirmation: password !== confirmation ? 'Passwords do not match.' : null,
  }
}

/** The pair's first problem, or null. */
export function newPasswordProblem(password: string, confirmation: string): string | null {
  const problems = newPasswordProblems(password, confirmation)
  return problems.password ?? problems.confirmation
}
