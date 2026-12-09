import { createContext, use, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { interestKey, quantizePercent, type PresenceLocation } from '@kyumi-ai/realtime-protocol'
import { cursorFromPointerReport, remotePointersFrom, sameRemoteCursors } from './lib/model-pointers'
import type { PresenceSnapshot, PresenceStore } from './lib/presence-store'
import type { ModelPointerReport, ModelRemotePointer, RemoteCursor } from './types'

export const PresenceContext = createContext<PresenceStore | null>(null)

const NO_SNAPSHOT: PresenceSnapshot | null = null
const subscribeNothing = () => () => undefined

/** The room's store and its current snapshot, or nulls outside a PresenceProvider (other viewers). */
export function usePresenceSnapshot(): { store: PresenceStore | null; snapshot: PresenceSnapshot | null } {
  const store = use(PresenceContext)
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? subscribeNothing,
    store ? store.getSnapshot : () => NO_SNAPSHOT,
  )
  return { store, snapshot }
}

/**
 * Reports where this tab is while the caller shows a file. `undefined` means "not mine to report" (another view
 * owns the location), so a parent and a child viewer never overwrite each other. The view that reported last owns
 * the location; when it unmounts it clears it (the tab is then in the project with no file open), and a view that
 * no longer owns it cannot.
 */
export function usePresenceLocation(loc: PresenceLocation | undefined): void {
  const store = use(PresenceContext)
  const owner = useRef(Symbol('presence-location')).current
  const reported = loc !== undefined
  const file = loc?.file
  const fv = loc?.fv
  const surf = loc?.surf
  const page = loc?.page ?? null
  useEffect(() => {
    if (!store || !reported || !file || !fv || !surf) return
    store.setLocation({ file, fv, surf, page: surf === '2d' ? page ?? 1 : null }, owner)
  }, [store, owner, reported, file, fv, surf, page])
  // Cleared on unmount only: a sheet or revision change must not flash "no file" to the room in between.
  useEffect(() => () => { store?.clearLocation(owner) }, [store, owner])
}

export interface DrawingPresence {
  /** The local pointer on the drawing, or null when it left the sheets. Stable across renders. */
  onPointer: (place: { page: number; xPercent: number; yPercent: number } | null) => void
  /** Whether a pointer report would be sent now; the drawing skips measuring the pointer otherwise. */
  wantsPointer: () => boolean
  /** Whether anyone's cursor is on this file version: changes rarely, so the drawing re-renders rarely. */
  hasCursors: boolean
}

/**
 * Presence for a 2D drawing in the workspace: reports this tab's sheet and pointer. The others' cursors are drawn by
 * RemoteDrawingCursors, which alone re-renders at cursor rate. Null outside a PresenceProvider.
 */
export function useDrawingPresence(input: {
  fileId: string | null | undefined
  fileVersionId: string | null | undefined
  page: number | null
}): DrawingPresence | null {
  const store = use(PresenceContext)
  const fv = input.fileVersionId?.toLowerCase() ?? null
  usePresenceLocation(input.fileId && fv ? { file: input.fileId.toLowerCase(), fv, surf: '2d', page: input.page } : undefined)
  const key = fv ? interestKey(fv, '2d') : null
  const hasCursors = useSyncExternalStore(
    store?.subscribe ?? subscribeNothing,
    () => Boolean(store && key && store.hasCursorsOn(key)),
  )
  const onPointer = useCallback((place: { page: number; xPercent: number; yPercent: number } | null) => {
    if (!store || !fv) return
    store.publishCursor(place
      ? { surf: '2d', fv, pg: place.page, x: quantizePercent(place.xPercent), y: quantizePercent(place.yPercent) }
      : null)
  }, [store, fv])
  const wantsPointer = useCallback(() => Boolean(store?.wantsPointer()), [store])
  return useMemo(
    () => (store && fv ? { onPointer, wantsPointer, hasCursors } : null),
    [store, fv, onPointer, wantsPointer, hasCursors],
  )
}

export interface ModelPresence {
  /** Whether a pointer report would be sent now (someone shares this model): the viewer reads its pointer only then. */
  pointerWanted: boolean
  /** The viewer's pointer report, or null when the pointer left the model. Stable across renders. */
  onPointer: (report: ModelPointerReport | null) => void
  /**
   * Calls `draw` with the others' pointers on this file version now and whenever they change (an empty list when there
   * are none, cursors are hidden or the connection is not live); returns the unsubscribe. Stable across renders, and it
   * re-renders nothing: the viewer draws the pointers itself.
   */
  subscribePointers: (draw: (pointers: ModelRemotePointer[]) => void) => () => void
}

/**
 * Presence for a 3D model in the workspace (add-live-presence D12): this tab's pointer and the others' pointers on the
 * file version the viewer shows. The location is reported by the stage (WorkspaceViewerStage). Null outside a
 * PresenceProvider, and while `enabled` is false (a viewer kept hidden under 2D).
 */
export function useModelPresence(input: { fileVersionId: string | null | undefined; enabled?: boolean }): ModelPresence | null {
  const store = use(PresenceContext)
  const enabled = input.enabled !== false
  const fv = input.fileVersionId?.toLowerCase() ?? null
  const pointerWanted = useSyncExternalStore(
    store?.subscribe ?? subscribeNothing,
    () => Boolean(store && enabled && fv && store.getSnapshot().pointerWanted),
  )
  const onPointer = useCallback((report: ModelPointerReport | null) => {
    if (!store || !fv) return
    store.publishCursor(cursorFromPointerReport(report, fv))
  }, [store, fv])
  const subscribePointers = useCallback((draw: (pointers: ModelRemotePointer[]) => void) => {
    if (!store || !fv) return () => undefined
    const key = interestKey(fv, '3d')
    let last: RemoteCursor[] | null = null
    const push = () => {
      const cursors = store.cursorsFor(key)
      if (last && sameRemoteCursors(last, cursors)) return
      last = cursors
      draw(remotePointersFrom(cursors))
    }
    push()
    return store.subscribe(push)
  }, [store, fv])
  return useMemo(
    () => (store && fv && enabled ? { pointerWanted, onPointer, subscribePointers } : null),
    [store, fv, enabled, pointerWanted, onPointer, subscribePointers],
  )
}
