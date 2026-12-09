/**
 * The timing marks of one CAD open (cap-cad-bundle-polling design D8; plan §5 T_seen and T_view): `kyumi.cad.open.<name>`
 * on the page's User Timing, each mark with a measure from the open's `requested` time. Both take explicit times,
 * never mark names, so overlapping opens never pair each other's marks. A tracker is tagged `hidden` when the tab is
 * hidden while it runs (a hidden tab pauses frames), and `interrupted` when the page goes first. At most 16 per page;
 * a finished tracker takes its entries off the timeline. Nothing here throws, and nothing is recorded where the
 * browser lacks `performance.mark` or `performance.measure`.
 *
 * An open settles once (open-importing-projects design D8): at its first frame, or when the page is hidden or goes
 * before that; the tracker's `onSettled` (the timing summary) hears it then, and never again for that open.
 *
 * A view-first open (open-cad-view-before-index design Decision 7) has two marks of its own, local to the page and never
 * sent: `viewDetected`, when the read first offered the model's view, and `indexAttached`, when its index was attached.
 */

export type CadOpenPath = 'reopen' | 'import'
export type CadOpenMarkName =
  | 'requested'
  | 'viewDetected'
  | 'readyDetected'
  | 'readAnswered'
  | 'displayFetched'
  | 'decoded'
  | 'firstFrame'
  | 'indexAttached'

export interface CadOpenTracker {
  readonly fileVersionId: string
  readonly path: CadOpenPath
  /** The `performance.now()` time of each mark recorded, by name. */
  readonly times: Readonly<Partial<Record<CadOpenMarkName, number>>>
  /** What each mark was recorded with (`detail`), by name: the read's `readyAgeMs`, for one. */
  readonly details: Readonly<Partial<Record<CadOpenMarkName, Readonly<Record<string, unknown>>>>>
  /** The tab was hidden at some time while the open ran. */
  readonly hidden: boolean
  /** The page went before the open finished. */
  readonly interrupted: boolean
  readonly finished: boolean
  /** Records `kyumi.cad.open.<name>` at `at` (now by default), the first time only; `detail` goes on its entries. */
  mark(name: CadOpenMarkName, options?: { at?: number; detail?: Record<string, unknown> }): void
  /** Ends the open: its entries leave the timeline; its times stay on the tracker. */
  finish(): void
}

const PREFIX = 'kyumi.cad.open.'
const MAX_TRACKERS = 16
/**
 * How soon after its request an open that has not answered may still be joined: StrictMode's second effect, a second
 * surface of the same open. An older one (a viewer closed while it prepared) is finished instead, so a stale request
 * never stretches a measure.
 */
const JOIN_WINDOW_MS = 2_000

type Timeline = Pick<Performance, 'mark' | 'measure' | 'clearMarks' | 'clearMeasures'>

function timeline(): Timeline | null {
  const perf = globalThis.performance as Partial<Timeline> | undefined
  return perf && typeof perf.mark === 'function' && typeof perf.measure === 'function'
    ? perf as Timeline
    : null
}

function now(): number {
  try {
    return globalThis.performance.now()
  } catch {
    return Date.now()
  }
}

/** The trackers on the page, oldest first. */
const live: OpenTracker[] = []

class OpenTracker implements CadOpenTracker {
  readonly fileVersionId: string
  readonly path: CadOpenPath
  readonly times: Partial<Record<CadOpenMarkName, number>> = {}
  readonly details: Partial<Record<CadOpenMarkName, Record<string, unknown>>> = {}
  hidden = false
  interrupted = false
  finished = false
  private settled = false
  private readonly onSettled: ((tracker: CadOpenTracker) => void) | undefined

  constructor(fileVersionId: string, path: CadOpenPath, onSettled?: (tracker: CadOpenTracker) => void) {
    this.fileVersionId = fileVersionId
    this.path = path
    this.onSettled = onSettled
  }

  mark(name: CadOpenMarkName, options: { at?: number; detail?: Record<string, unknown> } = {}): void {
    if (this.finished || this.times[name] !== undefined) return
    this.times[name] = options.at ?? now()
    if (options.detail) this.details[name] = options.detail
    this.record(name)
    if (name === 'firstFrame') this.settle()
  }

  finish(): void {
    if (this.finished) return
    this.finished = true
    const index = live.indexOf(this)
    if (index >= 0) live.splice(index, 1)
    // The entries share their names with other opens': clear the names, then put the other opens' entries back.
    const perf = timeline()
    if (!perf) return
    const names = Object.keys(this.times) as CadOpenMarkName[]
    try {
      for (const name of names) {
        perf.clearMarks(PREFIX + name)
        perf.clearMeasures(PREFIX + name)
      }
    } catch {
      return
    }
    for (const tracker of live) for (const name of names) tracker.record(name)
  }

  /** The open's first frame, or the page hidden or gone before it: `onSettled` hears it, once. */
  settle(): void {
    if (this.settled) return
    this.settled = true
    try {
      this.onSettled?.(this)
    } catch {
      // Diagnostics only: a failing listener changes nothing else.
    }
  }

  record(name: CadOpenMarkName): void {
    const perf = timeline()
    const at = this.times[name]
    if (!perf || at === undefined) return
    const detail = { fileVersionId: this.fileVersionId, path: this.path, ...this.details[name] }
    try {
      perf.mark(PREFIX + name, { startTime: at, detail })
      const start = this.times.requested
      if (name !== 'requested' && start !== undefined) {
        perf.measure(PREFIX + name, { start, end: at, detail: { ...detail, hidden: this.hidden } })
      }
    } catch {
      // Diagnostics only: a timeline that refuses an entry changes nothing else.
    }
  }
}

let listening = false

function listen(): void {
  if (listening || typeof document === 'undefined' || typeof window === 'undefined') return
  listening = true
  // An open past its first frame has settled already: the page's later states are not its own.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    for (const tracker of [...live]) {
      if (tracker.times.firstFrame !== undefined) continue
      tracker.hidden = true
      tracker.settle()
    }
  })
  window.addEventListener('pagehide', () => {
    for (const tracker of [...live]) {
      if (tracker.times.firstFrame !== undefined) continue
      tracker.interrupted = true
      tracker.settle()
    }
  })
}

/** The newest unfinished tracker of a file version's open, or null. */
export function cadOpenFor(fileVersionId: string): CadOpenTracker | null {
  for (let index = live.length - 1; index >= 0; index -= 1) {
    if (live[index].fileVersionId === fileVersionId) return live[index]
  }
  return null
}

/**
 * Starts the tracker of one open, with its `requested` mark (`at`, now by default). An open of the same file version
 * requested under 2 s ago that has not answered yet is joined, not started again (StrictMode's second effect, a later
 * surface of one open); any other one is finished. `onSettled` hears the open settle (its first frame, or the page
 * hidden or gone first), once; a joined open keeps its own.
 */
export function startCadOpen({ fileVersionId, path, at, onSettled }: {
  fileVersionId: string
  path: CadOpenPath
  at?: number
  onSettled?: (tracker: CadOpenTracker) => void
}): CadOpenTracker {
  try { listen() } catch { /* no page events: the tracker still keeps its times */ }
  const requestedAt = at ?? now()
  const current = cadOpenFor(fileVersionId)
  const requested = current?.times.requested
  if (current && current.times.readAnswered === undefined && requested !== undefined
    && requestedAt - requested < JOIN_WINDOW_MS) return current
  current?.finish()
  const tracker = new OpenTracker(fileVersionId, path, onSettled)
  tracker.hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  live.push(tracker)
  while (live.length > MAX_TRACKERS) live[0].finish()
  tracker.mark('requested', { at: requestedAt })
  return tracker
}
