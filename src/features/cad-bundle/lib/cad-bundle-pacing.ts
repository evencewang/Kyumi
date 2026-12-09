import type { CadBundleRead } from '../cad-bundle-read'

/**
 * The pace of one file version's bundle reads (cap-cad-bundle-polling design D2): how long after an answer the shared
 * watch reads again. Pure: each answer carries its own jitter draw, made once when it arrived, so every observer of
 * the watch reads the same gap from it and a re-render never restarts the timer.
 */

/** After an answer the server held, or one that moved the state version: the long-poll did the waiting. */
export const HELD_GAP_MS = 250
/** No two reads of one file version in one tab start closer than this: 4 a second at most (SYNTHESIS §4). */
export const MIN_GAP_MS = 250
/** A held answer: the server waited at least this long. */
export const HELD_MS = 1_000
/** The steps after an unheld, unchanged answer (D60: 3–5 s): the first, the second, then every later one. */
const QUIET_STEPS_MS = [3_000, 4_000, 5_000] as const
const QUIET_MIN_MS = 3_000
const QUIET_MAX_MS = 5_000
/** A failed conversion read again while the viewer is open (the viewer's FAILED_RECHECK_MS, CC90). */
export const FAILED_GAP_MS = 60_000
/** The longest wait after a read that failed for good, after its retries (full jitter). */
export const FAILURE_GAP_MAX_MS = 5_000
/** The longest wait before one retry (full jitter, capped). */
const RETRY_DELAY_MAX_MS = 5_000

/** What the pace reads from an answer: the watch's cached answer has these. */
export interface PacedAnswer extends Pick<CadBundleRead, 'status' | 'error' | 'stateVersion' | 'waitedMs'> {
  /** The `after` the read was asked with; absent for a read that sent none (the viewer's own). */
  askedAfter?: number
  /** Unheld, unchanged answers in a row, this one included; 0 when held or changed. */
  quietReads: number
  /** This answer's uniform draw in [0, 1). */
  jitter: number
}

/** The last outcome of the watch: an answer, or a read that failed after its retries. */
export type PacedOutcome =
  | { answer: PacedAnswer }
  | { failure: { transient: boolean; jitter: number } }

/** The server held the read, or the state moved past the version the read was asked after. */
export function heldOrChanged(answer: Pick<PacedAnswer, 'stateVersion' | 'waitedMs' | 'askedAfter'>): boolean {
  if (answer.waitedMs !== undefined && answer.waitedMs >= HELD_MS) return true
  return answer.stateVersion !== undefined && answer.stateVersion !== answer.askedAfter
}

/** After an unheld, unchanged answer: 3, 4, then 5 s, ±10 %, kept within 3–5 s. */
export function quietGapMs(quietReads: number, jitter: number): number {
  const step = QUIET_STEPS_MS[Math.min(Math.max(quietReads, 1), QUIET_STEPS_MS.length) - 1]
  const spread = step * 0.1 * (2 * jitter - 1)
  return Math.min(QUIET_MAX_MS, Math.max(QUIET_MIN_MS, Math.round(step + spread)))
}

/**
 * When the next read starts after the last outcome, in milliseconds, or false for no read (D2's table):
 * - preparing (any watcher), or stale without an error for the viewer: 250 ms after a held or changed answer, else
 *   3–5 s;
 * - stale without an error, for a passive watcher: none, because only a queueing read changes it, and only the
 *   viewer's reads queue;
 * - stale with an error (a failed rebuild), and failed: every minute for the viewer, none for a passive watcher;
 * - ready, unsupported: none;
 * - a read that failed after its retries: within 5 s when it may answer later, none for a refusal (401, 403, 404).
 */
export function nextReadGapMs(outcome: PacedOutcome, { viewer = false }: { viewer?: boolean } = {}): number | false {
  if ('failure' in outcome) {
    const { transient, jitter } = outcome.failure
    return transient ? Math.max(MIN_GAP_MS, Math.round(jitter * FAILURE_GAP_MAX_MS)) : false
  }
  const { answer } = outcome
  if (answer.status === 'preparing' || (answer.status === 'stale' && !answer.error && viewer)) {
    return heldOrChanged(answer) ? HELD_GAP_MS : quietGapMs(answer.quietReads, answer.jitter)
  }
  if (answer.status === 'failed' || (answer.status === 'stale' && answer.error)) return viewer ? FAILED_GAP_MS : false
  return false
}

/** The wait before a transient failure's retry: full jitter, uniform up to min(5 s, 1 s × 2^n), never under 250 ms. */
export function retryDelayMs(failureCount: number, random: () => number = Math.random): number {
  return Math.max(MIN_GAP_MS, Math.floor(random() * Math.min(RETRY_DELAY_MAX_MS, 1_000 * 2 ** failureCount)))
}
