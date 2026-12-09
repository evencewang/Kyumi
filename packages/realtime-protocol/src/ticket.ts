/**
 * Room ticket verification (add-live-presence design D3, D4, D9). FastAPI mints the ticket; the relay only checks
 * it, here, with WebCrypto, so the Worker's front door and the room's renewal path share one verifier.
 *
 * Only ES256 with a pinned key id is accepted. The header's jku/jwk/x5u/x5c are never read, and a ticket that
 * marks any header parameter critical is refused. The `typ`, issuer and audience checks are what stop a Supabase
 * access token (also ES256) from passing as a ticket.
 */
import { CLOSE, LIMITS, TIMING } from './constants'

export const TICKET_TYPE = 'kyumi-room+jwt'
export const TICKET_ALGORITHM = 'ES256'
/** The longest lease the backend can configure (PRESENCE_LEASE_SECONDS is clamped to 30..3600). */
export const MAX_TICKET_LIFETIME_S = 3600

export const KNOWN_CAPS = ['presence', 'cursor'] as const
export type Capability = (typeof KNOWN_CAPS)[number]

export interface TicketClaims {
  iss: string
  aud: string
  sub: string
  org: string
  room: string
  kind: 'user'
  caps: Capability[]
  sid: string
  jti: string
  iat: number
  nbf: number
  exp: number
}

export type TicketFailure =
  | 'malformed'
  | 'unsupported_header'
  | 'unknown_key'
  | 'bad_signature'
  | 'bad_issuer'
  | 'bad_audience'
  | 'bad_claims'
  | 'not_yet_valid'
  | 'expired'

export type TicketVerdict = { ok: true; claims: TicketClaims; kid: string } | { ok: false; reason: TicketFailure }

export interface TicketVerifierOptions {
  /** Public keys by kid: the pinned current and next key. */
  keys: Readonly<Record<string, JsonWebKey>>
  issuer: string
  audience: string
  /**
   * Key ids starting with `test-` (the committed fixture key) are refused unless this is true. Only the tests pass
   * it, so a deployed relay can never accept the fixture key even if it were pinned by mistake.
   */
  allowTestKeys?: boolean
}

/** The prefix of fixture key ids, refused outside tests. */
export const TEST_KEY_PREFIX = 'test-'

export interface TicketVerifier {
  /** `nowSeconds` is the relay's clock in whole or fractional Unix seconds. */
  verify(token: string, nowSeconds: number): Promise<TicketVerdict>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ROOM = /^p:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const SID = /^[A-Za-z0-9_-]{22}$/
const JTI = /^[A-Za-z0-9_-]{1,64}$/
const SEGMENT = /^[A-Za-z0-9_-]+$/

/** What the client should do about a refused ticket. */
export function closeCodeForTicketFailure(reason: TicketFailure): number {
  return reason === 'expired' || reason === 'not_yet_valid' ? CLOSE.TICKET_EXPIRED : CLOSE.TICKET_REJECTED
}

export function base64UrlDecode(segment: string): Uint8Array<ArrayBuffer> | null {
  if (!SEGMENT.test(segment)) return null
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (segment.length % 4)) % 4)
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

function decodeJson(segment: string): Record<string, unknown> | null {
  const bytes = base64UrlDecode(segment)
  if (!bytes) return null
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

/** Checks everything but the signature and the clock; returns the typed claims or null. */
function readClaims(payload: Record<string, unknown>): TicketClaims | null {
  const { iss, aud, sub, org, room, kind, caps, sid, jti, iat, nbf, exp } = payload
  if (typeof iss !== 'string' || typeof aud !== 'string') return null
  if (typeof sub !== 'string' || !UUID.test(sub) || typeof org !== 'string' || !UUID.test(org)) return null
  if (typeof room !== 'string' || !ROOM.test(room)) return null
  // V1 admits people only; the "agent" kind is reserved (design D3).
  if (kind !== 'user') return null
  if (!Array.isArray(caps)) return null
  if (typeof sid !== 'string' || !SID.test(sid) || typeof jti !== 'string' || !JTI.test(jti)) return null
  if (!isInt(iat) || !isInt(nbf) || !isInt(exp) || exp <= iat || nbf < iat - 1) return null
  if (exp - iat > MAX_TICKET_LIFETIME_S) return null
  // Unknown capabilities grant nothing.
  const known = caps.filter((cap): cap is Capability => (KNOWN_CAPS as readonly unknown[]).includes(cap))
  return { iss, aud, sub, org, room, kind, caps: [...new Set(known)], sid, jti, iat, nbf, exp }
}

export function createTicketVerifier(options: TicketVerifierOptions): TicketVerifier {
  // Resolved keys only: a promise created by one request and awaited by another can stall or warn in workerd.
  // Only configured kids reach the cache, so it cannot grow.
  const imported = new Map<string, CryptoKey | null>()

  async function keyFor(kid: string): Promise<CryptoKey | null> {
    if (imported.has(kid)) return imported.get(kid) ?? null
    const jwk = options.keys[kid]
    let key: CryptoKey | null = null
    if (jwk) {
      try {
        key = await crypto.subtle.importKey(
          'jwk',
          { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify'],
        )
      } catch {
        key = null
      }
    }
    imported.set(kid, key)
    return key
  }

  return {
    async verify(token, nowSeconds) {
      if (typeof token !== 'string' || token.length > LIMITS.MAX_TICKET_CHARS) return { ok: false, reason: 'malformed' }
      const parts = token.split('.')
      if (parts.length !== 3) return { ok: false, reason: 'malformed' }
      const [headerPart, payloadPart, signaturePart] = parts
      const header = decodeJson(headerPart)
      const payload = decodeJson(payloadPart)
      const signature = base64UrlDecode(signaturePart)
      if (!header || !payload || !signature) return { ok: false, reason: 'malformed' }

      if (header.alg !== TICKET_ALGORITHM || header.typ !== TICKET_TYPE || 'crit' in header) {
        return { ok: false, reason: 'unsupported_header' }
      }
      const kid = header.kid
      if (typeof kid !== 'string' || kid.length === 0 || kid.length > 64) return { ok: false, reason: 'unknown_key' }
      if (!options.allowTestKeys && kid.startsWith(TEST_KEY_PREFIX)) return { ok: false, reason: 'unknown_key' }
      if (!Object.prototype.hasOwnProperty.call(options.keys, kid)) return { ok: false, reason: 'unknown_key' }
      const key = await keyFor(kid)
      if (!key) return { ok: false, reason: 'unknown_key' }

      // ES256 in a JWS is the raw 64-byte r||s, which is what WebCrypto's ECDSA verify takes.
      if (signature.length !== 64) return { ok: false, reason: 'bad_signature' }
      const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`)
      const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, signed)
      if (!valid) return { ok: false, reason: 'bad_signature' }

      const claims = readClaims(payload)
      if (!claims) return { ok: false, reason: 'bad_claims' }
      if (claims.iss !== options.issuer) return { ok: false, reason: 'bad_issuer' }
      if (claims.aud !== options.audience) return { ok: false, reason: 'bad_audience' }
      if (claims.nbf > nowSeconds + TIMING.LEEWAY_IAT_NBF_S || claims.iat > nowSeconds + TIMING.LEEWAY_IAT_NBF_S) {
        return { ok: false, reason: 'not_yet_valid' }
      }
      if (claims.exp + TIMING.LEEWAY_EXP_S <= nowSeconds) return { ok: false, reason: 'expired' }
      return { ok: true, claims, kid }
    },
  }
}

/** The connection deadline a verified ticket grants, in Unix milliseconds (design D4). */
export function deadlineMsFor(claims: TicketClaims): number {
  return (claims.exp + TIMING.DEADLINE_GRACE_S) * 1000
}
