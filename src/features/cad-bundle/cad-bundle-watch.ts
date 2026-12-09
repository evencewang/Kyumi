import {
  QueryObserver,
  queryOptions,
  type QueryClient,
  type QueryKey,
  type UseQueryOptions,
} from '@tanstack/react-query'

import type { CommandTransport } from '@/features/_shared'

import { dropEarlyCadBundleRead, earlyCadBundleRead, type EarlyCadBundleRead } from './cad-bundle-early-read'
import { readCadBundle, type CadBundleRead, type CadBundleStatus } from './cad-bundle-read'
import { heldOrChanged, nextReadGapMs, retryDelayMs } from './lib/cad-bundle-pacing'

/**
 * The shared readiness watch (cap-cad-bundle-polling design D1-D3): one TanStack query per file version per tab, so the
 * open viewer, Place pin readiness and later surfaces share one paced chain of reads, at most one in flight. Each read
 * asks the server to hold it until the bundle's state moves past the version the tab already has (restapi
 * `long-poll-cad-bundle-read`); an older API ignores the ask, and the 3–5 s steps run. The watch's reads never queue a
 * conversion (CC48): only the viewer's own reads do, and their answers seed the watch.
 */

/** How long a watch read asks the server to hold it for a change, in seconds (the server allows 10 at most). */
export const CAD_BUNDLE_WAIT_SECONDS = 10
/** A waiting read's timeout: the wait plus 10 s (plan S2.8), through the transport's own abort. */
const WAIT_TIMEOUT_MS = (CAD_BUNDLE_WAIT_SECONDS + 10) * 1_000
/** Reads in a row that may fail quietly before the watch reports the failure (D4: the line after three). */
const READ_ATTEMPTS = 3

/** One answer as the watch keeps it. */
export interface CadBundleWatchAnswer extends CadBundleRead {
  /** `performance.now()` when the answer was parsed. */
  receivedAt: number
  /** The `after` the read was asked with; absent for a read that sent none (the viewer's own). */
  askedAfter?: number
  /** Unheld, unchanged answers in a row, this one included: the 3, 4, then 5 s steps. */
  quietReads: number
  /** This answer's jitter draw in [0, 1), made once, so every observer reads one gap from it. */
  jitter: number
  /**
   * The watch has seen this build viewable (show-cad-indexing-progress design Decision 4; AUTHORING C7): true on a
   * `preparing` answer that offers a `view`, kept by the `preparing` and `failed` answers after it (a requeue, a Retry
   * under way, a failed index), false on every other answer. It is what tells a failed index from another failed build
   * for a reader with no viewer: a `failed` answer carries neither `view` nor `progress` (C4).
   */
  viewed: boolean
}

export function cadBundleWatchKey(fileVersionId: string): QueryKey {
  return ['cad-bundle', 'watch', fileVersionId]
}

/**
 * A read that may answer later: no answer at all (offline, a timeout) or the server's own failure (5xx). The one rule
 * for every bundle reader: the watch's retries and pace, and the viewer's loop (`openBundle`).
 */
export function transientCadBundleError(error: unknown): boolean {
  const status = (error as { status?: number | null } | null)?.status
  return status === null || status === undefined || status >= 500
}

function watchAnswer(
  read: CadBundleRead,
  askedAfter: number | undefined,
  previous: CadBundleWatchAnswer | undefined,
  receivedAt = performance.now(),
): CadBundleWatchAnswer {
  const answer: CadBundleWatchAnswer = {
    ...read,
    receivedAt,
    ...(askedAfter === undefined ? {} : { askedAfter }),
    quietReads: 0,
    jitter: Math.random(),
    viewed: read.status === 'preparing'
      ? Boolean(read.view) || Boolean(previous?.viewed)
      : read.status === 'failed' && Boolean(previous?.viewed),
  }
  answer.quietReads = heldOrChanged(answer) ? 0 : (previous?.quietReads ?? 0) + 1
  return answer
}

/**
 * Ready or unsupported: nothing changes the answer without a new build (D2's terminal row), so neither a tab shown again
 * nor a watcher mounting reads it again.
 */
function settled(answer: CadBundleWatchAnswer | undefined): boolean {
  return answer?.status === 'ready' || answer?.status === 'unsupported'
}

/** One draw per failed read, so a re-render reads the same gap after it. */
const failureJitters = new WeakMap<object, number>()
function failureJitter(error: unknown): number {
  if (typeof error !== 'object' || error === null) return 0.5
  let jitter = failureJitters.get(error)
  if (jitter === undefined) {
    jitter = Math.random()
    failureJitters.set(error, jitter)
  }
  return jitter
}

export interface CadBundleWatchSettings<T> {
  /** What this consumer reads from the answer: it re-renders only when that changes, not when the links do. */
  select?: (answer: CadBundleWatchAnswer) => T
  /** The open viewer's observer: it follows a stale bundle's rebuild and a failed conversion's re-check (D2). */
  viewer?: boolean
  /** Stand-in transport (tests). */
  transport?: CommandTransport
}

/**
 * The watch's query options for one file version. Every observer of the key shares its reads; the pace is set per
 * observer (`viewer`), so only the open viewer keeps reading a stale bundle or a failed conversion.
 */
export function cadBundleWatchOptions<T = CadBundleWatchAnswer>(
  fileVersionId: string,
  { select, viewer = false, transport }: CadBundleWatchSettings<T> = {},
) {
  const queryKey = cadBundleWatchKey(fileVersionId)
  return queryOptions<CadBundleWatchAnswer, Error, T, QueryKey>({
    queryKey,
    queryFn: async ({ signal, client }) => {
      const previous = client.getQueryData<CadBundleWatchAnswer>(queryKey)
      const after = previous?.stateVersion
      // The signal is consumed: when the last observer leaves, a held read is aborted and the server stops waiting.
      const read = await readCadBundle(fileVersionId, signal, transport, {
        queue: false, wait: CAD_BUNDLE_WAIT_SECONDS, after, timeoutMs: WAIT_TIMEOUT_MS,
      })
      return watchAnswer(read, after, previous)
    },
    // Re-armed by the observer after every answer, so the gap is measured from it; none while a read is in flight.
    refetchInterval: ({ state }) => {
      if (state.fetchStatus !== 'idle') return false
      if (state.status === 'error') {
        return nextReadGapMs({
          failure: { transient: transientCadBundleError(state.error), jitter: failureJitter(state.error) },
        }, { viewer })
      }
      return state.data ? nextReadGapMs({ answer: state.data }, { viewer }) : false
    },
    refetchIntervalInBackground: false,
    // A tab shown again reads at once, though the app's reads never refetch on focus; a settled answer is not read.
    refetchOnWindowFocus: ({ state }) => (settled(state.data) ? false : 'always'),
    retry: (failureCount, error) => failureCount < READ_ATTEMPTS - 1 && transientCadBundleError(error),
    retryDelay: (failureCount) => retryDelayMs(failureCount),
    // A watcher mounting reads unless the answer is fresh; a settled answer stays fresh (a remount reads nothing).
    staleTime: ({ state }) => (settled(state.data) ? Infinity : 2_000),
    // The answers hold signed links.
    gcTime: 60_000,
    ...(select ? { select } : {}),
  })
}

/**
 * What the status watch answers (show-cad-indexing-progress design Decision 4): the read's status, or, once the watch
 * has seen the build viewable, `indexing` in place of `preparing` (the model can be viewed while its index of faces and
 * edges is made; a requeue or a Retry under way included) and `indexing-failed` in place of `failed`. A watch that
 * never saw the view answers `failed` for a failed index too (C7).
 */
export type CadBundleWatchStatus = CadBundleStatus | 'indexing' | 'indexing-failed'

/**
 * The watch as a port outside the slice types it: the bundle's status only (Place pin readiness, D1). TanStack's
 * options are invariant in their data type, so the answer's type, the slice's own, is erased here, once.
 */
export type CadBundleStatusWatch = UseQueryOptions<unknown, Error, CadBundleWatchStatus, QueryKey>

// `viewed` is only ever true on a `preparing` or a `failed` answer (`watchAnswer`).
const statusOf = (answer: CadBundleWatchAnswer): CadBundleWatchStatus => (
  !answer.viewed ? answer.status : answer.status === 'failed' ? 'indexing-failed' : 'indexing'
)

export function cadBundleStatusWatchOptions(
  fileVersionId: string,
  { transport }: { transport?: CommandTransport } = {},
): CadBundleStatusWatch {
  return cadBundleWatchOptions(fileVersionId, { select: statusOf, transport }) as unknown as CadBundleStatusWatch
}

/**
 * Puts a read made outside the watch (the viewer's own queueing read) into it; the watch paces from that answer.
 * `receivedAt` is when it arrived, now by default (an early read arrives before the viewer takes it).
 */
export function seedCadBundleWatch(
  queryClient: QueryClient,
  fileVersionId: string,
  read: CadBundleRead,
  receivedAt?: number,
): CadBundleWatchAnswer {
  const key = cadBundleWatchKey(fileVersionId)
  const answer = watchAnswer(read, undefined, queryClient.getQueryData<CadBundleWatchAnswer>(key), receivedAt)
  queryClient.setQueryData<CadBundleWatchAnswer>(key, answer)
  return answer
}

/**
 * Reads the watch now (the reload after a superseded refusal, D5), joining a read in flight instead of cancelling it
 * (`cancelRefetch: false`): a held read is never aborted and asked again.
 */
export function refetchCadBundleWatch(
  queryClient: QueryClient,
  fileVersionId: string,
  { transport }: { transport?: CommandTransport } = {},
): Promise<CadBundleWatchAnswer> {
  return queryClient.fetchQuery({ ...cadBundleWatchOptions(fileVersionId, { transport }), staleTime: 0 })
}

export interface CadBundleWatchFollower {
  /** The watch's latest answer, or throws its latest failure (after the watch's own retries). */
  read(): CadBundleWatchAnswer
  /** Resolves on the watch's next answer or failure, after `ms`, or when `signal` aborts. */
  next(ms: number, signal: AbortSignal): Promise<void>
  stop(): void
}

/**
 * The open viewer's observer on the watch, with the viewer's pace (D3). The watch already holds an answer (a seed), so
 * following it reads nothing until the pace says so.
 */
export function followCadBundleWatch(
  queryClient: QueryClient,
  fileVersionId: string,
  { transport }: { transport?: CommandTransport } = {},
): CadBundleWatchFollower {
  const observer = new QueryObserver(queryClient, cadBundleWatchOptions(fileVersionId, { viewer: true, transport }))
  const settled = () => {
    const { state } = observer.getCurrentQuery()
    return state.dataUpdateCount + state.errorUpdateCount
  }
  // The answers and failures counted when the viewer last read: an earlier one never wakes a later wait.
  let seen = settled()
  let stopped = false
  const waiters = new Set<() => void>()
  const wake = () => { for (const done of [...waiters]) done() }
  const unsubscribe = observer.subscribe(() => { if (settled() !== seen) wake() })
  return {
    read() {
      const { state } = observer.getCurrentQuery()
      seen = settled()
      if (state.status === 'error' && state.error) throw state.error
      if (!state.data) throw new Error('The CAD bundle watch has no answer yet.')
      return state.data
    },
    next(ms, signal) {
      return new Promise((resolve) => {
        if (stopped || signal.aborted || settled() !== seen) {
          resolve()
          return
        }
        const done = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', done)
          waiters.delete(done)
          resolve()
        }
        const timer = setTimeout(done, ms)
        signal.addEventListener('abort', done, { once: true })
        waiters.add(done)
      })
    },
    stop() {
      if (stopped) return
      stopped = true
      unsubscribe()
      wake()
    },
  }
}

/** The open viewer's bundle reads, in `openBundle`'s shape (D3). */
export interface ViewerCadBundleReads {
  /** The viewer's own queueing read until one is answered, then the watch's latest answer or failure. */
  read(signal?: AbortSignal): Promise<CadBundleWatchAnswer>
  /** The viewer's own queueing read, seeding the watch: a refused display link's re-read, the read after a Retry. */
  fresh(signal?: AbortSignal): Promise<CadBundleWatchAnswer>
  /** Until the watch's next answer or failure, `ms`, or the abort. */
  wait(ms: number, signal: AbortSignal): Promise<void>
  /** A read of the watch now, joining one in flight (the reload, D5). */
  refetch(): Promise<CadBundleWatchAnswer>
  /** Leaves the watch: the open ended. */
  stop(): void
}

/**
 * Every viewer read queues a missing or stale bundle, as before this change: its read at open, repeated until one is
 * answered (so a deploy blip never leaves a bundle unqueued), and its re-reads for a refused link. Everything between
 * is the watch's next answer. The open's first read is the one the slot started with the viewer's code, when there is
 * one for this transport (open-importing-projects D6).
 */
export function viewerCadBundleReads(
  queryClient: QueryClient,
  fileVersionId: string,
  { transport }: { transport?: CommandTransport } = {},
): ViewerCadBundleReads {
  let follower: CadBundleWatchFollower | null = null
  let stopped = false
  let opening = true
  const follow = (signal: AbortSignal | undefined) => {
    if (!stopped && !signal?.aborted) follower ??= followCadBundleWatch(queryClient, fileVersionId, { transport })
  }
  const seeded = (read: CadBundleRead, signal: AbortSignal | undefined, receivedAt?: number) => {
    const answer = seedCadBundleWatch(queryClient, fileVersionId, read, receivedAt)
    follow(signal)
    return answer
  }
  const fresh = async (signal?: AbortSignal) => seeded(await readCadBundle(fileVersionId, signal, transport), signal)
  const first = async (signal?: AbortSignal) => {
    const early = opening ? earlyCadBundleRead(fileVersionId, transport) : null
    opening = false
    if (!early) return fresh(signal)
    let taken: EarlyCadBundleRead
    try {
      taken = await abortable(early, signal)
    } catch (error) {
      // An abort ends the open and leaves the read held for the next one; an early read that failed is read again,
      // as the viewer's own.
      if (signal?.aborted) throw error
      dropEarlyCadBundleRead(fileVersionId, early)
      return fresh(signal)
    }
    dropEarlyCadBundleRead(fileVersionId, early)
    // Another observer of the watch (Place pin readiness, say) may have heard a newer answer while the viewer's code
    // loaded: that one stands, never the older early answer written over it.
    const cached = queryClient.getQueryData<CadBundleWatchAnswer>(cadBundleWatchKey(fileVersionId))
    if (cached && cached.receivedAt > taken.receivedAt) {
      follow(signal)
      return cached
    }
    return seeded(taken.read, signal, taken.receivedAt)
  }
  return {
    read: async (signal) => (follower ? follower.read() : first(signal)),
    fresh,
    wait: (ms, signal) => (follower ? follower.next(ms, signal) : delay(ms, signal)),
    refetch: () => refetchCadBundleWatch(queryClient, fileVersionId, { transport }),
    stop: () => {
      stopped = true
      follower?.stop()
    },
  }
}

/** `promise`'s outcome, or the abort's reason as soon as `signal` aborts. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}
