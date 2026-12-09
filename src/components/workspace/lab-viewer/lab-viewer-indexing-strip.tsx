// The indexing strip (show-cad-indexing-progress design Decisions 1 to 3 and 7; AUTHORING C6): what a person sees of
// the wait between "the model is on screen" and "every tool works". The viewer's host portals it into the engine's
// status strip slot, at the bottom centre directly above the navigation pill (`viewer.slots.statusStrip`), and it draws
// there only while it shows, so the slot is empty for a model that is already ready.
//
// It renders the viewer's indexing store (`lab-viewer-indexing.ts`) through its model (`lab-viewer-indexing-strip-model.ts`)
// and reads nothing else: no bundle read, no clock but the one-second rule's single timer, no number of its own.

import { useEffect, useState, useSyncExternalStore } from 'react'

import { Progress } from '@/components/ui/progress'

import type { LabViewerIndexing } from './lab-viewer-indexing'
import {
  INDEXING_STRIP_DELAY_MS,
  INDEXING_STRIP_WORDS,
  indexingStrip,
  indexingStripLine,
  indexingStripShows,
  type IndexingStrip,
} from './lab-viewer-indexing-strip-model'

/**
 * The bar: a short track beside the words. Its one motion is the fill's width, 300 ms to each newly reported value, and
 * none when the person prefers reduced motion (design Decision 3). `Progress` takes its root's props only, so its parts
 * are reached from the root; `progress.tsx` stays as generated.
 * - On a narrow viewer the bar gives way before the words do: its share of any shrinking is so large that the words
 *   keep their width until the bar is down to a third of its own; only then are the words cut short.
 * - The track is the border token: in the dark theme the generated `bg-muted` is one step from the notice's own
 *   surface, where the unfilled part of the bar could not be seen.
 */
const BAR_CLASS = [
  'w-24 min-w-8 shrink-[99999]',
  '[&_[data-slot=progress-track]]:bg-border',
  '[&_[data-slot=progress-indicator]]:transition-[width]',
  '[&_[data-slot=progress-indicator]]:duration-300',
  '[&_[data-slot=progress-indicator]]:ease-out',
  'motion-reduce:[&_[data-slot=progress-indicator]]:transition-none',
].join(' ')

export function LabViewerIndexingStrip({ indexing }: { indexing: LabViewerIndexing }) {
  const snapshot = useSyncExternalStore(indexing.subscribe, indexing.snapshot)
  const strip = indexingStrip(snapshot)
  // One wait for an index is one mount of the body: its second, and what it has shown, end when the wait ends.
  return strip.kind === 'hidden' ? null : <IndexingStripBody strip={strip} />
}

function IndexingStripBody({ strip }: { strip: IndexingStrip }) {
  // The one timer: it says when this wait has lasted its second, and moves nothing on screen.
  const [waitedMs, setWaitedMs] = useState(0)
  useEffect(() => {
    const timer = setTimeout(() => setWaitedMs(INDEXING_STRIP_DELAY_MS), INDEXING_STRIP_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  // A strip that has shown stays until the wait ends: a failure shows at once, and a Retry accepted within the second
  // does not take the strip away again.
  const [shown, setShown] = useState(false)
  const shows = indexingStripShows(strip.kind, waitedMs, shown)
  if (shows && !shown) setShown(true)
  // Retry is out: disabled until its request has answered (the store's `retry` settles then).
  const [asking, setAsking] = useState(false)
  if (!shows) return null

  const { bar, retry } = strip
  const askAgain = () => {
    if (!retry || asking) return
    setAsking(true)
    // Accepted: the store reads `indexing` with no number at once. Refused: it stays failed and Retry comes back; the
    // open's own read words a lost access.
    retry().catch((error: unknown) => { console.error(error) }).finally(() => setAsking(false))
  }
  return (
    // The engine's notice look (`x-notice`, never `x-toast`: this is no toast), in both themes.
    <div className="x-notice" data-indexing-strip={strip.kind} data-kind="message">
      <span className="x-notice-text">
        {/* One line of text. The state's words are said politely once per state; the count beside them is outside the
            region, so a new count is never announced. */}
        <span className="x-notice-main">
          <span aria-live="polite" role="status">{strip.words}</span>
          {strip.count ? <span className="text-muted-foreground tabular-nums">{strip.count}</span> : null}
        </span>
      </span>
      {bar ? (
        // Keyed by the attempt: a new attempt's bar is a new element at its own value, never one animated backwards.
        <Progress
          aria-label={INDEXING_STRIP_WORDS.bar}
          className={BAR_CLASS}
          getAriaValueText={() => indexingStripLine(strip)}
          key={bar.generation ?? ''}
          value={bar.value}
        />
      ) : null}
      {retry ? (
        <span className="x-notice-actions">
          <button className="btn btn-ghost is-frame x-notice-action" disabled={asking} onClick={askAgain} type="button">
            {INDEXING_STRIP_WORDS.retry}
          </button>
        </span>
      ) : null}
    </div>
  )
}
