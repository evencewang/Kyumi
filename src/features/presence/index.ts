// Public API of the live presence slice (add-live-presence). The composition root (Workspace.tsx) mounts the
// provider; neutral composition components report location and draw remote cursors through the hooks. Outside a
// provider every hook returns null, so other viewers are unchanged.
export { PresenceAvatarStack } from './components/PresenceAvatarStack'
export { RemoteCursorsLayer, type RemoteCursorMark } from './components/RemoteCursorsLayer'
export { RemoteDrawingCursors, type PlaceOnSurface } from './components/RemoteDrawingCursors'
export { PresenceProvider, type PresenceProviderProps } from './presence-provider'
export {
  useDrawingPresence,
  useModelPresence,
  usePresenceLocation,
  type DrawingPresence,
  type ModelPresence,
} from './presence-context'
export type {
  ModelPointerReport,
  ModelRemotePointer,
  PresenceConnectionStatus,
  PresenceFileResolver,
  PresenceMember,
  PresenceMemberResolver,
  PresenceParticipant,
  PresenceStopReason,
  RemoteCursor,
} from './types'
