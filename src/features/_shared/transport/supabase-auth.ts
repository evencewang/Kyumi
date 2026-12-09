import { authClient } from '@/lib/auth-client'
import { getSupabaseActiveOrganizationId, peekActiveOrganizationId } from '@/lib/active-organization'
import { isCurrentAuthUser } from '@/lib/auth-identity'
import type { TransportAuthPort } from './types'

export function createSupabaseTransportAuthPort(): TransportAuthPort {
  return {
    getAccessToken: async () => {
      const { data: { session } } = await authClient.getSession()
      return session?.access_token ?? null
    },
    getActiveOrganizationId: getSupabaseActiveOrganizationId,
  }
}

/**
 * A peeked token this close to its expiry is not used; the awaited read is.
 * Supabase's own refresh margin (auth-js `EXPIRY_MARGIN_MS`, 90 s).
 */
const PEEK_EXPIRY_MARGIN_MS = 90_000

/** The session the last subject-bound dispatch read (see `peekCredentials`). */
let lastSubjectSession: { userId: string; accessToken: string; expiresAt: number | null } | null = null

/**
 * OPT-IN subject-bound auth port for cache-identity-carrying queries.
 *
 * `getAccessToken` reads ONE atomic Supabase session and returns that same
 * session's access token only when `session.user.id` equals the captured
 * `expectedUserId`; a stale or absent subject yields null before any
 * network dispatch (the transport then rejects with its standard
 * `unauthenticated` failure). The active-organization accessor is the
 * existing one, unchanged — this adapter is request-identity consistency
 * for the caller that captured a user, not a new permission or auth
 * framework. The original unbound factory above stays byte-for-byte
 * untouched for its existing callers.
 */
export function createSubjectBoundSupabaseTransportAuthPort(
  expectedUserId: string,
): TransportAuthPort {
  return {
    getAccessToken: async () => {
      const { data: { session } } = await authClient.getSession()
      lastSubjectSession = session
        ? { userId: session.user.id, accessToken: session.access_token, expiresAt: session.expires_at ?? null }
        : null
      if (session?.user.id !== expectedUserId) return null
      return session.access_token
    },
    getActiveOrganizationId: getSupabaseActiveOrganizationId,
    // A keepalive request sent as the page goes (a held reply delete, A16-1)
    // cannot wait for Supabase's session lock: it takes the session the last
    // dispatch read, while that is this subject's and not near its expiry.
    peekCredentials: () => {
      // A sign-out (or another person signing in) ends the remembered session.
      if (lastSubjectSession && !isCurrentAuthUser(lastSubjectSession.userId)) lastSubjectSession = null
      const known = lastSubjectSession
      if (!known || known.userId !== expectedUserId) return null
      if (known.expiresAt !== null && known.expiresAt * 1000 <= Date.now() + PEEK_EXPIRY_MARGIN_MS) return null
      return { accessToken: known.accessToken, activeOrganizationId: peekActiveOrganizationId(expectedUserId) }
    },
  }
}
