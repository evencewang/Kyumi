// The test page's fixtures (cards 4.8a, 4.8b; 22.4C, CC36, CC37): lab display files made by
// `node scripts/lab-fixtures.mjs`, served by the development server at /__lab-fixtures/ (vite.config.ts), never
// committed and never in a production build.

import type { CadBundleProgress, CadBundleRead } from '@/features/cad-bundle'

const LAB_FIXTURES_BASE = '/__lab-fixtures'
export const LAB_FIXTURE_PARAM = 'fixture'
/** `?load=<any>`: a new value loads the fixture again into the same viewer, as the lab's Open does with the same file (4.10b). */
export const LAB_LOAD_PARAM = 'load'
/** `?geometry=lab`: the lab's own measuring service at /api, as the lab page has it (4.10b, CC-4.10b-a). */
export const LAB_GEOMETRY_PARAM = 'geometry'
/**
 * `?sidecar=<variant>` (use-measured-pick-window task 5.2): the deviation sidecar the stand-in read links. None given:
 * the fixture's own (the converter's), when it has one; `none`: no link; `fails`: a link that answers 404; any of the
 * script's invalid variants (`other-bundle`, `unknown-algorithm`, `not-finite`, `out-of-range`, `analytic`, `oversize`):
 * that file, which the engine ignores (no link when the fixture has no such variant).
 */
export const LAB_SIDECAR_PARAM = 'sidecar'
/**
 * `?indexing=<script>` (open-cad-view-before-index task 5.1, design Decision 8): the stand-in read answers as a build
 * that can be viewed before its index is ready, one answer per read (the last one repeats):
 * - `view`: viewable, with progress rising to half, and it stays so;
 * - `attach`: viewable with progress rising at each read, then ready with `viewEqualsFinal: true`: the index is attached;
 * - `reload`: the same, ready with `viewEqualsFinal: false`: the full model loads in the camera on screen;
 * - `mismatch`: as `attach`, from the view the engine's attach refuses (another generation): the full model loads;
 * - `failed`: viewable, then failed: the model stays.
 * None given: one ready answer, as before. Any other word rejects the read, never a quiet fallback (CC36).
 */
export const LAB_INDEXING_PARAM = 'indexing'
export const LAB_INDEXING_SCRIPTS = ['view', 'attach', 'reload', 'mismatch', 'failed'] as const
export type LabIndexingScript = (typeof LAB_INDEXING_SCRIPTS)[number]
/** No `?fixture=`: the drone, by the corpus file's name (`drone.stp`; CC36). */
export const DEFAULT_LAB_FIXTURE = 'drone'

/** One fixture of the script's manifest (the fixtures map 4.10b reads). */
export interface LabFixtureEntry {
  name: string
  file: string
  display?: string
  displayBytes?: number
  bundleId?: string | null
  error?: string
  /** The converter's deviation sidecar beside the display file, when it wrote one, and the script's invalid variants. */
  deviation?: string
  deviationBytes?: number
  deviationVariants?: Record<string, { file: string; bytes: number }>
  /**
   * The build's view display beside the display file, and the same view under another generation (the script's
   * `<name>.view.kcb` and `<name>.view-mismatch.kcb`); `viewSource` says whether the converter wrote the view itself or
   * the script derived it from the display.
   */
  view?: string
  viewBytes?: number
  viewMismatch?: string
  viewMismatchBytes?: number
  viewSource?: 'converter' | 'derived'
}

export interface LabFixturesManifest {
  version: number
  fixtures: Record<string, LabFixtureEntry>
}

function fixtureUrl(entry: LabFixtureEntry): string {
  return `${LAB_FIXTURES_BASE}/${encodeURIComponent(entry.display ?? '')}`
}

/** The read's deviation sidecar link for a fixture and the page's `?sidecar=` (task 5.2), or null for none. */
function sidecarLink(name: string, entry: LabFixtureEntry, asked: string | null): { url: string; byteLength: number } | null {
  const wanted = asked?.trim() || null
  if (wanted === 'none') return null
  const link = (file: string, byteLength: number) => ({ url: `${LAB_FIXTURES_BASE}/${encodeURIComponent(file)}`, byteLength })
  if (wanted === 'fails') return link(`${name}.deviation-missing.json`, 0)
  if (wanted) {
    const variant = entry.deviationVariants?.[wanted]
    return variant ? link(variant.file, variant.bytes) : null
  }
  return entry.deviation ? link(entry.deviation, entry.deviationBytes ?? 0) : null
}

/** The manifest, or null when the script has not run. */
export async function fetchLabFixtures(signal?: AbortSignal): Promise<LabFixturesManifest | null> {
  const response = await fetch(`${LAB_FIXTURES_BASE}/manifest.json`, { signal, cache: 'no-store' })
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`The fixtures manifest answered ${response.status}.`)
  const manifest = (await response.json()) as LabFixturesManifest
  if (!manifest || typeof manifest.fixtures !== 'object') throw new Error('The fixtures manifest has no fixtures.')
  return manifest
}

/** What the page loads: the asked fixture, or why it cannot. Never a quiet fallback to another fixture (CC36). */
export type LabFixtureChoice =
  | { status: 'ready'; name: string; entry: LabFixtureEntry }
  | { status: 'missing'; name: string; reason: string }

export function chooseFixture(manifest: LabFixturesManifest | null, asked: string | null): LabFixtureChoice {
  const name = asked?.trim() || DEFAULT_LAB_FIXTURE
  if (!manifest) {
    return { status: 'missing', name, reason: 'No fixtures yet: run node scripts/lab-fixtures.mjs in the app folder.' }
  }
  const entry = manifest.fixtures[name]
  if (!entry) return { status: 'missing', name, reason: `No fixture named "${name}" in the fixtures map.` }
  if (entry.error || !entry.display) {
    return { status: 'missing', name, reason: `The fixture "${name}" did not convert: ${entry.error ?? 'no display file'}` }
  }
  return { status: 'ready', name, entry }
}

/** The script's running attempt, and its parts: the progress counts four. */
const LAB_INDEXING_GENERATION = 'lab-test-indexing'
const LAB_INDEXING_PARTS = 4
const indexed = (done: number): CadBundleProgress => ({
  generation: LAB_INDEXING_GENERATION, done, total: LAB_INDEXING_PARTS, fraction: done / LAB_INDEXING_PARTS,
})

/**
 * The stand-in read's answers for a fixture, in order, as the API answers them (AUTHORING C4); the last one repeats.
 * Pure. With no script: the one ready answer. With a script (`LAB_INDEXING_PARAM`): a build whose view is offered first,
 * the fixture's view display (`entry.view`, or `entry.viewMismatch` for `mismatch`) under the fixture's own bundle id.
 */
export function fixtureAnswers(
  fileVersionId: string,
  name: string,
  entry: LabFixtureEntry,
  { sidecar = null, script = null }: { sidecar?: string | null; script?: LabIndexingScript | null } = {},
): CadBundleRead[] {
  const deviation = sidecarLink(name, entry, sidecar)
  const served: CadBundleRead = {
    fileVersionId,
    status: 'ready',
    bundleDigest: entry.bundleId ?? null,
    display: { url: fixtureUrl(entry), byteLength: entry.displayBytes ?? 0 },
    thumbnail: null,
    ...(deviation ? { deviation } : {}),
    lengthUnit: null,
    error: null,
  }
  if (!script) return [served]
  const [file, bytes] = script === 'mismatch' ? [entry.viewMismatch, entry.viewMismatchBytes] : [entry.view, entry.viewBytes]
  const viewable = (progress: CadBundleProgress | null): CadBundleRead => ({
    fileVersionId,
    status: 'preparing',
    bundleDigest: entry.bundleId ?? null,
    display: null,
    thumbnail: null,
    view: { url: `${LAB_FIXTURES_BASE}/${encodeURIComponent(file ?? '')}`, byteLength: bytes ?? 0 },
    progress,
    lengthUnit: null,
    error: null,
  })
  const rising = [viewable(null), viewable(indexed(1)), viewable(indexed(2))]
  if (script === 'view') return rising
  if (script === 'failed') {
    return [...rising.slice(0, 2), {
      fileVersionId, status: 'failed', bundleDigest: null, display: null, thumbnail: null, lengthUnit: null,
      error: { code: 'conversion_failed', message: 'File processing failed.' },
    }]
  }
  return [...rising, viewable(indexed(LAB_INDEXING_PARTS)), { ...served, viewEqualsFinal: script !== 'reload' }]
}

/**
 * The bundle read for a choice (card 4.8c): the local stand-in for `GET /v1/files/{fv}/cad-bundle`, handed to the
 * app's host (4.1a), which fetches the display link with the load's signal (CC39). A missing fixture's read rejects,
 * so the module draws its own failed state with the reason (CC36). Use-measured-pick-window task 5.2: it links the
 * fixture's deviation sidecar as the API's read does (`sidecar`, the page's `?sidecar=`), so the host hands it to the
 * engine through the app's own wiring. Open-cad-view-before-index task 5.1: with `indexing` (the page's `?indexing=`)
 * it steps through that script's answers (`fixtureAnswers`), one per read, so the host shows the view first.
 */
export function fixtureBundleRead(
  choice: LabFixtureChoice,
  sidecar: string | null = null,
  indexing: string | null = null,
): (fileVersionId: string) => Promise<CadBundleRead> {
  if (choice.status === 'missing') return () => Promise.reject(new Error(choice.reason))
  const { entry, name } = choice
  const asked = indexing?.trim() || null
  const script = LAB_INDEXING_SCRIPTS.find((known) => known === asked) ?? null
  if (asked && !script) {
    return () => Promise.reject(new Error(`No indexing script named "${asked}": ${LAB_INDEXING_SCRIPTS.join(', ')}.`))
  }
  if (script && !(script === 'mismatch' ? entry.viewMismatch : entry.view)) {
    return () => Promise.reject(new Error(`The fixture "${name}" has no view display: run node scripts/lab-fixtures.mjs again.`))
  }
  let reads = 0
  return async (fileVersionId) => {
    const answers = fixtureAnswers(fileVersionId, name, entry, { sidecar, script })
    const answer = answers[Math.min(reads, answers.length - 1)]!
    reads += 1
    return answer
  }
}
