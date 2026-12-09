/**
 * The sign-in forms' field lines (G4A): what an empty or malformed email
 * says, and the one line a refused password sign-in shows above Sign in.
 */

// Something before and after one @, and a dot in the part after it. Looser
// than the browser's check on purpose: it only catches a plain typo.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The email field's problem, or null. Empty waits for submit. */
export function emailProblem(value: string): string | null {
  const email = value.trim()
  if (!email) return 'Enter your email address.'
  if (!EMAIL_SHAPE.test(email)) return 'Enter a valid email address.'
  return null
}

/**
 * The line for a refused password sign-in. Wrong credentials read the same
 * whether the email or the password is wrong; any other kind of failure (a
 * rate limit, the network, an unconfirmed email) keeps the server's words.
 */
export function signInFailureLine(error: Error & { code?: string }): string {
  if (error.code === 'invalid_credentials' || /invalid login credentials/i.test(error.message)) {
    return 'Incorrect email or password.'
  }
  return error.message || 'Could not sign in. Try again.'
}
