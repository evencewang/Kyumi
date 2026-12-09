import type {
  Cursor2d,
  Cursor3d,
  EntityKind,
  PresenceLocation,
  PresenceStatus,
  Vec3,
} from '@kyumi-ai/realtime-protocol'
import type { PresenceFailureReason } from '@/lib/analytics'

export type { PresenceFailureReason }

/** Where the live connection stands. `off` means presence is not available here at all. */
export type PresenceConnectionStatus = 'off' | 'connecting' | 'live' | 'paused' | 'stopped'

/** Why a session stopped for good (until the project is opened again). */
export type PresenceStopReason =
  | 'left'
  | 'revoked'
  | 'disabled'
  | 'replaced'
  | 'protocol_unsupported'
  | 'too_many'
  | 'ticket_rejected'

/** A person in the room, once however many tabs they have open. */
export interface PresenceParticipant {
  uid: string
  label: string
  initials: string
  color: string
  loc: PresenceLocation | null
  st: PresenceStatus
  tabs: number
}

/** A remote pointer to draw, with the sender's label and color. */
export interface RemoteCursor<C extends Cursor2d | Cursor3d = Cursor2d | Cursor3d> {
  key: string
  uid: string
  label: string
  color: string
  cursor: C
}

/**
 * Where this tab's pointer is on a 3D model, as the CAD viewer's `pointer` event reports it (millimetres; part, entity,
 * part-frame point and generation are null while the model is still being indexed).
 */
export interface ModelPointerReport {
  partId: string | null
  entity: { kind: EntityKind; index: number } | null
  pointLocalMm: Vec3 | null
  pointMm: Vec3
  generation: string | null
}

/** Someone else's 3D pointer as the CAD viewer draws it (its `remotePointers.set`). */
export interface ModelRemotePointer extends ModelPointerReport {
  key: string
  label: string
  colour: string
}

/** What the workspace knows about a member, from the organization member list. */
export interface PresenceMember {
  name: string
}

/** Resolves a user id to a member, or null when the member list does not have it. */
export type PresenceMemberResolver = (uid: string) => PresenceMember | null

/** Resolves a file id to its name from the project's file list, or null when it is not known yet. */
export type PresenceFileResolver = (fileId: string) => string | null
