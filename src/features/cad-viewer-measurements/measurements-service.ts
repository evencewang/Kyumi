/**
 * The app's measurements service for the lab viewer (card 6.3b; design D8, 28.4A, R2-8A, R3-9A). Kept measurements and
 * Measure History are the person's, per file version, on the server (6.3's routes), as one list the lab loads and saves
 * whole (`measurement-history.js` records).
 *
 * Each record carries the lab bundle id it was made on, and the server decides whether a list outlives a rebuild
 * (carry-kept-measurements-forward; restapi decouple-cad-bundle-identity): a list made on the same exact geometry comes
 * back re-tagged to the bundle served, so the lab restores it whole, with no line and no save. A list it did not carry
 * keeps its old tag: the lab says so once (its own line) and its next save leaves those records out, so they clear.
 * This service loads and saves; it never clears a list itself.
 *
 * One case is the viewer's own (design D5): a list tagged with the bundle the server now serves while the screen still
 * shows an older one (a rebuild landed between the two reads). The lab would clear it as an earlier conversion's, so it
 * is held: the lab gets no records, nothing is saved while that older model is shown, and the host loads the newer one.
 */
import type { KeptMeasurements, MeasurementRecord, ViewerServices } from '@kyumi-ai/cad-engine'

import type { CadMeasurementsRuntime } from './measurements-runtime-client'

/** The server's bundle id: the bundle read's `bundleDigest` (6.3 checks the form). */
const BUNDLE_ID = /^[0-9a-f]{64}$/

export interface CadMeasurementsServiceOptions {
  runtime: CadMeasurementsRuntime
  /** The lab bundle id of the model shown (the `LoadRequest`'s `bundleId`); null before one is known. */
  bundleId: () => string | null
  /**
   * The bundle the server serves now, from a fresh read, never a cached answer (design D5). Asked only when a list
   * comes back tagged with another bundle than the one shown; without it such a list goes to the lab as it came.
   */
  servedBundleId?: (signal: AbortSignal) => Promise<string | null>
  /** A list made on `servedBundleId`, newer than `shownBundleId`, is held: the host loads the newer model. */
  onBehind?: (servedBundleId: string, shownBundleId: string) => void
  /** Where a failure nobody awaits is reported (a failed served read, a save dropped while a newer list is held). */
  report?: (error: unknown) => void
}

export interface CadMeasurementsService {
  /** The contract's `services.measurements`, passed to `createViewer`. */
  services: ViewerServices['measurements']
  /** Ends reads in flight; a save already sent still lands. */
  dispose(): void
}

function records(value: unknown): MeasurementRecord[] {
  return Array.isArray(value)
    ? value.filter((item): item is MeasurementRecord => Boolean(item) && typeof item === 'object')
    : []
}

/** The conversion a record was made on: its own tag, else the list's. */
function madeOn(record: MeasurementRecord, listBundleId: string | null): string | null {
  return typeof record.bundleId === 'string' && record.bundleId ? record.bundleId : listBundleId
}

export function createCadMeasurementsService(options: CadMeasurementsServiceOptions): CadMeasurementsService {
  const { runtime } = options
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const lifetime = new AbortController()
  const alive = () => !lifetime.signal.aborted
  /** The model shown when a list made on a newer bundle came back: nothing is saved while it is still the one shown. */
  let heldOn: string | null = null
  /** Saves go one after the other, so the last one sent is the one kept. */
  let writes: Promise<unknown> = Promise.resolve()

  // The tag and the list only, never the answer's `exactDigest` or `carriedForward`: the server stamps a list (D3).
  const write = (bundleId: string, items: MeasurementRecord[]) => {
    const run = writes.then(() => runtime.write({ body: { bundleId, measurements: items as unknown as Record<string, unknown>[] } }))
    writes = run.catch(() => undefined)
    return run
  }

  const load: ViewerServices['measurements']['load'] = async () => {
    // A hold ends once its model is no longer the one shown (the newer model is on screen).
    if (heldOn !== options.bundleId()) heldOn = null
    const saved = await runtime.read({ signal: lifetime.signal })
    // As the server answers it: a list it carried forward is tagged with the model shown and restores whole; any other
    // tag is the lab's to judge.
    const list: KeptMeasurements = { bundleId: saved.bundleId ?? null, items: records(saved.measurements) }
    const current = options.bundleId()
    if (!options.servedBundleId || !list.items.length || !list.bundleId || list.bundleId === current
      || !current || !BUNDLE_ID.test(current) || !alive()) return list
    // Another tag: one fresh read says whether the server already serves it, so the screen is behind (D5).
    let served: string | null
    try {
      served = await options.servedBundleId(lifetime.signal)
    } catch (error) {
      // Ended with the viewer: still an abort. Any other failure (a network blip) takes today's path: it is reported,
      // and the list goes to the lab as it came.
      if (!alive()) throw error
      report(error)
      return list
    }
    if (served !== list.bundleId || !alive() || options.bundleId() !== current) return list
    heldOn = current
    try { options.onBehind?.(served, current) } catch (error) { report(error) }
    return { bundleId: served, items: [] }
  }

  const save: ViewerServices['measurements']['save'] = async (list) => {
    // Tagged with the model shown, never the list's own tag: during a switch the lab may still hold the model
    // before's History (the host routes such a save by its tag, 6.3b review fix 1).
    const current = options.bundleId()
    if (!current || !BUNDLE_ID.test(current)) {
      // No model to tag the list with: nothing is saved (a save before the first model).
      if (list.items.length) report(new Error('Kept measurements were not saved: no model is shown.'))
      return
    }
    if (current === heldOn) {
      // A newer list waits on the server for its model: a save from this one would replace it (D5).
      if (list.items.length) report(new Error('Kept measurements were not saved: a newer model of this file is loading.'))
      return
    }
    // Records made on an earlier conversion clear: they are never saved again.
    await write(current, records(list.items).filter((item) => madeOn(item, list.bundleId) === current))
  }

  return {
    services: { load, save },
    dispose: () => { lifetime.abort() },
  }
}
