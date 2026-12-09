import type { CadBundleRead } from '../cad-bundle-read'

/**
 * The indexing state of one file version in the viewer (open-cad-view-before-index design Decision 4; plan §15 "The
 * progress number", "What the client does"): the model is on screen as a view while the server makes its index of faces
 * and edges. Pure: the latest bundle read, what the viewer's host knows of the screen, and the state before.
 *
 * | Host and answer                                             | Phase       | Numbers                                    |
 * |-------------------------------------------------------------|-------------|--------------------------------------------|
 * | no view on screen                                           | `none`      | none                                       |
 * | a view; the host says failed, or `failed` or `unsupported`  | `failed`    | none                                       |
 * | a view; `ready`, or `stale` with a display                  | `finishing` | fraction 1; the rest as last known         |
 * | a view; progress at fraction 1, or every part done          | `finishing` | the server's                               |
 * | a view; any other progress                                  | `indexing`  | the server's, never below the generation's |
 * | a view; any other answer, or none                           | `indexing`  | none (indeterminate)                       |
 *
 * The numbers are the server's and nothing is extrapolated: within one `generation` the fraction and the parts done
 * never move backwards, a new generation takes the server's numbers as they are, and an answer without progress forgets
 * the generation. `finishing` therefore lasts from fraction 1, or a served answer, until the host says the view is gone
 * (the index is attached, or the full model is loaded).
 */

export type CadBundleIndexingPhase = 'none' | 'indexing' | 'finishing' | 'failed'

export interface CadBundleIndexingState {
  phase: CadBundleIndexingPhase
  /** The parts whose index is made, and the parts in all; null when the server sent no number. */
  done: number | null
  total: number | null
  /** The share of the index work done, from 0 to 1; null for no number. */
  fraction: number | null
  /** The attempt the numbers belong to; null with no number. */
  generation: string | null
}

/** What the viewer's host knows of the screen. */
export interface CadBundleIndexingHost {
  /** A view of this file version is on screen. */
  viewing: boolean
  /** The host has reported the index as failed. */
  failed: boolean
}

const NO_NUMBERS = { done: null, total: null, fraction: null, generation: null } as const

/** The further of two fractions; one that is no number never takes a number's place. */
function further(now: number | null, before: number | null): number | null {
  if (now === null) return before
  return before === null ? now : Math.max(now, before)
}

export function indexingState(
  read: Pick<CadBundleRead, 'status' | 'display' | 'progress'> | null,
  host: CadBundleIndexingHost,
  previous: CadBundleIndexingState | null,
): CadBundleIndexingState {
  if (!host.viewing) return { phase: 'none', ...NO_NUMBERS }
  if (host.failed || read?.status === 'failed' || read?.status === 'unsupported') return { phase: 'failed', ...NO_NUMBERS }
  if (read && (read.status === 'ready' || (read.status === 'stale' && read.display))) {
    return {
      phase: 'finishing',
      done: previous?.done ?? null,
      total: previous?.total ?? null,
      fraction: 1,
      generation: previous?.generation ?? null,
    }
  }
  const progress = read?.progress
  if (!progress) return { phase: 'indexing', ...NO_NUMBERS }
  const before = previous?.generation === progress.generation ? previous : null
  const done = Math.max(progress.done, before?.done ?? 0)
  const fraction = further(progress.fraction, before?.fraction ?? null)
  return {
    phase: fraction === 1 || (progress.total > 0 && done >= progress.total) ? 'finishing' : 'indexing',
    done,
    total: progress.total,
    fraction,
    generation: progress.generation,
  }
}
