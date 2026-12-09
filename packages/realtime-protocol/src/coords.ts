import { QUANT_MAX } from './constants'
import type { CursorPayload, PresenceLocation, Surface } from './types'

/** A sheet percentage (0..100) as an integer 0..10000. */
export function quantizePercent(percent: number): number {
  if (!Number.isFinite(percent)) return 0
  const clamped = Math.min(100, Math.max(0, percent))
  return Math.round((clamped / 100) * QUANT_MAX)
}

/** An integer 0..10000 back to a sheet percentage (0..100). */
export function dequantizePercent(value: number): number {
  return (Math.min(QUANT_MAX, Math.max(0, value)) / QUANT_MAX) * 100
}

/**
 * The interest key cursors are routed by: the file version and the surface. A 2D drawing is one continuous stack of
 * sheets, so the sheet travels in the cursor and is drawn wherever that sheet is rendered, not routed on.
 */
export function interestKey(fv: string, surf: Surface): string {
  return `${fv.toLowerCase()}|${surf}`
}

export function locationInterestKey(loc: PresenceLocation | null | undefined): string | null {
  return loc ? interestKey(loc.fv, loc.surf) : null
}

export function cursorInterestKey(cursor: CursorPayload): string | null {
  return cursor ? interestKey(cursor.fv, cursor.surf) : null
}
