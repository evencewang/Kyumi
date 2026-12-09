import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
} from '@/features/_shared'
import { parseCadBundleLink } from '@/features/cad-bundle'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The drawing thumbnail read (cad-lab-port-v2 3.8d and 4.14b, 58.15 A): `GET /v1/files/{fv}/drawing-thumbnail`, the
 * drawing's first page fitted into the bundle thumbnail's 512 px square, answered in the bundle read's shape (status,
 * `thumbnail {url, byteLength}`) with the bundle read's link parse. The read never queues processing: the upload's
 * kickoff and the side card's Retry do (R166). Only `ready` with a thumbnail has a picture; every other answer (`ready`
 * with none is a render the processing skipped), and a read that fails or is refused, is "no picture" (62.26 B: the
 * pill on the plain ground), never an error.
 */

type Wire = components['schemas']['DrawingThumbnailReadV1']

type DrawingThumbnailStatus = Wire['status']

export interface DrawingThumbnailRead {
  fileVersionId: string
  status: DrawingThumbnailStatus
  thumbnail: { url: string; byteLength: number } | null
}

export type DrawingThumbnail =
  | { kind: 'thumbnail'; url: string }
  | { kind: 'none'; status: DrawingThumbnailStatus | 'unreadable' }

const STATUSES = new Set<DrawingThumbnailStatus>(['preparing', 'ready', 'failed', 'unsupported'])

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
  throw new Error('The drawing thumbnail read returned an unexpected result.')
}

/** Reads and checks one drawing thumbnail answer; one that does not match is refused rather than guessed at. */
export function parseDrawingThumbnailRead(value: unknown): DrawingThumbnailRead {
  if (!record(value) || typeof value.fileVersionId !== 'string'
    || typeof value.status !== 'string' || !STATUSES.has(value.status as DrawingThumbnailStatus)) invalidResponse()
  return {
    fileVersionId: value.fileVersionId,
    status: value.status as DrawingThumbnailStatus,
    thumbnail: parseCadBundleLink(value.thumbnail),
  }
}

/** One drawing thumbnail read. It throws on a refused or malformed answer; `fetchDrawingThumbnail` never does. */
export async function readDrawingThumbnail(
  fileVersionId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<DrawingThumbnailRead> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/files/${encodeURIComponent(fileVersionId)}/drawing-thumbnail`,
    signal,
  })
  if (!result.ok) throw new Error(result.message)
  return parseDrawingThumbnailRead(result.data)
}

/** The read's picture, if it has one: only `ready` with a thumbnail. */
function drawingThumbnailOf(read: DrawingThumbnailRead): DrawingThumbnail {
  return read.status === 'ready' && read.thumbnail
    ? { kind: 'thumbnail', url: read.thumbnail.url }
    : { kind: 'none', status: read.status }
}

/** The read for a preview: any failure (no access, a server error, a malformed answer) is "no picture". */
export async function fetchDrawingThumbnail(
  fileVersionId: string,
  signal?: AbortSignal,
  transport?: CommandTransport,
): Promise<DrawingThumbnail> {
  try {
    return drawingThumbnailOf(await readDrawingThumbnail(fileVersionId, signal, transport))
  } catch (error) {
    if (signal?.aborted) throw error
    return { kind: 'none', status: 'unreadable' }
  }
}
