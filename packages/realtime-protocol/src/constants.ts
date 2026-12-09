/**
 * The numbers both ends of the live presence plane agree on (add-live-presence design D4-D9). The client and the
 * relay import these; nothing else defines them.
 */

export const PROTOCOL_VERSION = 1

/** The versions the relay accepts. It keeps N-1 for at least 14 days after a bump (design D7). */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly number[] = [1]

/** The WebSocket subprotocol a client offers first, before its ticket. */
export function subprotocolFor(version: number): string {
  return `kyumi.v${version}`
}

/** Reads the version back out of an offered subprotocol, or null for anything else. */
export function versionFromSubprotocol(value: string): number | null {
  const match = /^kyumi\.v([1-9][0-9]{0,2})$/.exec(value)
  return match ? Number(match[1]) : null
}

/** WebSocket close codes and what the client does on each (design D7). */
export const CLOSE = {
  /** Bad signature, type, issuer, audience or room: stop and report. */
  TICKET_REJECTED: 4400,
  /** Expired or not yet valid: get a new ticket and reconnect. */
  TICKET_EXPIRED: 4401,
  /** The backend refused a renewal: stop. */
  REVOKED: 4403,
  /** The same tab connected again: stop. */
  REPLACED: 4409,
  /** Protocol version not supported: ask for a reload. */
  PROTOCOL_UNSUPPORTED: 4426,
  /** Too many tabs or connection attempts for this user: stop until the next project open. */
  TOO_MANY: 4429,
  /** The kill switch is off: stop until the next project open. */
  DISABLED: 4503,
  POLICY: 1008,
  TOO_BIG: 1009,
} as const

export type CloseCode = (typeof CLOSE)[keyof typeof CLOSE]

/** Transport and abuse limits. They are not product policy (CLAUDE.md rule 5). */
export const LIMITS = {
  MAX_FRAME_BYTES: 4096,
  CURSOR_PER_SECOND: 30,
  PRESENCE_PER_SECOND: 5,
  TOTAL_PER_SECOND: 40,
  ROOM_CURSORS_PER_SECOND: 400,
  MAX_SESSIONS_PER_USER: 5,
  /** Connections that send and receive cursors; later joiners get presence only. */
  MAX_CURSOR_CONNECTIONS: 50,
  MAX_STRIKES: 3,
  MAX_CURSOR_HZ: 15,
  /** Cursor frames per second a room's senders on one location share between them. */
  CURSOR_HZ_BUDGET: 300,
  MAX_RENDERED_CURSORS: 20,
  MAX_TICKET_CHARS: 2048,
} as const

/** Liveness and lease timing (design D4, D6). */
export const TIMING = {
  PING_INTERVAL_MS: 5_000,
  LIVENESS_TTL_MS: 14_000,
  HEARTBEAT_INTERVAL_MS: 10_000,
  SWEEP_THROTTLE_MS: 1_000,
  HIDDEN_CLOSE_MS: 60_000,
  IDLE_AFTER_MS: 60_000,
  TICKET_REUSE_MIN_REMAINING_MS: 15_000,
  DEADLINE_GRACE_S: 5,
  LEEWAY_IAT_NBF_S: 10,
  LEEWAY_EXP_S: 5,
  MAX_BACKOFF_MS: 30_000,
  BREAKER_FAILURES: 5,
  BREAKER_RESET_MS: 300_000,
  PAUSED_CHIP_DEBOUNCE_MS: 10_000,
  /** Presence patches leave a client at most this often (the relay allows 5/s), the latest always winning. */
  PRESENCE_MIN_INTERVAL_MS: 250,
  /** A socket that opened but got no welcome by then is replaced. */
  WELCOME_TIMEOUT_MS: 10_000,
  CURSOR_FADE_MS: 5_000,
  RENEW_RETRY_MS: [2_000, 4_000, 8_000],
  /**
   * A client sends one renewal per new ticket, at most every 12 s (0.4 of the 30 s minimum lease). A renewal sooner
   * than this after the last one is a strike and is not verified, so replaying a ticket cannot keep a room busy.
   */
  REAUTH_MIN_INTERVAL_MS: 5_000,
} as const

/** The auto-response pair the relay answers without waking (design D6). */
export const PING = 'ping'
export const PONG = 'pong'

/** 2D positions are integers 0..QUANT_MAX of the sheet's width and height. */
export const QUANT_MAX = 10_000

/** The cursor rate a room announces for a location with this many senders (design D8). */
export function cursorHzFor(activeSenders: number): number {
  const senders = Math.max(1, Math.floor(activeSenders))
  return Math.max(1, Math.min(LIMITS.MAX_CURSOR_HZ, Math.floor(LIMITS.CURSOR_HZ_BUDGET / senders)))
}
