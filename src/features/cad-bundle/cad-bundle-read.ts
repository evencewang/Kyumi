import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The bundle read (design D5 "The read", card 3.3b): `GET /v1/files/{fv}/cad-bundle`. The reply is checked field by
 * field at run time, and one that does not match is refused rather than guessed at. One parser for every reader: the
 * lab viewer's host (4.1a) and the thumbnails of cards, previews and the tracing hero (4.11), which read with
 * `queue: false` (CC48) so they never start a conversion.
 */

type Wire = components['schemas']['CadBundleReadV1']

export type CadBundleStatus = Wire['status']

/**
 * The indexing progress of a running build whose view is published (open-cad-view-before-index design Decision 1;
 * AUTHORING C4): the parts whose index is made, the parts in all, and the share of the index work done.
 */
export interface CadBundleProgress {
  /** The running attempt, opaque: a reader starts its bar again when it changes. */
  generation: string
  done: number
  total: number
  /** From 0 to 1; null when the server's value is no number in that range. */
  fraction: number | null
}

export interface CadBundleRead {
  fileVersionId: string
  status: CadBundleStatus
  bundleDigest: string | null
  display: { url: string; byteLength: number } | null
  thumbnail: { url: string; byteLength: number } | null
  /**
   * The served bundle's deviation sidecar (restapi `deliver-cad-deviation-sidecar`; use-measured-pick-window design
   * Decision 4): its signed link, which the viewer's load hands to the engine; null when the read links none. Read
   * leniently, as a field the read added: absent from an older API, or when the link is malformed (the read still parses).
   */
  deviation?: { url: string; byteLength: number } | null
  /**
   * The view display of a running first build (restapi `publish-cad-view-before-index`; AUTHORING C4): the final drawing
   * without the index of faces and edges, on a `preparing` answer only. `bundleDigest` and `lengthUnit` are then the
   * view's, and `display` stays null. Read leniently, as `deviation` is: null for none, absent from an older API or when
   * malformed. A reader takes absent and null alike.
   */
  view?: { url: string; byteLength: number } | null
  /** The running attempt's indexing progress: only beside a `view` (C4), null until the build reports one. Lenient. */
  progress?: CadBundleProgress | null
  /**
   * On an answer that serves a bundle: whether the view its build published drew exactly this bundle. Null or absent
   * says nothing, which is not true. Lenient.
   */
  viewEqualsFinal?: boolean | null
  /** The STEP header's length unit name as the lab reads it (e.g. "millimetre"), null where it has none. */
  lengthUnit: string | null
  error: { code: string; message: string } | null
  /**
   * The bundle row's state version (restapi `long-poll-cad-bundle-read`): the `after` of the next read. Absent from an
   * older API, and where the file version has no row yet.
   */
  stateVersion?: number
  /** How long the server held this read, in milliseconds; absent when no wait was asked or allowed, or from an older API. */
  waitedMs?: number
  /** On a ready answer, how long the bundle had been ready when the server answered, in milliseconds. */
  readyAgeMs?: number
  /** The measuring operations the read lists (its `capabilities`; none while queries are off), when it lists them. */
  operations?: string[]
}

/** What one read asks (cap-cad-bundle-polling design D1): `wait` and `after` are ignored by an API without the long-poll. */
export interface CadBundleReadOptions {
  /** True (the viewer's own reads): a missing or stale bundle is queued. False: the same answer, nothing queued (CC48). */
  queue?: boolean
  /** Seconds the server may hold the read for a change after `after`. */
  wait?: number
  /** The state version the reader already has. */
  after?: number
  /** The request's timeout in milliseconds (a waiting read's is the wait plus 10 s); the transport's 15 s otherwise. */
  timeoutMs?: number
}

export class CadBundleRuntimeError extends Error {
  readonly code: string
  readonly status: number | null

  constructor(message: string, code: string, status: number | null = null) {
    super(message)
    this.name = 'CadBundleRuntimeError'
    this.code = code
    this.status = status
  }
}

const STATUSES = new Set<CadBundleStatus>(['preparing', 'ready', 'stale', 'failed', 'unsupported'])

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidResponse(): never {
  throw new CadBundleRuntimeError('The 3D model service returned an unexpected result.', 'invalid_response')
}

function failure(result: TransportFailure): CadBundleRuntimeError {
  return new CadBundleRuntimeError(result.message, result.code, result.status)
}

function link(value: unknown): { url: string; byteLength: number } | null {
  if (value === null || value === undefined) return null
  if (!record(value) || typeof value.url !== 'string' || !value.url
    || typeof value.byteLength !== 'number' || !Number.isFinite(value.byteLength)) invalidResponse()
  return { url: value.url, byteLength: value.byteLength }
}

/** An added link (the deviation sidecar's): the link, null for null, else absent. Never fails the read. */
function addedLink(value: unknown): { url: string; byteLength: number } | null | undefined {
  if (value === null) return null
  if (!record(value) || typeof value.url !== 'string' || !value.url || typeof value.byteLength !== 'number'
    || !Number.isInteger(value.byteLength) || value.byteLength < 0) return undefined
  return { url: value.url, byteLength: value.byteLength }
}

/** A long-poll field (design D1): a non-negative whole number, else absent. Never fails the read. */
function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

/** The added indexing progress (C4): the record, null for null, else absent. Never fails the read. */
function addedProgress(value: unknown): CadBundleProgress | null | undefined {
  if (value === null) return null
  if (!record(value)) return undefined
  // Opaque text; a number is kept as its text.
  const generation = typeof value.generation === 'number' && Number.isFinite(value.generation)
    ? String(value.generation) : value.generation
  const done = count(value.done)
  const total = count(value.total)
  if (typeof generation !== 'string' || !generation || done === undefined || total === undefined || done > total) return undefined
  const fraction = value.fraction
  return { generation, done, total, fraction: typeof fraction === 'number' && fraction >= 0 && fraction <= 1 ? fraction : null }
}

/** Reads and checks one bundle read answer. */
export function parseCadBundleRead(value: unknown): CadBundleRead {
  if (!record(value) || typeof value.fileVersionId !== 'string'
    || typeof value.status !== 'string' || !STATUSES.has(value.status as CadBundleStatus)) invalidResponse()
  const digest = value.bundleDigest
  if (digest !== undefined && digest !== null && typeof digest !== 'string') invalidResponse()
  const units = value.units
  if (units !== undefined && units !== null && !record(units)) invalidResponse()
  const length = record(units) ? units.length : null
  const error = value.error
  if (error !== undefined && error !== null
    && (!record(error) || typeof error.code !== 'string' || typeof error.message !== 'string')) invalidResponse()
  const stateVersion = count(value.stateVersion)
  const waitedMs = count(value.waitedMs)
  const readyAgeMs = count(value.readyAgeMs)
  // Read leniently, like the long-poll fields: a list the read cannot use is left out, never a refused read.
  const listed = record(value.capabilities) ? value.capabilities.operations : undefined
  const operations = Array.isArray(listed) ? listed.filter((name): name is string => typeof name === 'string') : undefined
  const deviation = addedLink(value.deviation)
  // The view-first fields (open-cad-view-before-index design Decision 1), read as `deviation` is. Progress is kept only
  // beside a view: an answer never carries one without the other (C4).
  const view = addedLink(value.view)
  const progress = addedProgress(value.progress)
  const viewEqualsFinal = value.viewEqualsFinal === null || typeof value.viewEqualsFinal === 'boolean'
    ? value.viewEqualsFinal : undefined
  return {
    fileVersionId: value.fileVersionId,
    status: value.status as CadBundleStatus,
    bundleDigest: typeof digest === 'string' ? digest : null,
    display: link(value.display),
    thumbnail: link(value.thumbnail),
    ...(deviation === undefined ? {} : { deviation }),
    ...(view === undefined ? {} : { view }),
    ...(progress === undefined || (progress && !view) ? {} : { progress }),
    ...(viewEqualsFinal === undefined ? {} : { viewEqualsFinal }),
    lengthUnit: typeof length === 'string' ? length : null,
    error: record(error) ? { code: error.code as string, message: error.message as string } : null,
    ...(stateVersion === undefined ? {} : { stateVersion }),
    ...(waitedMs === undefined ? {} : { waitedMs }),
    ...(readyAgeMs === undefined ? {} : { readyAgeMs }),
    ...(operations === undefined ? {} : { operations }),
  }
}

/** One bundle read. A read by anyone who may read the file queues a missing or stale bundle (answers preparing),
 * unless `queue` is false (3.3c: the same answer, nothing queued; CC48, for cards and lists). `wait` and `after` ask
 * the server to hold the read until the state changes (restapi `long-poll-cad-bundle-read`). */
export async function readCadBundle(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
  { queue = true, wait, after, timeoutMs }: CadBundleReadOptions = {},
): Promise<CadBundleRead> {
  const query = new URLSearchParams()
  if (!queue) query.set('queue', 'false')
  if (wait !== undefined) query.set('wait', String(wait))
  if (after !== undefined) query.set('after', String(after))
  const search = query.toString()
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/files/${encodeURIComponent(fileVersionId)}/cad-bundle${search && '?'}${search}`,
    signal,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
  if (!result.ok) throw failure(result)
  return parseCadBundleRead(result.data)
}

/**
 * Retry after a failed conversion (3.7, CC24): 202 queues a new conversion. A 409 `cad_bundle_busy` means one is
 * already pending or running, which is what Retry asks for, so it answers as a queued one.
 */
export async function retryCadBundle(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/files/${encodeURIComponent(fileVersionId)}/cad-bundle/retry`,
    signal,
  })
  if (result.ok || result.code === 'cad_bundle_busy' || result.status === 409) return
  throw failure(result)
}

/** The link parse, shared with the drawing thumbnail read (4.14b), which serves its picture in the same shape. */
export { link as parseCadBundleLink }
