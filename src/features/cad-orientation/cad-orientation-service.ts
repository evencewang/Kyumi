import type { Orientation } from '@kyumi-ai/cad-engine'

import type { CommandTransport, DomainEventEnvelopeV1 } from '@/features/_shared'

import {
  CAD_ORIENTATION_EVENT,
  CAD_ORIENTATION_READ_TIMEOUT_MS,
  CadOrientationError,
  fetchCadOrientation,
  isDefaultOrientation,
  orientationPair,
  sameOrientation,
  saveCadOrientation,
  UNKNOWN_CAD_ORIENTATION,
  type CadOrientationPair,
} from './cad-orientation-runtime-client'

// view-cube-axes G2b (design.md 2 "Loading", "Live change"): the orientation of the file revision on screen, read with the
// viewer's settings (the 3D slot's prefetch, before the viewer is made, so the first frame opens turned), saved for everyone
// on the file, and kept in step with the project stream's `cad_orientation.changed.v1`. A read that fails leaves the
// unknown state (the default, `canEdit` false): the viewer greys Up axis and Front and this service never saves over it.

export interface CadOrientationLoad {
  orientation: Orientation
  /** False when the read failed: the default is shown, greyed. */
  known: boolean
  error?: unknown
}

const copy = (value: Orientation): Orientation => ({ ...value, setBy: value.setBy ? { ...value.setBy } : value.setBy ?? null })

/** How long a prefetched read waits for the viewer that asked for it (as the settings' prefetch, D6). */
const PREFETCH_LIFE_MS = 10_000

interface Prefetched {
  userId: string
  fileVersionId: string
  transport: CommandTransport | undefined
  startedAt: number
  load: Promise<CadOrientationLoad>
}
let prefetched: Prefetched | null = null

async function readCadOrientation(
  { fileVersionId, signal, transport }: { fileVersionId: string; signal?: AbortSignal; transport?: CommandTransport },
): Promise<CadOrientationLoad> {
  try {
    const orientation = await fetchCadOrientation(fileVersionId, signal, transport, { timeoutMs: CAD_ORIENTATION_READ_TIMEOUT_MS })
    return { orientation, known: true }
  } catch (error) {
    signal?.throwIfAborted()
    return { orientation: copy(UNKNOWN_CAD_ORIENTATION), known: false, error }
  }
}

/** The orientation read, started with the viewer's code (with `prefetchCadViewerSettings`); the viewer's load takes it. */
export function prefetchCadOrientation(
  { userId, fileVersionId, transport }: { userId: string; fileVersionId: string; transport?: CommandTransport },
): void {
  const now = Date.now()
  if (prefetched && prefetched.userId === userId && prefetched.fileVersionId === fileVersionId
    && prefetched.transport === transport && now - prefetched.startedAt < PREFETCH_LIFE_MS) return
  prefetched = { userId, fileVersionId, transport, startedAt: now, load: readCadOrientation({ fileVersionId, transport }) }
}

/**
 * The first read of the viewer: a fresh prefetch of the same person, file and transport is taken (once), else a read.
 * Never rejects for a failed read (the unknown state, with the error); an abort rejects.
 */
export async function loadCadOrientation({
  fileVersionId, signal, transport, userId,
}: {
  fileVersionId: string
  signal?: AbortSignal
  transport?: CommandTransport
  userId?: string | null
}): Promise<CadOrientationLoad> {
  const held = prefetched
  if (userId && held && held.userId === userId && held.fileVersionId === fileVersionId && held.transport === transport) {
    if (Date.now() - held.startedAt < PREFETCH_LIFE_MS) {
      const load = await held.load
      signal?.throwIfAborted()
      if (prefetched === held) prefetched = null
      return { ...load, orientation: copy(load.orientation) }
    }
    prefetched = null
  }
  return readCadOrientation({ fileVersionId, signal, transport })
}

export interface CadOrientationChange {
  fileVersionId: string
  orientation: Orientation
  /** Who changed it (the event's actor name; "Someone" without one), for the notice; null from a reconcile's read of
   * the default, which names no one. */
  byName: string | null
  /** Review fix 5: this tab's own save, which the stream settled after someone else's change: shown without a notice
   * (never "changed by" the person who made it). */
  quiet?: boolean
}

export interface CadOrientationServiceOptions {
  initial: CadOrientationLoad
  fileVersionId: string
  /** The signed-in person: their own saves come back on the stream and change nothing here. */
  userId: string
  transport?: CommandTransport
  /** Someone else's change (or this person's in another tab) for the file version on screen: the host has the viewer
   * follow it (at rest, with the notice). */
  onRemoteChange?: (change: CadOrientationChange) => void
  /** A read that failed (a switch's, a reconcile's); a failed save rejects `save` instead. */
  onError?: (error: unknown) => void
}

export interface CadOrientationService {
  /** The orientation of the file version on screen (a fresh copy). */
  current(): Orientation
  readonly fileVersionId: string
  /** The person's change, saved for everyone on the file. Shown here at once; the answer replaces it; a refusal puts the
   * value before back and rejects. Refused at once while the orientation is not editable (unknown, or no files.write).
   * A change the stream brought while the save was on its way stays (the answer then resolves with it). */
  save(pair: CadOrientationPair): Promise<Orientation>
  /** Another file version in the same viewer: its orientation, read (the unknown state when the read fails). */
  openFile(fileVersionId: string, signal?: AbortSignal): Promise<Orientation>
  handleDomainEvent(event: DomainEventEnvelopeV1): Promise<void>
  /** Reads again and hands over a change (the stream's resync after a gap). */
  reconcile(): Promise<void>
  dispose(): void
}

/** How long this tab remembers a pair it saved, to know its own change when the stream brings it back. */
const OWN_ECHO_MS = 60_000

export function createCadOrientationService({
  initial, fileVersionId: firstFileVersion, userId, transport, onRemoteChange, onError,
}: CadOrientationServiceOptions): CadOrientationService {
  let fileVersionId = firstFileVersion
  let current = copy(initial.orientation)
  let disposed = false
  let saves = 0
  let inFlight = 0
  // How many changes the stream or a reconcile brought here: a save's answer never overwrites a newer one (review fix 4).
  let heard = 0
  // The pairs this tab saved for this file version, oldest first: the stream brings each back; one with a newer save of
  // this tab after it is already overtaken here.
  let sent: Array<{ pair: CadOrientationPair; at: number }> = []

  const report = (error: unknown) => {
    if (onError) onError(error)
    else (globalThis.reportError ?? console.error)(error)
  }
  const notify = (byName: string | null, { quiet = false }: { quiet?: boolean } = {}) => {
    if (disposed || !onRemoteChange) return
    try {
      onRemoteChange({ fileVersionId, orientation: copy(current), byName, ...(quiet ? { quiet: true } : {}) })
    } catch (error) { (globalThis.reportError ?? console.error)(error) }
  }

  async function save(pair: CadOrientationPair): Promise<Orientation> {
    if (disposed) throw new CadOrientationError('The viewer has closed.', null, 'disposed')
    if (current.canEdit !== true) throw new CadOrientationError('Up and Front cannot be changed here.', 403, 'not_editable')
    const id = fileVersionId
    const before = current
    const ticket = ++saves
    current = { ...current, up: pair.up, front: pair.front }
    // Review fix 4: a change from the stream (or a reconcile) after this save started is newer than its answer here.
    const seen = heard
    const now = Date.now()
    sent = [...sent.filter((entry) => now - entry.at < OWN_ECHO_MS), { pair: { ...pair }, at: now }]
    inFlight += 1
    try {
      const saved = await saveCadOrientation(id, pair, transport)
      if (disposed || id !== fileVersionId || ticket !== saves) return copy(saved)
      if (heard !== seen) return copy(current)
      current = copy(saved)
      return copy(saved)
    } catch (error) {
      if (!disposed && id === fileVersionId && ticket === saves && heard === seen) current = before
      throw error
    } finally {
      inFlight -= 1
    }
  }

  async function handleDomainEvent(event: DomainEventEnvelopeV1): Promise<void> {
    if (disposed || event.event_type !== CAD_ORIENTATION_EVENT) return
    if (event.payload?.file_version_id !== fileVersionId) return
    const pair = orientationPair(event.payload)
    if (!pair) { await reconcile(); return }
    const actorId = typeof event.payload.actor_user_id === 'string' ? event.payload.actor_user_id : event.actor?.id ?? null
    const name = typeof event.payload.actor_name === 'string' && event.payload.actor_name.trim() ? event.payload.actor_name : 'Someone'
    const who = isDefaultOrientation(pair) ? { setBy: null, setAt: null } : { setBy: { id: actorId, name }, setAt: event.occurred_at ?? null }
    if (actorId === userId) {
      const index = sent.findIndex((entry) => sameOrientation(entry.pair, pair))
      if (index >= 0) {
        const overtaken = index < sent.length - 1
        sent = sent.slice(index + 1)
        // This tab's own change coming back: an older one is overtaken by this tab's newer save; the latest only says who
        // and when, quietly. Review fix 5: when someone else's change landed in between, the stream says this one is the
        // last word: the viewer turns back to it, still without naming the person who made it.
        if (overtaken) return
        if (sameOrientation(current, pair)) { current = { ...current, ...who }; return }
        current = { ...current, ...pair, ...who }
        heard += 1
        notify(null, { quiet: true })
        return
      }
    }
    if (sameOrientation(current, pair)) { current = { ...current, ...who }; return }
    current = { ...current, ...pair, ...who }
    heard += 1
    notify(name)
  }

  async function reconcile(): Promise<void> {
    if (disposed || inFlight) return
    const id = fileVersionId
    let fresh: Orientation
    try {
      fresh = await fetchCadOrientation(id, undefined, transport)
    } catch (error) {
      report(error)
      return
    }
    if (disposed || id !== fileVersionId || inFlight) return
    // Review fix 1 (S1): a read that now succeeds after a failed one makes the rows editable again, so a change of
    // `canEdit` alone is handed over too (the viewer says nothing then: its notice is for a new Up or Front only).
    const changed = !sameOrientation(current, fresh) || current.canEdit !== fresh.canEdit
    current = copy(fresh)
    if (changed) { heard += 1; notify(current.setBy?.name ?? null) }
  }

  async function openFile(id: string, signal?: AbortSignal): Promise<Orientation> {
    if (id === fileVersionId) return copy(current)
    const load = await readCadOrientation({ fileVersionId: id, signal, transport })
    if (load.error) report(load.error)
    fileVersionId = id
    current = copy(load.orientation)
    sent = []
    saves += 1 // an older file's save answer never lands on this one
    return copy(current)
  }

  return {
    current: () => copy(current),
    get fileVersionId() { return fileVersionId },
    save,
    openFile,
    handleDomainEvent,
    reconcile,
    dispose() { disposed = true },
  }
}
