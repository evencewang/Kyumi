export const DEFAULT_NEXT_PATH = '/projects'

/** The two kinds of emailed link: sign-up and sign-in share `email`. */
export type EmailLinkType = 'email' | 'recovery'

const PARSE_BASE = 'https://kyumi.invalid'

function hasControlOrBackslash(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0)
    return code < 0x20 || code === 0x7f || character === '\\'
  })
}

/**
 * A path in this app to continue to after an emailed link, or the default.
 * Parsed against a fixed base, so `//host`, `/\host` and schemes (and tabs or
 * newlines a browser would strip into one) can never leave the origin.
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return DEFAULT_NEXT_PATH
  if (hasControlOrBackslash(value)) return DEFAULT_NEXT_PATH
  const url = new URL(value, PARSE_BASE)
  if (url.origin !== PARSE_BASE) return DEFAULT_NEXT_PATH
  return `${url.pathname}${url.search}${url.hash}`
}

/**
 * Where an emailed link sends the person: our confirm page, carrying `next`.
 * The templates append `&token_hash=…&type=…`, so this always has a query.
 */
export function emailLinkRedirect(
  next: unknown,
  origin: string = window.location.origin,
): string {
  const url = new URL('/auth/confirm', origin)
  url.searchParams.set('next', safeNextPath(next))
  return url.toString()
}

export function readEmailLinkType(value: string | null): EmailLinkType | null {
  return value === 'email' || value === 'recovery' ? value : null
}

/** The page after a verified link or code. */
export function afterEmailVerification({
  type,
  setupPending,
  next,
}: {
  type: EmailLinkType
  setupPending: boolean
  next: unknown
}): string {
  const target = safeNextPath(next)
  const carried = `?next=${encodeURIComponent(target)}`
  if (type === 'recovery') return `/reset-password${carried}`
  if (setupPending) return `/account/setup${carried}`
  return target
}
