/**
 * Paces this tab's pointer (add-live-presence D7, spec live-cursors): at most one frame per displayed frame and per
 * room rate, only while the pointer moved, only while someone shares the location, and always a final frame when
 * the pointer comes to rest. Framework-free; the clock and frame scheduler are injected.
 */
import type { Cursor2d, Cursor3d, CursorPayload } from '@kyumi-ai/realtime-protocol'

export interface CursorSenderDeps {
  now: () => number
  requestFrame: (callback: () => void) => unknown
  cancelFrame: (handle: unknown) => void
  setTimeout: (callback: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
  send: (cursor: CursorPayload) => void
}

/** A 3D point moves less than this (mm) and counts as still. */
const MIN_3D_MOVE_MM = 0.05

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** The cursor as sent: 3D points rounded to the micrometre, so the wire stays small. */
function normalized(cursor: Cursor2d | Cursor3d): Cursor2d | Cursor3d {
  if (cursor.surf === '2d') return cursor
  const point = (p: [number, number, number]): [number, number, number] => [round3(p[0]), round3(p[1]), round3(p[2])]
  return { ...cursor, w: point(cursor.w), ...(cursor.pl ? { pl: point(cursor.pl) } : {}) }
}

function samePlace(a: CursorPayload, b: CursorPayload): boolean {
  if (a === null || b === null) return a === b
  if (a.surf !== b.surf || a.fv !== b.fv) return false
  if (a.surf === '2d' && b.surf === '2d') return a.pg === b.pg && a.x === b.x && a.y === b.y
  if (a.surf === '3d' && b.surf === '3d') {
    if (a.part !== b.part || a.k !== b.k || a.i !== b.i || a.gen !== b.gen) return false
    return Math.hypot(a.w[0] - b.w[0], a.w[1] - b.w[1], a.w[2] - b.w[2]) < MIN_3D_MOVE_MM
  }
  return false
}

export class CursorSender {
  private latest: CursorPayload = null
  private lastSent: CursorPayload = null
  private lastSentAt = Number.NEGATIVE_INFINITY
  private frame: unknown = null
  private trailing: unknown = null
  private open = false
  private hz = 15
  private readonly deps: CursorSenderDeps

  constructor(deps: CursorSenderDeps) {
    this.deps = deps
  }

  /** Whether a cursor would be sent now: someone shares the location, cursors are on, sharing is on. */
  get isOpen(): boolean {
    return this.open
  }

  /** Opens or closes the gate (someone shares the location, cursors are on, sharing is on) and sets the rate. */
  setGate(open: boolean, hz: number): void {
    this.hz = Math.max(1, hz)
    if (open === this.open) return
    this.open = open
    if (!open) {
      this.cancel()
      // Whoever shared the location left or stopped receiving: start fresh when the gate opens again. The pointer
      // is not tracked while the gate is closed, so its last place is stale and must not be sent on reopening.
      this.lastSent = null
      this.latest = null
    } else if (this.latest !== null) {
      this.schedule()
    }
  }

  /** The pointer's latest place, or null when it left the drawing or model. */
  update(cursor: CursorPayload): void {
    this.latest = cursor === null ? null : normalized(cursor)
    if (!this.open) return
    if (this.latest === null) {
      // Leaving is sent at once, once.
      this.cancel()
      if (this.lastSent !== null) this.emit(null)
      return
    }
    this.schedule()
  }

  dispose(): void {
    this.cancel()
    this.open = false
  }

  private schedule(): void {
    if (this.frame !== null) return
    this.frame = this.deps.requestFrame(() => {
      this.frame = null
      this.flush()
    })
  }

  private flush(): void {
    if (!this.open || this.latest === null || samePlace(this.latest, this.lastSent)) return
    const interval = 1000 / this.hz
    const wait = this.lastSentAt + interval - this.deps.now()
    if (wait <= 0) {
      this.emit(this.latest)
      return
    }
    // Too soon: send the position the pointer comes to rest at once the room's rate allows.
    if (this.trailing === null) {
      this.trailing = this.deps.setTimeout(() => {
        this.trailing = null
        this.flush()
      }, wait)
    }
  }

  private emit(cursor: CursorPayload): void {
    this.lastSent = cursor
    this.lastSentAt = this.deps.now()
    this.deps.send(cursor)
  }

  private cancel(): void {
    if (this.frame !== null) this.deps.cancelFrame(this.frame)
    if (this.trailing !== null) this.deps.clearTimeout(this.trailing)
    this.frame = null
    this.trailing = null
  }
}
