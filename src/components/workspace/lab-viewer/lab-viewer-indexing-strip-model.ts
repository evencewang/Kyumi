// The indexing strip's model (show-cad-indexing-progress design Decisions 2 and 3; AUTHORING C6; plan §15 "The progress
// number", "What the client does"): what the strip says and draws for one snapshot of the viewer's indexing store
// (`lab-viewer-indexing.ts`), and when it shows. Pure. The numbers are the store's, which are the server's: nothing here
// adds to them, eases them or guesses the next one. The one conversion is the bar's: the fraction as a percentage.

import type { LabViewerIndexingSnapshot } from './lab-viewer-indexing'

/**
 * The strip's own words (design Decision 2), fixed. They are not the engine's reasons: those word the tools that wait
 * (`@kyumi-ai/cad-engine/indexing-reasons`), and the strip says what is happening.
 */
export const INDEXING_STRIP_WORDS = {
  indexing: 'Indexing faces and edges',
  finishing: 'Finishing…',
  failed: 'Indexing failed.',
  retry: 'Retry',
  /** The bar's name for a screen reader. */
  bar: 'Indexing progress',
} as const

/** How long this viewer must have waited for an index before the strip shows (design Decision 3). */
export const INDEXING_STRIP_DELAY_MS = 1_000

/**
 * The strip's five states (design Decision 2), from the store's phase:
 *
 * | State       | The store's snapshot          | Words                                                | Bar                  |
 * |-------------|-------------------------------|------------------------------------------------------|----------------------|
 * | `hidden`    | `none`                        | none                                                 | none                 |
 * | `counting`  | `indexing`, with part counts  | "Indexing faces and edges · {done} of {total} parts" | at the fraction      |
 * | `no-number` | `indexing`, no counts         | "Indexing faces and edges"                           | no value, no fill    |
 * | `finishing` | `finishing`                   | "Finishing…"                                         | full                 |
 * | `failed`    | `failed`                      | "Indexing failed.", and Retry for a writer           | none                 |
 */
export type IndexingStripKind = 'hidden' | 'counting' | 'no-number' | 'finishing' | 'failed'

export interface IndexingStrip {
  kind: IndexingStripKind
  /** What the state says: said once per state, politely. Empty while hidden. */
  words: string
  /**
   * What follows the words on the line while the server's count is known: " · 41 of 64 parts" ("part" when the total
   * is 1). It changes with every report and is not announced. Null without a count.
   */
  count: string | null
  /**
   * The bar, or null where the state has none. `value` is the server's fraction as a percentage, from 0 to 100, or null
   * while there is no number (the bar then reports no value and has no fill). `generation` is the attempt the value
   * belongs to: a bar is drawn anew when it changes, never moved backwards.
   */
  bar: { value: number | null; generation: string | null } | null
  /** A writer's Retry of a failed indexing (the store's own, which settles when the request has answered); else null. */
  retry: (() => Promise<void>) | null
}

const HIDDEN: IndexingStrip = { kind: 'hidden', words: '', count: null, bar: null, retry: null }

/** What the strip says and draws for one snapshot of the viewer's indexing store. */
export function indexingStrip(
  snapshot: Pick<LabViewerIndexingSnapshot, 'phase' | 'done' | 'total' | 'fraction' | 'generation' | 'retry'>,
): IndexingStrip {
  if (snapshot.phase === 'none') return HIDDEN
  if (snapshot.phase === 'failed') {
    return { kind: 'failed', words: INDEXING_STRIP_WORDS.failed, count: null, bar: null, retry: snapshot.retry }
  }
  if (snapshot.phase === 'finishing') {
    return {
      kind: 'finishing', words: INDEXING_STRIP_WORDS.finishing, count: null,
      bar: { value: 100, generation: snapshot.generation }, retry: null,
    }
  }
  const { done, total, fraction, generation } = snapshot
  // The read's part counts; a total of none is no count.
  if (done === null || total === null || total <= 0) {
    return { kind: 'no-number', words: INDEXING_STRIP_WORDS.indexing, count: null, bar: { value: null, generation }, retry: null }
  }
  return {
    kind: 'counting',
    words: INDEXING_STRIP_WORDS.indexing,
    count: ` · ${done} of ${total} ${total === 1 ? 'part' : 'parts'}`,
    bar: { value: fraction === null ? null : fraction * 100, generation },
    retry: null,
  }
}

/** The strip's visible words as one line, which is also the bar's text for a screen reader. */
export function indexingStripLine(strip: Pick<IndexingStrip, 'words' | 'count'>): string {
  return `${strip.words}${strip.count ?? ''}`
}

/**
 * The one-second rule (design Decision 3). The strip shows once this viewer has waited for an index for
 * `INDEXING_STRIP_DELAY_MS`, so indexing that ends sooner never shows it; a failure shows at once; and a strip that has
 * shown stays until the wait ends. `waitedMs` is how long the viewer has been in a state other than `hidden`, and
 * `shown` whether the strip has shown in that wait.
 */
export function indexingStripShows(kind: IndexingStripKind, waitedMs: number, shown: boolean): boolean {
  if (kind === 'hidden') return false
  return shown || kind === 'failed' || waitedMs >= INDEXING_STRIP_DELAY_MS
}
