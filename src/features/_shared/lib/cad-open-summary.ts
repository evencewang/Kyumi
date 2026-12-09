import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { createSupabaseTransportAuthPort } from '../transport/supabase-auth'
import { createCommandTransport } from '../transport/transport'
import type { CommandTransport } from '../transport/types'
import type { CadOpenMarkName, CadOpenPath, CadOpenTracker } from './cad-open-marks'

/**
 * The duration-only timing summary of one CAD open (open-importing-projects design D8; kyumi-restapi-main
 * `long-poll-cad-bundle-read` Decision 9, `CadOpenTimingV1`): sent once when the open settles (its first frame, or the
 * page hidden or gone before it), with `keepalive`, to the log-only `POST /v1/telemetry/cad-open`. It holds only the
 * schema's fields, because the server refuses any other: the path, three flags, the whole milliseconds from the open's
 * request to each mark it reached, the server's age of the ready bundle and the display's whole megabytes. No ids,
 * names or links. Never retried and never shown; a missing route or a refusal stops the sending for the page's life.
 */

export type CadOpenSummaryMark = Exclude<CadOpenMarkName, 'requested' | 'viewDetected' | 'indexAttached'>

export interface CadOpenTimingV1 {
  path: CadOpenPath
  /** The open reached its first frame. */
  completed: boolean
  hidden: boolean
  interrupted: boolean
  /** From the open's `requested` mark to each mark it reached, in whole milliseconds. */
  durationsMs: Partial<Record<CadOpenSummaryMark, number>>
  /** The server's `readyAgeMs` on the read that answered ready (T_seen). */
  readyAgeMs?: number
  /** The display file's size in whole megabytes. */
  displayMb?: number
}

const SUMMARY_MARKS: readonly CadOpenSummaryMark[] = ['readyDetected', 'readAnswered', 'displayFetched', 'decoded', 'firstFrame']
/** The schema's ranges: a value outside them is left out rather than refused (a refusal would stop the sending). */
const MAX_MS = 3_600_000
const MAX_MB = 4_096
const BYTES_PER_MB = 1_000_000
const MAX_SUMMARIES_PER_PAGE = 16
/** An older API or a route not built (404, 405), no sign-in or no access (401, 403), a refused shape (422). */
const STOP_STATUSES = new Set([401, 403, 404, 405, 422])

function whole(value: unknown, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const rounded = Math.round(value)
  return rounded >= 0 && rounded <= max ? rounded : undefined
}

/** The summary of one open, from its tracker's times and the `readAnswered` detail (`readyAgeMs`, `displayBytes`). */
export function cadOpenSummary(tracker: CadOpenTracker): CadOpenTimingV1 {
  const start = tracker.times.requested
  const durationsMs: CadOpenTimingV1['durationsMs'] = {}
  for (const name of SUMMARY_MARKS) {
    const at = tracker.times[name]
    const ms = start === undefined || at === undefined ? undefined : whole(at - start, MAX_MS)
    if (ms !== undefined) durationsMs[name] = ms
  }
  const answered = tracker.details.readAnswered
  const readyAgeMs = whole(answered?.readyAgeMs, MAX_MS)
  const displayBytes = answered?.displayBytes
  const displayMb = typeof displayBytes === 'number' ? whole(displayBytes / BYTES_PER_MB, MAX_MB) : undefined
  return {
    path: tracker.path,
    completed: tracker.times.firstFrame !== undefined,
    hidden: tracker.hidden,
    interrupted: tracker.interrupted,
    durationsMs,
    ...(readyAgeMs === undefined ? {} : { readyAgeMs }),
    ...(displayMb === undefined ? {} : { displayMb }),
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({ baseUrl: getBackendApiBaseUrl(), auth: createSupabaseTransportAuthPort() })
}

/**
 * A sender of summaries, one per settled open, at most 16 per page; it stops for good after a missing route or a
 * refusal. Fire and forget: nothing it does throws, waits or shows.
 */
export function createCadOpenSummarySender(
  { transport, limit = MAX_SUMMARIES_PER_PAGE }: { transport?: CommandTransport; limit?: number } = {},
): (tracker: CadOpenTracker) => void {
  let sent = 0
  let stopped = false
  let made = transport ?? null
  return (tracker) => {
    if (stopped || sent >= limit) return
    sent += 1
    try {
      made ??= defaultTransport()
      made.request<unknown, CadOpenTimingV1>({
        method: 'POST', path: '/telemetry/cad-open', body: cadOpenSummary(tracker), keepalive: true,
      }).then((result) => {
        if (!result.ok && result.status !== null && STOP_STATUSES.has(result.status)) stopped = true
      }, () => {})
    } catch {
      // No backend configured: nothing to send to, ever.
      stopped = true
    }
  }
}

/** The page's sender: the 3D viewer's opens settle into it (`startCadOpen`'s `onSettled`). */
export const sendCadOpenSummary = createCadOpenSummarySender()
