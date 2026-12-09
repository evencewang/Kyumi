/**
 * Glue between one PresenceSession, the cursor sender and the viewer's choices (add-live-presence D7, D11). A tiny
 * external store: React reads it with useSyncExternalStore, and nothing here imports React.
 */
import {
  LIMITS,
  cursorInterestKey,
  locationInterestKey,
  type CursorPayload,
  type PeerState,
  type PresenceLocation,
} from '@kyumi-ai/realtime-protocol'
import type { PresenceFileResolver, PresenceMemberResolver, PresenceParticipant, RemoteCursor } from '../types'
import { CursorSender, type CursorSenderDeps } from './cursor-sender'
import type { PresencePreferences } from './preferences'
import { PresenceSession, type PresenceSessionOptions, type PresenceSessionState } from './presence-session'
import { hasCoPresence, rosterCursors, rosterParticipants, rosterUids, type RosterViewOptions } from './roster'

export interface PresenceStoreOptions extends Omit<PresenceSessionOptions, 'onChange'> {
  ownUid: string
  resolveMember: PresenceMemberResolver
  /** Called (at most once per unknown id) when someone in the room is not in the member list yet. */
  refreshMembers: () => void
  preferences: PresencePreferences
  sender: Omit<CursorSenderDeps, 'send'>
  writePreferences: (patch: Partial<Pick<PresencePreferences, 'hideCursors' | 'sharePointer'>>) => void
}

export interface PresenceSnapshot {
  session: PresenceSessionState
  preferences: PresencePreferences
  /** Where this tab is, for "another revision" in the avatar stack. */
  location: PresenceLocation | null
  /** Bumped when the member or file list changes, so labels are recomputed. */
  labelsVersion: number
  /** Whether this tab's pointer would be sent now (someone shares the location): a 3D viewer reads it only then. */
  pointerWanted: boolean
}

export class PresenceStore {
  private readonly options: PresenceStoreOptions
  private readonly session: PresenceSession
  private readonly sender: CursorSender
  private readonly listeners = new Set<() => void>()
  private snapshot: PresenceSnapshot
  private locationOwner: symbol | null = null
  private resolveMember: PresenceMemberResolver
  private resolveFileName: PresenceFileResolver = () => null
  private readonly requestedUids = new Set<string>()
  private lastPeers: ReadonlyMap<string, PeerState> | null = null
  private participantsCache: { key: unknown[]; value: PresenceParticipant[] } | null = null

  constructor(options: PresenceStoreOptions) {
    this.options = options
    this.resolveMember = options.resolveMember
    this.session = new PresenceSession({ ...options, onChange: () => this.onSessionChange() })
    this.sender = new CursorSender({ ...options.sender, send: (cursor) => this.session.sendCursor(cursor) })
    this.snapshot = {
      session: this.session.getState(),
      preferences: options.preferences,
      location: null,
      labelsVersion: 0,
      pointerWanted: false,
    }
  }

  start(): void {
    this.session.start()
  }

  stop(): void {
    this.sender.dispose()
    this.session.stop('left')
  }

  accessRevoked(): void {
    this.session.accessRevoked()
  }

  streamReconnected(): void {
    this.session.streamReconnected()
  }

  noteInput(): void {
    this.session.noteInput()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = (): PresenceSnapshot => this.snapshot

  setResolvers(resolveMember: PresenceMemberResolver, resolveFileName: PresenceFileResolver): void {
    if (resolveMember === this.resolveMember && resolveFileName === this.resolveFileName) return
    this.resolveMember = resolveMember
    this.resolveFileName = resolveFileName
    this.update({ labelsVersion: this.snapshot.labelsVersion + 1 })
  }

  fileName(fileId: string): string | null {
    return this.resolveFileName(fileId)
  }

  /** Report where this tab is. `owner` is the reporting view, so only the last reporter can clear it. */
  setLocation(loc: PresenceLocation, owner: symbol): void {
    this.locationOwner = owner
    this.applyLocation(loc)
  }

  clearLocation(owner: symbol): void {
    if (this.locationOwner !== owner) return
    this.locationOwner = null
    this.applyLocation(null)
  }

  /** Whether a pointer report would be sent now: the drawing skips measuring the pointer otherwise. */
  wantsPointer(): boolean {
    return this.sender.isOpen
  }

  publishCursor(cursor: CursorPayload): void {
    if (!this.snapshot.preferences.sharePointer) return
    this.sender.update(cursor)
  }

  setHideCursors(hideCursors: boolean): void {
    this.options.writePreferences({ hideCursors })
    this.update({ preferences: { ...this.snapshot.preferences, hideCursors } })
  }

  setSharePointer(sharePointer: boolean): void {
    this.options.writePreferences({ sharePointer })
    if (!sharePointer) this.sender.update(null)
    this.update({ preferences: { ...this.snapshot.preferences, sharePointer } })
    this.updateGate()
  }

  /** Each person once; recomputed only when the people, the labels or the choices change, not per cursor. */
  participants(snapshot: PresenceSnapshot = this.snapshot): PresenceParticipant[] {
    const key = [snapshot.session.roster.peers, snapshot.labelsVersion, snapshot.preferences.debugSelf, this.resolveMember]
    const cached = this.participantsCache
    if (cached && cached.key.every((part, index) => part === key[index])) return cached.value
    const value = rosterParticipants(snapshot.session.roster, this.viewOptions(snapshot))
    this.participantsCache = { key, value }
    return value
  }

  cursorsFor(interestKey: string, snapshot: PresenceSnapshot = this.snapshot): RemoteCursor[] {
    if (snapshot.preferences.hideCursors || snapshot.session.status !== 'live') return []
    return rosterCursors(snapshot.session.roster, interestKey, this.viewOptions(snapshot))
  }

  /** Whether anyone's cursor is on this location: no allocation, for a cheap per-notify check. */
  hasCursorsOn(interestKey: string): boolean {
    const { session, preferences } = this.snapshot
    if (preferences.hideCursors || session.status !== 'live') return false
    for (const [conn, entry] of session.roster.cursors) {
      const peer = session.roster.peers.get(conn)
      if (!peer || (!preferences.debugSelf && peer.uid === this.options.ownUid)) continue
      if (cursorInterestKey(entry.c) === interestKey) return true
    }
    return false
  }

  private applyLocation(loc: PresenceLocation | null): void {
    this.session.setLocation(loc)
    if (loc !== this.snapshot.location) this.update({ location: loc })
    this.updateGate()
  }

  private viewOptions(snapshot: PresenceSnapshot): RosterViewOptions {
    return { ownUid: this.options.ownUid, debugSelf: snapshot.preferences.debugSelf, resolveMember: this.resolveMember }
  }

  private onSessionChange(): void {
    this.update({ session: this.session.getState() })
    this.updateGate()
    const peers = this.snapshot.session.roster.peers
    if (peers !== this.lastPeers) {
      this.lastPeers = peers
      this.requestUnknownMembers()
    }
  }

  private updateGate(): void {
    const { roster, status } = this.snapshot.session
    const key = locationInterestKey(this.snapshot.location)
    const open = status === 'live'
      && key !== null
      && this.snapshot.preferences.sharePointer
      && hasCoPresence(roster, key, this.viewOptions(this.snapshot))
    this.sender.setGate(open, roster.limits.cursorHz || LIMITS.MAX_CURSOR_HZ)
    if (open !== this.snapshot.pointerWanted) this.update({ pointerWanted: open })
  }

  private requestUnknownMembers(): void {
    let missing = false
    for (const uid of rosterUids(this.snapshot.session.roster)) {
      if (uid === this.options.ownUid || this.requestedUids.has(uid) || this.resolveMember(uid)) continue
      this.requestedUids.add(uid)
      missing = true
    }
    if (missing) this.options.refreshMembers()
  }

  private update(patch: Partial<PresenceSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }
}
