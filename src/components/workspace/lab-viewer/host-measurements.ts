import type { KeptMeasurements, ViewerServices } from '@kyumi-ai/cad-engine'

import {
  createCadMeasurementsRuntime,
  createCadMeasurementsService,
  type CadMeasurementsRuntime,
  type CadMeasurementsService,
} from '@/features/cad-viewer-measurements'

/**
 * Kept measurements and Measure History for the viewer on the node viewer (card 6.3b wiring; D8, 28.4A, R2-8A,
 * R3-9A). One viewer stays alive and loads the next model (25 R9), so its `services.measurements` is fixed at
 * `createViewer` while the file version changes under it. Each file version opened in this viewer keeps its own
 * service (6.3's routes), tagged with the bundle of its model on screen. A load reads the file version shown. A
 * save goes where the list's own tag says: during a switch the lab still holds the model before's History until the
 * next model is set (`measurement.js` setModel), so its save belongs to that file version, never the new one (6.3b
 * review fix 1). The reconversion note is the lab's line (CC81, card 2.10): no `note` here. A list made on a newer
 * bundle than the model on screen is held until that model shows (carry-kept-measurements-forward D5).
 */
export interface HostMeasurements {
  /** The contract's `services.measurements`, passed to `createViewer` once. */
  service: ViewerServices['measurements']
  /** The model's file version now shown; one opened before keeps its entry for a late save. */
  open(fileVersionId: string): void
  /** The bundle of that file version's model on screen (the engine's `model: ready`, cap-cad-bundle-polling D6). */
  setBundleId(fileVersionId: string, bundleId: string | null): void
  dispose(): void
}

interface Entry {
  fileVersionId: string
  bundleId: string | null
  service: CadMeasurementsService
}

const EMPTY: KeptMeasurements = { bundleId: null, items: [] }

export function createHostMeasurements(options: {
  /** The signed-in person's id, read when a file version opens: its calls are bound to that person (CC89). */
  userId?: () => string
  runtimeFor?: (fileVersionId: string) => CadMeasurementsRuntime
  /** The bundle the server serves for a file version now: one fresh read, never a cached answer (D5). */
  servedBundleId?: (fileVersionId: string, signal: AbortSignal) => Promise<string | null>
  /** A held list waits for a newer model than `shownBundleId`, the one on screen: the host loads it. */
  onBehind?: (shownBundleId: string) => void
  report?: (error: unknown) => void
} = {}): HostMeasurements {
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const runtimeFor = options.runtimeFor ?? ((fileVersionId: string) => createCadMeasurementsRuntime({
    fileVersionId,
    userId: options.userId?.() ?? '',
  }))
  const entries = new Map<string, Entry>()
  let current: Entry | null = null

  const { servedBundleId, onBehind } = options
  const serviceFor = (entry: Entry) => createCadMeasurementsService({
    runtime: runtimeFor(entry.fileVersionId),
    bundleId: () => entry.bundleId,
    ...(servedBundleId ? { servedBundleId: (signal: AbortSignal) => servedBundleId(entry.fileVersionId, signal) } : {}),
    onBehind: (_served, shown) => onBehind?.(shown),
    report,
  })

  const open = (fileVersionId: string) => {
    if (current?.fileVersionId === fileVersionId) return
    // The model before: its reads end (a late load never shows on this one); its saves still land.
    current?.service.dispose()
    const known = entries.get(fileVersionId)
    if (known) {
      // Back to a file version shown before: a fresh service, its reads alive again, the same bundle.
      known.service = serviceFor(known)
      current = known
      return
    }
    const entry: Entry = { fileVersionId, bundleId: null, service: null as unknown as CadMeasurementsService }
    entry.service = serviceFor(entry)
    entries.set(fileVersionId, entry)
    current = entry
  }

  /** Where a list belongs: the entry of the model it was made on, the current one first. */
  const entryFor = (list: KeptMeasurements): Entry | null => {
    if (list.bundleId) {
      if (current?.bundleId === list.bundleId) return current
      for (const entry of entries.values()) if (entry.bundleId === list.bundleId) return entry
    }
    // No entry made it: a reconversion of the file shown (its service keeps only this conversion's records).
    if (current?.bundleId) return current
    return null
  }

  return {
    service: {
      // With no model shown there is nothing kept to read.
      load: () => current ? current.service.services.load() : Promise.resolve(EMPTY),
      save: async (list) => {
        const entry = entryFor(list)
        if (!entry) {
          if (list.items.length) report(new Error('Kept measurements were not saved: no model to save them on.'))
          return
        }
        await entry.service.services.save(list)
      },
    },
    open,
    setBundleId: (fileVersionId, bundleId) => {
      const entry = entries.get(fileVersionId)
      if (entry) entry.bundleId = bundleId
    },
    dispose: () => {
      for (const entry of entries.values()) entry.service.dispose()
      entries.clear()
      current = null
    },
  }
}
