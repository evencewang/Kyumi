import type { Orientation, OrientationAxis } from '@kyumi-ai/cad-engine'

import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * view-cube-axes (design.md 1 and 2; KYU-302): the file revision's Up and Front, shared by everyone who can read the file.
 *   GET /v1/file-versions/{id}/orientation   `{up, front, setBy: {id, name} | null, setAt | null, canEdit}`
 *   PUT /v1/file-versions/{id}/orientation   `{up, front}` (files.write); +Z / -Y removes the stored value
 * and `cad_orientation.changed.v1` on the project stream (payload `file_version_id, up, front, actor_user_id,
 * actor_name`) for every write and reset, never for a same-value save. A revision nobody turned is +Z / -Y.
 */
export type CadOrientationWire = components['schemas']['CadOrientationV1']
export type CadOrientationPair = { up: OrientationAxis; front: OrientationAxis }

export const CAD_ORIENTATION_EVENT = 'cad_orientation.changed.v1'
export const CAD_ORIENTATION_AXES: readonly OrientationAxis[] = Object.freeze(['+X', '-X', '+Y', '-Y', '+Z', '-Z'])
export const DEFAULT_CAD_ORIENTATION: Readonly<CadOrientationPair> = Object.freeze({ up: '+Z', front: '-Y' })
/** The first read and a switch's read wait at most this long, then open on the default, greyed (as the settings, CC93). */
export const CAD_ORIENTATION_READ_TIMEOUT_MS = 5_000

/**
 * What the viewer shows when the orientation could not be read (design.md 2 "Loading"): the default, with `canEdit` false,
 * so Up axis and Front are greyed and the app never saves over a value it has not seen.
 */
export const UNKNOWN_CAD_ORIENTATION: Readonly<Orientation> = Object.freeze({
  ...DEFAULT_CAD_ORIENTATION, canEdit: false, setBy: null, setAt: null,
})

export class CadOrientationError extends Error {
  readonly status: number | null
  readonly code: string
  /**
   * Review fix 2: a failure the viewer already shows (a read that failed leaves Up axis and Front greyed; a refused save
   * turns back with its red line), so it is not reported as an error. A malformed answer is a fault, never expected.
   * The engine reads this flag on a save's rejection (index.d.ts `ViewerServices.orientation`).
   */
  readonly expected: boolean

  constructor(message: string, status: number | null, code = 'cad_orientation_failed') {
    super(message)
    this.name = 'CadOrientationError'
    this.status = status
    this.code = code
    this.expected = code !== 'invalid_response'
  }
}

/** Review fix 2: a failed read or save the viewer already shows; anything else (a fault, a bug) is reported. */
export const isExpectedOrientationFailure = (error: unknown): boolean => (
  error instanceof CadOrientationError && error.expected
)

const isAxis = (value: unknown): value is OrientationAxis => (
  typeof value === 'string' && (CAD_ORIENTATION_AXES as readonly string[]).includes(value)
)
const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

/** Up and Front, when both are axes and Front is square to Up; else null. */
export function orientationPair(value: unknown): CadOrientationPair | null {
  if (!isRecord(value) || !isAxis(value.up) || !isAxis(value.front) || value.up[1] === value.front[1]) return null
  return { up: value.up, front: value.front }
}

export const isDefaultOrientation = (pair: CadOrientationPair) => (
  pair.up === DEFAULT_CAD_ORIENTATION.up && pair.front === DEFAULT_CAD_ORIENTATION.front
)
export const sameOrientation = (a: CadOrientationPair, b: CadOrientationPair) => a.up === b.up && a.front === b.front

/** The API's answer as the package's `Orientation`; a malformed answer throws (the viewer then shows the unknown state). */
export function orientationFromWire(value: unknown): Orientation {
  const pair = orientationPair(value)
  if (!pair || !isRecord(value) || typeof value.canEdit !== 'boolean') {
    throw new CadOrientationError('The saved orientation is invalid.', 500, 'invalid_response')
  }
  const by = isRecord(value.setBy) ? value.setBy : null
  return {
    ...pair,
    canEdit: value.canEdit,
    setBy: by ? { id: typeof by.id === 'string' ? by.id : null, name: typeof by.name === 'string' && by.name.trim() ? by.name : 'Someone' } : null,
    setAt: typeof value.setAt === 'string' ? value.setAt : null,
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({ baseUrl: getBackendApiBaseUrl(), auth: createSupabaseTransportAuthPort() })
}

const failure = (result: TransportFailure) => new CadOrientationError(result.message, result.status, result.code)
const path = (fileVersionId: string) => `/file-versions/${encodeURIComponent(fileVersionId)}/orientation`

export async function fetchCadOrientation(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<Orientation> {
  const result = await transport.request<unknown>({ method: 'GET', path: path(fileVersionId), signal, ...(timeoutMs ? { timeoutMs } : {}) })
  if (!result.ok) throw failure(result)
  return orientationFromWire(result.data)
}

export async function saveCadOrientation(
  fileVersionId: string,
  pair: CadOrientationPair,
  transport: CommandTransport = defaultTransport(),
): Promise<Orientation> {
  const body: components['schemas']['SaveCadOrientation'] = { up: pair.up, front: pair.front }
  const result = await transport.request<unknown, typeof body>({ method: 'PUT', path: path(fileVersionId), body })
  if (!result.ok) throw failure(result)
  return orientationFromWire(result.data)
}
