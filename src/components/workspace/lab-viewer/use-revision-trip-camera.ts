// The camera across a revision trip (card 5.11c; CC131, PK9 A, 2.56): "‹ Back to Rev M", and the browser's Back, open
// rev M in the exact camera the person left it in (Onshape and SOLIDWORKS keep the view when you come back).
//
// - Each arrival of a trip (Open rev N, the browser's Forward, a trip from a trip, a reload on rev N) reads the camera
//   of rev M's model, but only while that model is the one on screen (2.56: `get()` is null otherwise, and a trip from
//   a trip or a reload shows another model or none): the read goes to the trip's own history entry (`keepHomeCamera`),
//   so Back and a reload find it. Nothing read: the camera already kept stays.
// - The way back (no trip on show, the viewer moving to rev M's model) opens rev M in that camera; any other move
//   opens in the new-model camera (rev N, and the trip from a trip, PK9 A).

import { useLayoutEffect, useMemo, useRef } from 'react'
import type { CameraState } from '@kyumi-ai/cad-engine'

import type { LabViewerCameraPort } from './lab-viewer-context'

export interface RevisionTripCamera {
  /** A new value on each arrival of the trip (the trip's `arrival`). */
  arrival: string
  /** Rev M's model: where the way back goes. */
  homeFileVersionId: string
  /** The camera the trip's entry holds, if any (a reload on rev N finds it there). */
  homeCamera?: CameraState | null
  /** Writes the camera read on leaving rev M into the trip's entry. */
  keepHomeCamera?: (camera: CameraState) => void
}

export function useRevisionTripCamera(trip: RevisionTripCamera | null): LabViewerCameraPort {
  const reader = useRef<((fileVersionId: string) => CameraState | null) | null>(null)
  // The camera rev M was left in, for the model it belongs to.
  const home = useRef<{ fileVersionId: string; camera: CameraState | null } | null>(null)
  const onTrip = useRef(Boolean(trip))
  const handed = useRef<string | null>(null)
  const arrival = trip ? JSON.stringify([trip.arrival, trip.homeFileVersionId]) : null
  const latest = useRef(trip)
  useLayoutEffect(() => {
    latest.current = trip
    onTrip.current = Boolean(trip)
  })
  // A layout effect: it runs before the viewer's own load of rev N starts (a passive effect, then async reads), so
  // the model on screen is still rev M's when the person has just left it.
  useLayoutEffect(() => {
    if (!arrival) {
      handed.current = null
      return
    }
    if (handed.current === arrival) return
    handed.current = arrival
    const shown = latest.current
    if (!shown) return
    let read: CameraState | null = null
    try {
      read = reader.current?.(shown.homeFileVersionId) ?? null
    } catch (error) {
      ;(globalThis.reportError ?? console.error)(error)
    }
    if (read) {
      home.current = { fileVersionId: shown.homeFileVersionId, camera: read }
      try { shown.keepHomeCamera?.(read) } catch (error) { (globalThis.reportError ?? console.error)(error) }
      return
    }
    // Rev M is not on screen (a reload on rev N, a trip from a trip): keep what this viewer or the entry already knew.
    if (home.current?.fileVersionId !== shown.homeFileVersionId) {
      home.current = { fileVersionId: shown.homeFileVersionId, camera: shown.homeCamera ?? null }
    } else if (!home.current.camera && shown.homeCamera) {
      home.current = { fileVersionId: shown.homeFileVersionId, camera: shown.homeCamera }
    }
  }, [arrival])
  return useMemo<LabViewerCameraPort>(() => ({
    cameraFor(fileVersionId) {
      if (onTrip.current) return null
      const kept = home.current
      return kept && kept.fileVersionId === fileVersionId ? kept.camera : null
    },
    onReader(read) { reader.current = read },
  }), [])
}
