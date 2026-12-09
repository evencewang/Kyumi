import type { LoadRequest } from '@kyumi-ai/cad-engine'

import type { CadBundleRead } from '@/features/cad-bundle'

import { bundleStep, loadUnitsFor } from './lab-viewer-services'

/**
 * Where one bundle read leaves the viewer, given the model of that file version on screen (open-cad-view-before-index
 * design Decision 2; AUTHORING C6): one pure table for every case of "view first, index after" (plan §15).
 *
 * | Answer                                   | Nothing     | The same view      | Another view | A ready model |
 * |------------------------------------------|-------------|--------------------|--------------|---------------|
 * | `preparing`, no view; `stale`, no display | `preparing` | `wait`             | `wait`       | `preparing`   |
 * | `preparing` with a view                   | `view`      | `wait`             | `view`       | `wait`        |
 * | `ready`; `stale` with a display           | `load`      | `attach`, `reload` | `reload`     | `load`        |
 * | `failed`, `unsupported`                   | `load`      | `indexing-failed`  | the same     | `load`        |
 *
 * `preparing` and `load` are today's steps (`bundleStep`): the Preparing frame, and a load that shows the model or the
 * failed line. `wait` keeps the model and reads on. `view` loads the view display with `indexing: true`. `attach`
 * attaches the index to the view on screen; `reload` is a full load in the camera on screen. `indexing-failed` keeps the
 * model and reports the index as failed.
 */
export type ViewerStep = 'preparing' | 'wait' | 'view' | 'attach' | 'reload' | 'load' | 'indexing-failed'

/**
 * The model of the file version on screen, as the host's record holds it: a view (the engine's `viewing`) with the unit
 * it was loaded in, or a ready model. The Preparing frame, a failed frame and another file's model count as nothing.
 */
export type ShownModel =
  | { kind: 'view'; bundleId: string; units: LoadRequest['units'] }
  | { kind: 'ready'; bundleId: string }

/**
 * The view an answer offers: only on `preparing`, and only with its bundle id, by which the host maps the engine's
 * events to the file version.
 */
export function offeredView(read: CadBundleRead): { url: string; byteLength: number } | null {
  return read.status === 'preparing' && read.bundleDigest ? read.view ?? null : null
}

/**
 * Whether a served answer's index can be attached to the view on screen (C6): the view is that bundle's, the answer
 * says the view equals the final drawing (null or absent is not true), and the file starts in the unit the view was
 * loaded in (the attach takes no unit; an unknown one counts as millimetres, the engine's default).
 */
export function attachable(read: CadBundleRead, shown: ShownModel | null): boolean {
  return shown?.kind === 'view'
    && shown.bundleId === read.bundleDigest
    && read.viewEqualsFinal === true
    && (loadUnitsFor(read.lengthUnit) ?? 'mm') === (shown.units ?? 'mm')
}

export function viewerStep(read: CadBundleRead, shown: ShownModel | null): ViewerStep {
  const view = offeredView(read)
  if (shown?.kind !== 'view') {
    // Nothing on screen, or a ready model: today's steps. An offered view loads only over nothing; a ready model stays
    // with its tools (the server offers no view while a bundle is served, so that cell guards against a slip).
    if (!view) return bundleStep(read)
    return shown ? 'wait' : 'view'
  }
  // A view of this file version is on screen, and nothing takes it away but a model that replaces it.
  if (view) return shown.bundleId === read.bundleDigest ? 'wait' : 'view'
  if (read.status === 'failed' || read.status === 'unsupported') return 'indexing-failed'
  if (bundleStep(read) === 'preparing') return 'wait'
  return attachable(read, shown) ? 'attach' : 'reload'
}
