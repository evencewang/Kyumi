/** Wire types for protocol v1 (add-live-presence design D7). Identities are ids only: never names or emails. */

export type Surface = '2d' | '3d'

export type PresenceStatus = 'active' | 'idle' | 'away'

export type EntityKind = 'face' | 'edge' | 'vertex'

export type Vec3 = [number, number, number]

/** Where someone is: the file, its displayed version, the surface and (2D) the sheet in view. */
export interface PresenceLocation {
  file: string
  fv: string
  surf: Surface
  /** 1-based sheet for 2D; null for 3D. */
  page: number | null
}

/** A position on a sheet, as integers 0..10000 of the sheet's width and height. */
export interface Cursor2d {
  surf: '2d'
  fv: string
  pg: number
  x: number
  y: number
}

/** A point on the model in source millimetres, with the part and entity when the pick named one. */
export interface Cursor3d {
  surf: '3d'
  fv: string
  gen: string | null
  part?: string
  k?: EntityKind
  i?: number
  /** The point in the part's own frame; present only when part is. */
  pl?: Vec3
  /** The point in the model frame; always present. */
  w: Vec3
}

/** null means the pointer left the drawing or model. */
export type CursorPayload = Cursor2d | Cursor3d | null

export type ClientFrame =
  | { v: number; t: 'presence'; loc?: PresenceLocation | null; st?: PresenceStatus }
  | { v: number; t: 'cursor'; c: CursorPayload }
  | { v: number; t: 'reauth'; ticket: string }
  | { v: number; t: 'hb' }
  | { v: number; t: 'leave' }

export type ClientFrameType = ClientFrame['t']

export interface PeerState {
  conn: string
  uid: string
  loc: PresenceLocation | null
  st: PresenceStatus
  /** False for presence-only joiners beyond the cursor cap. */
  cursors: boolean
}

export interface RoomLimits {
  cursorHz: number
  cursorsEnabled: boolean
}

export type ServerFrame =
  | { v: number; t: 'welcome'; self: { conn: string; uid: string }; peers: PeerState[]; limits: RoomLimits }
  | { v: number; t: 'presence.join'; peer: PeerState }
  | { v: number; t: 'presence.update'; conn: string; uid: string; loc?: PresenceLocation | null; st?: PresenceStatus }
  | { v: number; t: 'presence.leave'; conn: string; uid: string }
  | { v: number; t: 'cursor'; conn: string; uid: string; c: CursorPayload }
  | { v: number; t: 'limits'; cursorHz: number }
  | { v: number; t: 'error'; code: 'rate_limited' | 'bad_frame' }

export type ServerFrameType = ServerFrame['t']
