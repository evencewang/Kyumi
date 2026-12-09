/** Capabilities stay in the fragment, including through the auth return path. */
export function shareCapability(hash: string): string {
  try { return decodeURIComponent(hash.replace(/^#/, '')).trim() } catch { return '' }
}
export function shareUrl(capability: string, origin = window.location.origin): string {
  return `${origin}/shared#${encodeURIComponent(capability)}`
}
export function shareSignInUrl(): string {
  return '/login'
}
const RETURN_KEY = 'kyumi:shared-snapshot:auth-return'
export function rememberShareReturn(capability: string): void {
  sessionStorage.setItem(RETURN_KEY, capability)
}
export function readShareReturn(): string {
  return sessionStorage.getItem(RETURN_KEY) ?? ''
}
export function clearShareReturn(expected?: string): void {
  try {
    if (expected === undefined || readShareReturn() === expected) sessionStorage.removeItem(RETURN_KEY)
  } catch { /* A restored fragment works even when optional storage cleanup is blocked. */ }
}

const VISITOR_PREFIX = 'kyumi:shared-snapshot:visitor:'
export function readShareVisitor(capability: string): string | null {
  try {
    const value = sessionStorage.getItem(`${VISITOR_PREFIX}${capability}`)
    if (!value) return null
    const session = JSON.parse(value) as { token?: unknown; expiresAt?: unknown }
    return typeof session.token === 'string' && typeof session.expiresAt === 'string' && Date.parse(session.expiresAt) > Date.now() ? session.token : null
  } catch { return null }
}
export function rememberShareVisitor(capability: string, token: string, expiresAt: string): void {
  try { sessionStorage.setItem(`${VISITOR_PREFIX}${capability}`, JSON.stringify({ token, expiresAt })) } catch { /* This visit still works when storage is unavailable. */ }
}
export function clearShareVisitor(capability: string): void {
  try { sessionStorage.removeItem(`${VISITOR_PREFIX}${capability}`) } catch { /* No stored session to clear. */ }
}
