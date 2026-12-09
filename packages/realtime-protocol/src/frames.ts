/**
 * Hand-written guards for protocol v1 frames (design D7, D8). Parsing builds a fresh object with only the known
 * fields, so an unknown or spoofed field (a claimed uid, a name) can never pass through. Unknown frame types are
 * ignored, not rejected, so a newer client can talk to an older relay.
 */
import { LIMITS, QUANT_MAX, SUPPORTED_PROTOCOL_VERSIONS } from './constants'
import type {
  ClientFrame,
  Cursor2d,
  Cursor3d,
  CursorPayload,
  EntityKind,
  PeerState,
  PresenceLocation,
  PresenceStatus,
  RoomLimits,
  ServerFrame,
  Vec3,
} from './types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Printable ASCII, used for engine part paths and bundle generations. */
const PRINTABLE = /^[\x20-\x7e]+$/
const TICKET = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const CONN = /^[A-Za-z0-9_-]{1,32}$/
const MAX_PART_CHARS = 160
const MAX_GEN_CHARS = 128
const MAX_SHEET = 10_000
const MAX_ENTITY_INDEX = 10_000_000
const MAX_COORD_MM = 1e7

const STATUSES: readonly PresenceStatus[] = ['active', 'idle', 'away']
const KINDS: readonly EntityKind[] = ['face', 'edge', 'vertex']
const CLIENT_TYPES = new Set(['presence', 'cursor', 'reauth', 'hb', 'leave'])

export type ClientFrameResult =
  | { kind: 'frame'; frame: ClientFrame }
  /** A type this version does not know: ignore it, no strike. */
  | { kind: 'ignored' }
  /** A frame that breaks the rules: a strike. */
  | { kind: 'invalid'; reason: 'too_big' | 'malformed' | 'unsupported_version' | 'invalid_field' }

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

function isIntIn(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function isPrintable(value: unknown, maxChars: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxChars && PRINTABLE.test(value)
}

function readVec3(value: unknown): Vec3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null
  for (const n of value) {
    if (typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > MAX_COORD_MM) return null
  }
  return [value[0] as number, value[1] as number, value[2] as number]
}

/** A location, or undefined when the value is not one. null is a valid "nowhere". */
export function readLocation(value: unknown): PresenceLocation | null | undefined {
  if (value === null) return null
  if (!isObject(value)) return undefined
  if (!isUuid(value.file) || !isUuid(value.fv)) return undefined
  if (value.surf === '2d') {
    if (!isIntIn(value.page, 1, MAX_SHEET)) return undefined
    return { file: value.file.toLowerCase(), fv: value.fv.toLowerCase(), surf: '2d', page: value.page }
  }
  if (value.surf === '3d') {
    if (value.page !== null && value.page !== undefined) return undefined
    return { file: value.file.toLowerCase(), fv: value.fv.toLowerCase(), surf: '3d', page: null }
  }
  return undefined
}

/** A cursor payload, or undefined when the value is not one. null means hidden. */
export function readCursor(value: unknown): CursorPayload | undefined {
  if (value === null) return null
  if (!isObject(value) || !isUuid(value.fv)) return undefined
  const fv = value.fv.toLowerCase()
  if (value.surf === '2d') {
    if (!isIntIn(value.pg, 1, MAX_SHEET) || !isIntIn(value.x, 0, QUANT_MAX) || !isIntIn(value.y, 0, QUANT_MAX)) {
      return undefined
    }
    const cursor: Cursor2d = { surf: '2d', fv, pg: value.pg, x: value.x, y: value.y }
    return cursor
  }
  if (value.surf === '3d') {
    const w = readVec3(value.w)
    if (!w) return undefined
    const gen = value.gen === null || value.gen === undefined ? null : value.gen
    if (gen !== null && !isPrintable(gen, MAX_GEN_CHARS)) return undefined
    const cursor: Cursor3d = { surf: '3d', fv, gen, w }
    // Strict: the entity and the part-local point only make sense with a part, and a kind needs its index.
    const hasEntity = value.k !== undefined || value.i !== undefined
    if (value.part === undefined) {
      if (hasEntity || value.pl !== undefined) return undefined
      return cursor
    }
    if (!isPrintable(value.part, MAX_PART_CHARS)) return undefined
    cursor.part = value.part
    if (hasEntity) {
      if (!KINDS.includes(value.k as EntityKind) || !isIntIn(value.i, 0, MAX_ENTITY_INDEX)) return undefined
      cursor.k = value.k as EntityKind
      cursor.i = value.i
    }
    if (value.pl !== undefined) {
      const pl = readVec3(value.pl)
      if (!pl) return undefined
      cursor.pl = pl
    }
    return cursor
  }
  return undefined
}

function utf8Length(text: string): number {
  // Every UTF-16 unit is at most 3 UTF-8 bytes, so short strings skip the encode.
  if (text.length * 3 <= LIMITS.MAX_FRAME_BYTES) return text.length
  return new TextEncoder().encode(text).length
}

/**
 * Parses one client frame for the relay. Never throws. `negotiatedVersion` is the version the connection agreed
 * in its subprotocol; when given, a frame of any other version is refused.
 */
export function parseClientFrame(raw: string, negotiatedVersion?: number): ClientFrameResult {
  if (raw.length > LIMITS.MAX_FRAME_BYTES || utf8Length(raw) > LIMITS.MAX_FRAME_BYTES) {
    return { kind: 'invalid', reason: 'too_big' }
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return { kind: 'invalid', reason: 'malformed' }
  }
  if (!isObject(value) || typeof value.t !== 'string') return { kind: 'invalid', reason: 'malformed' }
  if (
    typeof value.v !== 'number'
    || !SUPPORTED_PROTOCOL_VERSIONS.includes(value.v)
    || (negotiatedVersion !== undefined && value.v !== negotiatedVersion)
  ) {
    return { kind: 'invalid', reason: 'unsupported_version' }
  }
  const v = value.v
  if (!CLIENT_TYPES.has(value.t)) return { kind: 'ignored' }

  switch (value.t) {
    case 'hb':
      return { kind: 'frame', frame: { v, t: 'hb' } }
    case 'leave':
      return { kind: 'frame', frame: { v, t: 'leave' } }
    case 'reauth':
      if (typeof value.ticket !== 'string' || value.ticket.length > LIMITS.MAX_TICKET_CHARS || !TICKET.test(value.ticket)) {
        return { kind: 'invalid', reason: 'invalid_field' }
      }
      return { kind: 'frame', frame: { v, t: 'reauth', ticket: value.ticket } }
    case 'cursor': {
      const c = readCursor(value.c)
      if (c === undefined) return { kind: 'invalid', reason: 'invalid_field' }
      return { kind: 'frame', frame: { v, t: 'cursor', c } }
    }
    case 'presence': {
      const frame: ClientFrame & { t: 'presence' } = { v, t: 'presence' }
      if ('loc' in value) {
        const loc = readLocation(value.loc)
        if (loc === undefined) return { kind: 'invalid', reason: 'invalid_field' }
        frame.loc = loc
      }
      if ('st' in value) {
        if (!STATUSES.includes(value.st as PresenceStatus)) return { kind: 'invalid', reason: 'invalid_field' }
        frame.st = value.st as PresenceStatus
      }
      if (frame.loc === undefined && frame.st === undefined) return { kind: 'invalid', reason: 'invalid_field' }
      return { kind: 'frame', frame }
    }
    default:
      return { kind: 'ignored' }
  }
}

function readPeer(value: unknown): PeerState | null {
  if (!isObject(value) || typeof value.conn !== 'string' || !CONN.test(value.conn) || !isUuid(value.uid)) return null
  const loc = readLocation(value.loc)
  if (loc === undefined || !STATUSES.includes(value.st as PresenceStatus)) return null
  return {
    conn: value.conn,
    uid: value.uid.toLowerCase(),
    loc,
    st: value.st as PresenceStatus,
    cursors: value.cursors !== false,
  }
}

function readLimits(value: unknown): RoomLimits | null {
  if (!isObject(value) || !isIntIn(value.cursorHz, 1, 60) || typeof value.cursorsEnabled !== 'boolean') return null
  return { cursorHz: value.cursorHz, cursorsEnabled: value.cursorsEnabled }
}

/**
 * Parses one relay frame for the client: defensive, never throws, and returns null for anything it cannot use
 * (unknown types included), which the client ignores.
 */
export function parseServerFrame(raw: string): ServerFrame | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(value) || typeof value.v !== 'number' || typeof value.t !== 'string') return null
  const v = value.v
  switch (value.t) {
    case 'welcome': {
      const self = value.self
      if (!isObject(self) || typeof self.conn !== 'string' || !CONN.test(self.conn) || !isUuid(self.uid)) return null
      const limits = readLimits(value.limits)
      if (!limits || !Array.isArray(value.peers)) return null
      const peers: PeerState[] = []
      for (const item of value.peers) {
        const peer = readPeer(item)
        if (peer) peers.push(peer)
      }
      return { v, t: 'welcome', self: { conn: self.conn, uid: self.uid.toLowerCase() }, peers, limits }
    }
    case 'presence.join': {
      const peer = readPeer(value.peer)
      return peer ? { v, t: 'presence.join', peer } : null
    }
    case 'presence.update': {
      if (typeof value.conn !== 'string' || !CONN.test(value.conn) || !isUuid(value.uid)) return null
      const frame: ServerFrame & { t: 'presence.update' } = {
        v, t: 'presence.update', conn: value.conn, uid: value.uid.toLowerCase(),
      }
      if ('loc' in value) {
        const loc = readLocation(value.loc)
        if (loc === undefined) return null
        frame.loc = loc
      }
      if ('st' in value) {
        if (!STATUSES.includes(value.st as PresenceStatus)) return null
        frame.st = value.st as PresenceStatus
      }
      return frame
    }
    case 'presence.leave':
      if (typeof value.conn !== 'string' || !CONN.test(value.conn) || !isUuid(value.uid)) return null
      return { v, t: 'presence.leave', conn: value.conn, uid: value.uid.toLowerCase() }
    case 'cursor': {
      if (typeof value.conn !== 'string' || !CONN.test(value.conn) || !isUuid(value.uid)) return null
      const c = readCursor(value.c)
      if (c === undefined) return null
      return { v, t: 'cursor', conn: value.conn, uid: value.uid.toLowerCase(), c }
    }
    case 'limits':
      return isIntIn(value.cursorHz, 1, 60) ? { v, t: 'limits', cursorHz: value.cursorHz } : null
    case 'error':
      return value.code === 'rate_limited' || value.code === 'bad_frame' ? { v, t: 'error', code: value.code } : null
    default:
      return null
  }
}

/** Serializes a frame. The relay calls this once per inbound frame and sends the same string to every recipient. */
export function encodeFrame(frame: ClientFrame | ServerFrame): string {
  return JSON.stringify(frame)
}
