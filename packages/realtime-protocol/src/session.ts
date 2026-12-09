/**
 * Pure session rules the relay applies (add-live-presence design D4, D5, D9), kept here so they are tested once.
 */
import { LIMITS, SUPPORTED_PROTOCOL_VERSIONS, versionFromSubprotocol } from './constants'
import { deadlineMsFor, type TicketClaims } from './ticket'

export type OfferedProtocols =
  | { ok: true; version: number; supported: boolean; ticket: string }
  | { ok: false }

/**
 * Reads `Sec-WebSocket-Protocol: kyumi.vN, <ticket>`. `supported` is false for a well-formed but unknown version,
 * which the relay answers by echoing `kyumi.vN` and closing with "protocol unsupported".
 */
export function parseOfferedProtocols(header: string | null | undefined): OfferedProtocols {
  if (!header || header.length > LIMITS.MAX_TICKET_CHARS + 64) return { ok: false }
  const offered = header.split(',').map((value) => value.trim()).filter(Boolean)
  if (offered.length !== 2) return { ok: false }
  const version = versionFromSubprotocol(offered[0])
  if (version === null) return { ok: false }
  return { ok: true, version, supported: SUPPORTED_PROTOCOL_VERSIONS.includes(version), ticket: offered[1] }
}

/** The capabilities a V1 room needs before it admits a connection. */
export function hasPresenceCaps(claims: TicketClaims): boolean {
  return claims.caps.includes('presence')
}

export function hasCursorCap(claims: TicketClaims): boolean {
  return claims.caps.includes('cursor')
}

export type RenewalDecision =
  | { ok: true; deadlineMs: number }
  /** A ticket for another room, org, person or tab: reject. */
  | { ok: false; reason: 'mismatch' }
  /** An older ticket than the one the connection holds: treat as expired. */
  | { ok: false; reason: 'stale' }

/**
 * Whether `next` may renew a connection admitted with `current` (design D4): same room, org, user, kind and tab,
 * and issued no earlier. The deadline only ever moves forward.
 */
export function checkRenewal(
  current: Pick<TicketClaims, 'room' | 'org' | 'sub' | 'sid' | 'kind' | 'iat'>,
  currentDeadlineMs: number,
  next: TicketClaims,
): RenewalDecision {
  if (
    next.room !== current.room
    || next.org !== current.org
    || next.sub !== current.sub
    || next.sid !== current.sid
    || next.kind !== current.kind
  ) {
    return { ok: false, reason: 'mismatch' }
  }
  if (next.iat < current.iat) return { ok: false, reason: 'stale' }
  return { ok: true, deadlineMs: Math.max(currentDeadlineMs, deadlineMsFor(next)) }
}

export type ReplacementDecision = 'replace' | 'refuse'

/**
 * A new connection for a (user, tab) that already has one (design D5): it takes over when its ticket is at least as
 * recent (a reconnect reusing the same ticket ties and wins); an older ticket is refused.
 */
export function decideReplacement(existingIat: number, incomingIat: number): ReplacementDecision {
  return incomingIat >= existingIat ? 'replace' : 'refuse'
}
