/**
 * The room as this tab sees it, rebuilt from relay frames (add-live-presence D7). Pure: every function returns a new
 * state, and a reconnect starts again from `EMPTY_ROSTER` so a stale roster is never shown as live.
 */
import {
  LIMITS,
  cursorInterestKey,
  locationInterestKey,
  type Cursor2d,
  type Cursor3d,
  type PeerState,
  type PresenceStatus,
  type RoomLimits,
  type ServerFrame,
} from '@kyumi-ai/realtime-protocol'
import { avatarColorFor, initialsFor } from '@/lib/author-utils'
import type { PresenceMemberResolver, PresenceParticipant, RemoteCursor } from '../types'

export interface RosterCursor {
  c: Cursor2d | Cursor3d
  at: number
}

export interface RosterState {
  self: { conn: string; uid: string } | null
  /** Other connections by conn id; never this tab. */
  peers: ReadonlyMap<string, PeerState>
  cursors: ReadonlyMap<string, RosterCursor>
  limits: RoomLimits
}

export const EMPTY_ROSTER: RosterState = {
  self: null,
  peers: new Map(),
  cursors: new Map(),
  limits: { cursorHz: LIMITS.MAX_CURSOR_HZ, cursorsEnabled: true },
}

function without<V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> {
  if (!map.has(key)) return map
  const next = new Map(map)
  next.delete(key)
  return next
}

export function applyServerFrame(state: RosterState, frame: ServerFrame, now: number): RosterState {
  switch (frame.t) {
    case 'welcome': {
      const peers = new Map<string, PeerState>()
      for (const peer of frame.peers) if (peer.conn !== frame.self.conn) peers.set(peer.conn, peer)
      return { self: frame.self, peers, cursors: new Map(), limits: frame.limits }
    }
    case 'presence.join': {
      if (frame.peer.conn === state.self?.conn) return state
      const peers = new Map(state.peers)
      peers.set(frame.peer.conn, frame.peer)
      return { ...state, peers, cursors: without(state.cursors, frame.peer.conn) }
    }
    case 'presence.update': {
      const current = state.peers.get(frame.conn)
      if (!current) return state
      const next: PeerState = {
        ...current,
        ...(frame.loc !== undefined ? { loc: frame.loc } : {}),
        ...(frame.st !== undefined ? { st: frame.st } : {}),
      }
      const peers = new Map(state.peers)
      peers.set(frame.conn, next)
      // A peer who moved to another file or surface no longer points where their last cursor was.
      const cursor = state.cursors.get(frame.conn)
      const moved = cursor && cursorInterestKey(cursor.c) !== locationInterestKey(next.loc)
      return { ...state, peers, cursors: moved ? without(state.cursors, frame.conn) : state.cursors }
    }
    case 'presence.leave':
      return { ...state, peers: without(state.peers, frame.conn), cursors: without(state.cursors, frame.conn) }
    case 'cursor': {
      if (!state.peers.has(frame.conn)) return state
      if (frame.c === null) return { ...state, cursors: without(state.cursors, frame.conn) }
      const cursors = new Map(state.cursors)
      cursors.set(frame.conn, { c: frame.c, at: now })
      return { ...state, cursors }
    }
    case 'limits':
      return { ...state, limits: { ...state.limits, cursorHz: frame.cursorHz } }
    default:
      return state
  }
}

export interface RosterViewOptions {
  /** This person's own user id: their other tabs are not shown as other people. */
  ownUid: string | null
  /** Staging check with one account: show your own other tabs as peers. */
  debugSelf: boolean
  resolveMember: PresenceMemberResolver
}

const STATUS_RANK: Record<PresenceStatus, number> = { active: 0, idle: 1, away: 2 }

function visiblePeer(peer: PeerState, options: RosterViewOptions): boolean {
  return options.debugSelf || peer.uid !== options.ownUid
}

/** A label for a person: their name, else "Someone". Never an email address. */
export function participantLabel(uid: string, resolveMember: PresenceMemberResolver): string {
  const name = resolveMember(uid)?.name?.trim()
  return name && !name.includes('@') ? name : 'Someone'
}

/** The color for a person's avatar and cursor, stable for their user id. */
export function participantColor(uid: string): string {
  return avatarColorFor(uid)
}

/** Each person once, at their most active tab's location, most active first. */
export function rosterParticipants(state: RosterState, options: RosterViewOptions): PresenceParticipant[] {
  const byUid = new Map<string, { best: PeerState; tabs: number }>()
  for (const peer of state.peers.values()) {
    if (!visiblePeer(peer, options)) continue
    const seen = byUid.get(peer.uid)
    if (!seen) byUid.set(peer.uid, { best: peer, tabs: 1 })
    else {
      seen.tabs += 1
      if (STATUS_RANK[peer.st] < STATUS_RANK[seen.best.st]) seen.best = peer
    }
  }
  const participants: PresenceParticipant[] = []
  for (const [uid, { best, tabs }] of byUid) {
    const label = participantLabel(uid, options.resolveMember)
    participants.push({
      uid,
      label,
      initials: label === 'Someone' ? '?' : initialsFor(label),
      color: participantColor(uid),
      loc: best.loc,
      st: best.st,
      tabs,
    })
  }
  return participants.sort((a, b) => STATUS_RANK[a.st] - STATUS_RANK[b.st] || a.label.localeCompare(b.label))
}

/** The remote pointers on one location, newest first, at most 20 (spec live-cursors). */
export function rosterCursors(
  state: RosterState,
  interestKey: string,
  options: RosterViewOptions,
): RemoteCursor[] {
  const list: Array<RemoteCursor & { at: number }> = []
  for (const [conn, entry] of state.cursors) {
    const peer = state.peers.get(conn)
    if (!peer || !visiblePeer(peer, options) || cursorInterestKey(entry.c) !== interestKey) continue
    list.push({
      key: conn,
      uid: peer.uid,
      label: participantLabel(peer.uid, options.resolveMember),
      color: participantColor(peer.uid),
      cursor: entry.c,
      at: entry.at,
    })
  }
  list.sort((a, b) => b.at - a.at)
  return list.slice(0, LIMITS.MAX_RENDERED_CURSORS).map((entry) => ({
    key: entry.key,
    uid: entry.uid,
    label: entry.label,
    color: entry.color,
    cursor: entry.cursor,
  }))
}

/** Whether anyone else is on this location with cursors on: the gate for sending ours. */
export function hasCoPresence(state: RosterState, interestKey: string, options: RosterViewOptions): boolean {
  if (!state.limits.cursorsEnabled) return false
  for (const peer of state.peers.values()) {
    if (peer.cursors && visiblePeer(peer, options) && locationInterestKey(peer.loc) === interestKey) return true
  }
  return false
}

/** User ids in the room the member list may not know yet. */
export function rosterUids(state: RosterState): string[] {
  return [...new Set([...state.peers.values()].map((peer) => peer.uid))]
}
