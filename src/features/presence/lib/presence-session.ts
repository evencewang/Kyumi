/**
 * One tab's live presence connection to a project room (add-live-presence D4, D6, D7). Framework-free: the ticket
 * read, the socket, the clock, the timers and page visibility are injected, so every rule is tested with fakes.
 *
 * It fails open: whatever happens here, the caller only ever sees a status and a roster (empty when not live).
 * Nothing is thrown and nothing blocks the workspace. A hidden tab makes no requests: tickets are read and sockets
 * opened only while the page is shown.
 */
import {
  CLOSE,
  PING,
  PONG,
  PROTOCOL_VERSION,
  TIMING,
  encodeFrame,
  parseServerFrame,
  subprotocolFor,
  type ClientFrame,
  type CursorPayload,
  type PresenceLocation,
  type PresenceStatus,
} from '@kyumi-ai/realtime-protocol'
import type { VisibilityPort } from '@/features/_shared'
import type { PresenceConnectionStatus, PresenceFailureReason, PresenceStopReason } from '../types'
import { applyServerFrame, EMPTY_ROSTER, type RosterState } from './roster'

export interface TicketGrant {
  ticket: string
  url: string
  /** Unix ms. */
  expiresAt: number
  /** Unix ms. */
  renewAt: number
}

export type TicketOutcome =
  | { kind: 'granted'; grant: TicketGrant }
  /** The backend refused this person (401/403): access ended. */
  | { kind: 'forbidden' }
  /** Presence is not configured here, or the project is gone (404): stay off, quietly. */
  | { kind: 'off' }
  /** Network, timeout or 5xx: try again later. */
  | { kind: 'unavailable' }

export interface RealtimeSocket {
  send: (data: string) => void
  close: (code?: number, reason?: string) => void
}

export interface RealtimeSocketHandlers {
  onMessage: (data: string) => void
  onClose: (code: number) => void
}

export type OpenRealtimeSocket = (url: string, protocols: string[], handlers: RealtimeSocketHandlers) => RealtimeSocket

export interface PresenceTimers {
  setTimeout: (callback: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
  setInterval: (callback: () => void, ms: number) => unknown
  clearInterval: (handle: unknown) => void
}

export interface PresenceSessionOptions {
  fetchTicket: (signal: AbortSignal) => Promise<TicketOutcome>
  openSocket: OpenRealtimeSocket
  visibility: VisibilityPort
  timers: PresenceTimers
  now: () => number
  random: () => number
  onChange: () => void
  /** Reported at most once per reconnect cycle (a cycle ends when the room welcomes us). */
  onFailure: (reason: PresenceFailureReason) => void
  onSessionEnd: (stats: { maxPeers: number; seconds: number }) => void
}

export interface PresenceSessionState {
  status: PresenceConnectionStatus
  stopReason: PresenceStopReason | null
  roster: RosterState
  /** Unix ms when the session stopped being live, for the debounced "paused" chip; null while live. */
  notLiveSince: number | null
}

type PresencePatch = { loc?: PresenceLocation | null; st?: PresenceStatus }
type TimerName = 'renew' | 'reconnect' | 'hidden' | 'presence' | 'welcome'

const NORMAL_CLOSE = 1000
/** A client-side close: the room stopped answering or never welcomed us. */
const CLIENT_GAVE_UP = 4000

export class PresenceSession {
  private readonly options: PresenceSessionOptions
  private state: PresenceSessionState
  private socket: RealtimeSocket | null = null
  private grant: TicketGrant | null = null
  private fetching: AbortController | null = null
  private loc: PresenceLocation | null = null
  private st: PresenceStatus = 'active'
  private lastInputAt: number
  private lastPongAt = 0
  private welcomed = false
  private attempt = 0
  private expiredInARow = 0
  private failureReported = false
  private renewRetry = 0
  private pendingRenew = false
  private pendingPresence: PresencePatch | null = null
  /** Set while re-checking access after the event stream reported it revoked: a refusal then is not a failure. */
  private reverifying = false
  private lastPresenceAt = Number.NEGATIVE_INFINITY
  private liveSince: number | null = null
  private maxPeers = 0
  private ended = false
  private pingTimer: unknown = null
  private heartbeatTimer: unknown = null
  private readonly timers = new Map<TimerName, unknown>()
  private unsubscribeVisibility: (() => void) | null = null

  constructor(options: PresenceSessionOptions) {
    this.options = options
    this.lastInputAt = options.now()
    this.state = { status: 'connecting', stopReason: null, roster: EMPTY_ROSTER, notLiveSince: options.now() }
  }

  getState(): PresenceSessionState {
    return this.state
  }

  start(): void {
    this.unsubscribeVisibility = this.options.visibility.subscribe(() => this.onVisibilityChange())
    void this.connect()
  }

  /** Leave the room for good: the tab closed, navigated away, or the workspace unmounted. */
  stop(reason: PresenceStopReason = 'left'): void {
    if (this.isFinal()) {
      this.teardown()
      return
    }
    if (this.socket && this.welcomed && reason === 'left') this.sendFrame({ v: PROTOCOL_VERSION, t: 'leave' })
    this.endSession()
    this.closeSocket(NORMAL_CLOSE)
    this.teardown()
    this.setState({ status: 'stopped', stopReason: reason, roster: EMPTY_ROSTER })
  }

  /**
   * The project event stream reported that access ended. Close at once and ask the backend: a real revocation then
   * stops the session (403/404); a stream hiccup (a token refresh) just reconnects.
   */
  accessRevoked(): void {
    if (this.isFinal()) return
    this.grant = null
    this.reverifying = true
    this.dropConnection()
    void this.connect()
  }

  /** The project event stream connected again: the API is reachable, so a tripped breaker may try now. */
  streamReconnected(): void {
    if (this.isFinal() || this.socket || this.fetching || this.attempt < TIMING.BREAKER_FAILURES) return
    this.attempt = 0
    this.clearTimer('reconnect')
    void this.connect()
  }

  setLocation(loc: PresenceLocation | null): void {
    if (sameLocation(this.loc, loc)) return
    this.loc = loc
    this.queuePresence({ loc })
  }

  /** Any pointer, key or wheel input in the workspace. */
  noteInput(): void {
    this.lastInputAt = this.options.now()
    if (this.st === 'idle' && this.visible()) this.setOwnStatus('active')
  }

  sendCursor(cursor: CursorPayload): void {
    if (this.welcomed) this.sendFrame({ v: PROTOCOL_VERSION, t: 'cursor', c: cursor })
  }

  // --- connection -------------------------------------------------------------------------------------------------

  private async connect(): Promise<void> {
    if (this.isFinal() || this.socket || this.fetching) return
    if (!this.visible()) {
      // A hidden tab makes no requests; showing it again connects.
      this.setState({ status: 'paused' })
      return
    }
    this.setState({ status: this.state.status === 'paused' ? 'paused' : 'connecting' })
    let grant = this.grant
    if (!grant || grant.expiresAt - this.options.now() < TIMING.TICKET_REUSE_MIN_REMAINING_MS) {
      const outcome = await this.readTicket()
      if (!outcome || this.isFinal()) return
      if (outcome.kind === 'off') {
        this.teardown()
        this.setState({ status: 'off', roster: EMPTY_ROSTER })
        return
      }
      if (outcome.kind === 'forbidden') {
        // A revocation the event stream announced is the expected end, not a connection failure.
        if (!this.reverifying) this.reportFailure('ticket_forbidden')
        this.stop('revoked')
        return
      }
      this.reverifying = false
      if (outcome.kind === 'unavailable') {
        this.reportFailure('ticket_unavailable')
        this.scheduleReconnect()
        return
      }
      grant = outcome.grant
      this.grant = grant
    }
    if (!this.visible()) {
      this.setState({ status: 'paused' })
      return
    }
    this.openWith(grant)
  }

  /** Reads a ticket; null when the read was aborted meanwhile (a close, a stop). */
  private async readTicket(): Promise<TicketOutcome | null> {
    const controller = new AbortController()
    this.fetching = controller
    let outcome: TicketOutcome
    try {
      outcome = await this.options.fetchTicket(controller.signal)
    } catch {
      outcome = { kind: 'unavailable' }
    }
    if (this.fetching === controller) this.fetching = null
    return controller.signal.aborted ? null : outcome
  }

  private abortFetch(): void {
    this.fetching?.abort()
    this.fetching = null
  }

  private openWith(grant: TicketGrant): void {
    let socket: RealtimeSocket | null = null
    try {
      socket = this.options.openSocket(grant.url, [subprotocolFor(PROTOCOL_VERSION), grant.ticket], {
        onMessage: (data) => { if (this.socket === socket) this.onMessage(data) },
        onClose: (code) => { if (this.socket === socket) this.onClose(code) },
      })
    } catch {
      this.reportFailure('relay_unreachable')
      this.scheduleReconnect()
      return
    }
    this.socket = socket
    this.welcomed = false
    this.lastPongAt = this.options.now()
    // A socket that opened but is never welcomed (a stuck proxy, a dead room) is replaced.
    this.later('welcome', TIMING.WELCOME_TIMEOUT_MS, () => {
      if (this.welcomed || this.socket !== socket) return
      this.closeSocket(CLIENT_GAVE_UP)
      this.onClose(CLIENT_GAVE_UP)
    })
  }

  private onMessage(data: string): void {
    if (data === PONG) {
      this.lastPongAt = this.options.now()
      return
    }
    const frame = parseServerFrame(data)
    if (!frame) return
    const previous = this.state.roster
    const roster = applyServerFrame(previous, frame, this.options.now())
    if (frame.t === 'welcome') {
      this.welcomed = true
      this.clearTimer('welcome')
      this.attempt = 0
      this.expiredInARow = 0
      this.failureReported = false
      this.liveSince ??= this.options.now()
      this.setState({ status: 'live', stopReason: null, roster, notLiveSince: null })
      // The room learns where we are at once; later patches are paced.
      this.pendingPresence = null
      this.clearTimer('presence')
      this.lastPresenceAt = this.options.now()
      this.sendFrame({ v: PROTOCOL_VERSION, t: 'presence', loc: this.loc, st: this.effectiveStatus() })
      this.startTimers()
    } else if (roster !== previous) {
      this.setState({ roster })
    }
    if (frame.t === 'welcome' || frame.t === 'presence.join') {
      this.maxPeers = Math.max(this.maxPeers, new Set([...roster.peers.values()].map((peer) => peer.uid)).size)
    }
  }

  private onClose(code: number): void {
    const wasLive = this.welcomed
    this.socket = null
    this.welcomed = false
    // A renewal read in flight belongs to the dead connection; the reconnect reads its own ticket.
    this.abortFetch()
    this.stopTimers()
    this.setState({ roster: EMPTY_ROSTER, notLiveSince: this.state.notLiveSince ?? this.options.now() })
    switch (code) {
      case CLOSE.TICKET_REJECTED:
        this.reportFailure('ticket_rejected')
        this.stop('ticket_rejected')
        return
      case CLOSE.REVOKED:
        this.stop('revoked')
        return
      case CLOSE.REPLACED:
        this.stop('replaced')
        return
      case CLOSE.PROTOCOL_UNSUPPORTED:
        this.reportFailure('protocol_unsupported')
        this.stop('protocol_unsupported')
        return
      case CLOSE.TOO_MANY:
        this.reportFailure('too_many')
        this.stop('too_many')
        return
      case CLOSE.DISABLED:
        this.reportFailure('disabled')
        this.stop('disabled')
        return
      case CLOSE.TICKET_EXPIRED:
        // Get a fresh ticket and come straight back; repeated expiries back off like any failure.
        this.grant = null
        this.expiredInARow += 1
        if (this.expiredInARow <= 2) this.reconnectSoon()
        else this.scheduleReconnect()
        return
      default:
        if (this.isFinal()) return
        if (!this.visible()) {
          this.setState({ status: 'paused' })
          return
        }
        if (wasLive) this.reconnectSoon()
        else {
          this.reportFailure('relay_unreachable')
          this.scheduleReconnect()
        }
    }
  }

  /** A dropped live connection (deploy, restart, network blip): back within about a second, spread out. */
  private reconnectSoon(): void {
    this.setState({ status: 'connecting' })
    this.later('reconnect', Math.floor(this.options.random() * 1000), () => { void this.connect() })
  }

  private scheduleReconnect(): void {
    this.attempt += 1
    if (this.attempt >= TIMING.BREAKER_FAILURES) {
      // Stop trying until the tab is shown again, the event stream reconnects, or five minutes pass.
      this.setState({ status: 'paused' })
      this.later('reconnect', TIMING.BREAKER_RESET_MS, () => {
        this.attempt = 0
        void this.connect()
      })
      return
    }
    this.setState({ status: 'connecting' })
    const ceiling = Math.min(TIMING.MAX_BACKOFF_MS, 1000 * 2 ** this.attempt)
    this.later('reconnect', Math.floor(this.options.random() * ceiling), () => { void this.connect() })
  }

  /** Close this connection without announcing a leave or touching the session's final state. */
  private dropConnection(): void {
    this.abortFetch()
    this.closeSocket(NORMAL_CLOSE)
    this.welcomed = false
    this.stopTimers()
    this.setState({ roster: EMPTY_ROSTER, notLiveSince: this.state.notLiveSince ?? this.options.now() })
  }

  // --- timers -----------------------------------------------------------------------------------------------------

  /** The connection's own timers: keepalive, heartbeat and renewal. */
  private startTimers(): void {
    this.stopTimers()
    this.renewRetry = 0
    this.pendingRenew = false
    this.pingTimer = this.options.timers.setInterval(() => this.tick(), TIMING.PING_INTERVAL_MS)
    this.heartbeatTimer = this.options.timers.setInterval(() => this.heartbeat(), TIMING.HEARTBEAT_INTERVAL_MS)
    this.scheduleRenewal()
  }

  private stopTimers(): void {
    if (this.pingTimer !== null) this.options.timers.clearInterval(this.pingTimer)
    if (this.heartbeatTimer !== null) this.options.timers.clearInterval(this.heartbeatTimer)
    this.pingTimer = null
    this.heartbeatTimer = null
    this.clearTimer('renew')
    this.clearTimer('welcome')
    this.clearTimer('presence')
    this.pendingPresence = null
  }

  private later(name: TimerName, ms: number, callback: () => void): void {
    this.clearTimer(name)
    this.timers.set(name, this.options.timers.setTimeout(() => {
      this.timers.delete(name)
      callback()
    }, ms))
  }

  private clearTimer(name: TimerName): void {
    const handle = this.timers.get(name)
    if (handle === undefined) return
    this.options.timers.clearTimeout(handle)
    this.timers.delete(name)
  }

  private tick(): void {
    if (!this.socket) return
    const now = this.options.now()
    // No pong for a while on a shown tab: the connection is half-dead (a slept laptop). Replace it.
    if (this.visible() && now - this.lastPongAt > TIMING.LIVENESS_TTL_MS + TIMING.HEARTBEAT_INTERVAL_MS) {
      this.closeSocket(CLIENT_GAVE_UP)
      this.onClose(CLIENT_GAVE_UP)
      return
    }
    this.socket.send(PING)
    if (this.st === 'active' && this.visible() && now - this.lastInputAt >= TIMING.IDLE_AFTER_MS) {
      this.setOwnStatus('idle')
    }
  }

  /** While anyone else is in the room, a heartbeat lets the room notice and sweep a silent connection. */
  private heartbeat(): void {
    if (this.welcomed && this.state.roster.peers.size > 0) this.sendFrame({ v: PROTOCOL_VERSION, t: 'hb' })
  }

  private scheduleRenewal(): void {
    if (!this.grant) return
    this.later('renew', Math.max(0, this.grant.renewAt - this.options.now()), () => { void this.renew() })
  }

  private async renew(): Promise<void> {
    if (!this.welcomed) return
    if (!this.visible()) {
      // No requests from a hidden tab; renew when it is shown again, if still connected.
      this.pendingRenew = true
      return
    }
    const outcome = await this.readTicket()
    if (!outcome || !this.welcomed || this.isFinal()) return
    if (outcome.kind === 'granted') {
      this.renewRetry = 0
      this.grant = outcome.grant
      this.sendFrame({ v: PROTOCOL_VERSION, t: 'reauth', ticket: outcome.grant.ticket })
      this.scheduleRenewal()
      return
    }
    if (outcome.kind === 'forbidden') {
      this.stop('revoked')
      return
    }
    if (outcome.kind === 'off') {
      this.stop('disabled')
      return
    }
    // Unavailable: try again after about 2, 4 and 8 s; then the room closes us at expiry (4401) and we reconnect.
    const delays = TIMING.RENEW_RETRY_MS
    if (this.renewRetry < delays.length) {
      const delay = delays[this.renewRetry] + Math.floor(this.options.random() * 1000)
      this.renewRetry += 1
      this.later('renew', delay, () => { void this.renew() })
    }
  }

  // --- presence patches -------------------------------------------------------------------------------------------

  /**
   * Presence patches are paced to 4 a second, merged, with the latest always sent: the room drops anything over
   * 5 a second, and a lost final location would leave peers on the wrong sheet (design D7).
   */
  private queuePresence(patch: PresencePatch): void {
    if (!this.welcomed) return
    this.pendingPresence = { ...this.pendingPresence, ...patch }
    this.flushPresence()
  }

  private flushPresence(force = false): void {
    if (!this.welcomed || !this.pendingPresence) return
    const wait = this.lastPresenceAt + TIMING.PRESENCE_MIN_INTERVAL_MS - this.options.now()
    if (wait > 0 && !force) {
      if (!this.timers.has('presence')) this.later('presence', wait, () => this.flushPresence())
      return
    }
    const patch = this.pendingPresence
    this.pendingPresence = null
    this.clearTimer('presence')
    this.lastPresenceAt = this.options.now()
    this.sendFrame({ v: PROTOCOL_VERSION, t: 'presence', ...patch })
  }

  // --- visibility and status --------------------------------------------------------------------------------------

  private onVisibilityChange(): void {
    if (this.isFinal()) return
    if (!this.visible()) {
      if (this.welcomed) {
        // At once: a hidden tab's timers are throttled, so "away" must not wait for the pacer. One frame over
        // the pace is within the room's presence limit.
        this.pendingPresence = { ...this.pendingPresence, st: 'away' }
        this.flushPresence(true)
        this.sendFrame({ v: PROTOCOL_VERSION, t: 'cursor', c: null })
      }
      this.later('hidden', TIMING.HIDDEN_CLOSE_MS, () => {
        if (this.visible()) return
        this.clearTimer('reconnect')
        this.dropConnection()
        this.setState({ status: 'paused' })
      })
      return
    }
    this.clearTimer('hidden')
    this.lastInputAt = this.options.now()
    if (this.socket && this.welcomed) {
      this.st = 'active'
      this.queuePresence({ st: 'active' })
      if (this.pendingRenew) {
        this.pendingRenew = false
        void this.renew()
      }
      return
    }
    // Shown again: forget the breaker and connect now. The "paused" notice restarts its debounce.
    this.clearTimer('reconnect')
    this.attempt = 0
    if (!this.socket) this.setState({ status: 'connecting', notLiveSince: this.options.now() })
    void this.connect()
  }

  private setOwnStatus(st: PresenceStatus): void {
    if (this.st === st) return
    this.st = st
    this.queuePresence({ st })
  }

  private effectiveStatus(): PresenceStatus {
    return this.visible() ? this.st : 'away'
  }

  // --- helpers ----------------------------------------------------------------------------------------------------

  private visible(): boolean {
    return this.options.visibility.state() === 'visible'
  }

  private isFinal(): boolean {
    return this.state.status === 'stopped' || this.state.status === 'off'
  }

  private sendFrame(frame: ClientFrame): void {
    try {
      this.socket?.send(encodeFrame(frame))
    } catch {
      // A send on a closing socket: the close handler takes it from here.
    }
  }

  private closeSocket(code: number): void {
    const socket = this.socket
    this.socket = null
    try {
      socket?.close(code)
    } catch {
      // Already closed.
    }
  }

  private reportFailure(reason: PresenceFailureReason): void {
    if (this.failureReported) return
    this.failureReported = true
    this.options.onFailure(reason)
  }

  private endSession(): void {
    if (this.ended || this.liveSince === null) return
    this.ended = true
    this.options.onSessionEnd({
      maxPeers: this.maxPeers,
      seconds: Math.max(0, Math.round((this.options.now() - this.liveSince) / 1000)),
    })
  }

  private teardown(): void {
    this.abortFetch()
    this.stopTimers()
    for (const name of [...this.timers.keys()]) this.clearTimer(name)
    this.unsubscribeVisibility?.()
    this.unsubscribeVisibility = null
  }

  private setState(patch: Partial<PresenceSessionState>): void {
    const next = { ...this.state, ...patch }
    if (next.status === 'live') next.notLiveSince = null
    else if (next.notLiveSince === null) next.notLiveSince = this.options.now()
    this.state = next
    this.options.onChange()
  }
}

function sameLocation(a: PresenceLocation | null, b: PresenceLocation | null): boolean {
  if (a === null || b === null) return a === b
  return a.file === b.file && a.fv === b.fv && a.surf === b.surf && a.page === b.page
}
