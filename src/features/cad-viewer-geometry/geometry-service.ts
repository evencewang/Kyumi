/**
 * The app's measuring service for the lab viewer (card 6.2; design D6 "Client side", E1A, C9, 39 M3B). The lab's
 * own request goes to the app's route for the shown file version, `POST /v1/files/{fv}/cad-bundle/queries` (6.1),
 * signed as the person the viewer opened for, and the lab's answer comes back unchanged. The capability answer
 * (`health`) is the bundle read's `capabilities`, read without queueing a conversion (3.3c `queue=false`).
 *
 * Refusals are answers, never throws (the 2.12 contract, CC85): an HTTP refusal resolves `{ok: false, code, error,
 * status, retryAfter}`, so the module's quiet retries, its D11 words in their colours and its Retry (card 2.12, L23)
 * take a 429, 503 or 504 as a busy server. Only a request that never got an answer throws: the module reads that as a
 * failed fetch. This service is not `robust`: the module wraps it (retries, remembered answers, stale requests
 * cancelled). A sign-in that cannot be refreshed (the auth port throws) also throws: the module retries it quietly as
 * a failed fetch, then shows the error in red; the app's session handling owns sign-in (C9). Redirects are refused, so
 * the token never follows one.
 */
import { createSubjectBoundSupabaseTransportAuthPort, type TransportAuthPort } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { Capabilities, LabMeasureAnswer, ViewerServices } from '@kyumi-ai/cad-engine'

import { warmUpRequest } from './lib/warm-up-request'

/** 39 M3B, Evence's words: a file version the person can no longer read. */
export const NO_ACCESS_LINE = 'You no longer have access to this file.'
/** The route's own words for a model it cannot measure yet (`cad_query_runtime.py` `not_ready`), with no model shown. */
const NO_MODEL_LINE = 'Measuring is not available for this model right now.'

/** The 2.12 answer: the lab's `LabMeasureAnswer` with an HTTP refusal's status and its Retry-After as sent. */
export type CadMeasureAnswer = LabMeasureAnswer & { status?: number; retryAfter?: string | null }

/** The lab's measuring service, plus the host's warm-up query (open-importing-projects design D9). */
export type CadGeometryService = ViewerServices['geometry'] & {
  /**
   * One `references` query for face 0 of the converter's first part, on the route of the file version the bundle was
   * read for, so the query service loads the bundle's retained pack before the person's first measurement. The answer
   * is dropped unread, and nothing follows from it: no retry, no words, no reload of a superseded model.
   */
  warm(bundleId: string): Promise<void>
}

export interface CadGeometryServiceOptions {
  /** The model's file version now shown (the viewer loads the next model into the same instance). */
  fileVersionId: () => string | null
  /**
   * The file version a lab bundle id was read for (the host's bundle reads). A request goes to the file version of the
   * model it was made on, which stays on screen while the next one loads or after it fails (6.2 review fix 2); with none
   * known, to the one shown.
   */
  fileVersionFor?: (bundleId: string) => string | null
  /** The person the viewer opened for: every request is signed only while that person is the session's (CC89). */
  userId: () => string
  /**
   * A measure refused because the model it was made on was superseded (409 `cad_bundle_stale`, reason `superseded`):
   * the host reloads the bundle (cap-cad-bundle-polling D5, plan §3 re-key rule 5). The engine still draws its line.
   */
  onSuperseded?: (bundleId: string) => void
  auth?: TransportAuthPort
  baseUrl?: string
  fetchImpl?: typeof fetch
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/**
 * The answer's body as JSON, or null when it was read in full and is not JSON. A read that fails rejects: the module's
 * cancel stays an AbortError, and a connection dropped mid-body reads as a failed fetch (6.2 review fix 1).
 */
async function body(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return null
  try { return JSON.parse(text) as unknown } catch { return null }
}

/** The API's refusal envelope, `{error: {code, message, details}}`. */
function envelope(payload: unknown): { code: string | null; message: string | null; details: Record<string, unknown> | null } {
  const error = record(record(payload)?.error)
  return {
    code: typeof error?.code === 'string' ? error.code : null,
    message: typeof error?.message === 'string' ? error.message : null,
    details: record(error?.details),
  }
}

/** What an HTTP refusal says to the module (the 2.12 contract). */
export function refusalAnswer(status: number, payload: unknown, retryAfterHeader: string | null): CadMeasureAnswer {
  const lab = record(payload)
  // The lab's own failure (422 with `ok: false`): the lab's words, as it sent them.
  if (lab && lab.ok === false && typeof lab.error === 'string') return { ...lab, ok: false, status, retryAfter: retryAfterHeader }
  const { code, message, details } = envelope(payload)
  const retrySeconds = details?.retryAfterSeconds
  const retryAfter = retryAfterHeader ?? (typeof retrySeconds === 'number' ? String(retrySeconds) : null)
  // Another organisation's file version, or one taken away: M3B's line (39 M3B).
  const lost = status === 403 || (status === 404 && code === 'RESOURCE_NOT_FOUND')
  return {
    ok: false,
    code: code ?? `http_${status}`,
    error: lost ? NO_ACCESS_LINE : message ?? `The measuring service answered ${status}.`,
    status,
    retryAfter,
  }
}

export function createCadGeometryService(options: CadGeometryServiceOptions): CadGeometryService {
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args))
  const base = () => (options.baseUrl ?? getBackendApiBaseUrl()).replace(/\/$/, '')
  // One port per person: a sign-in as someone else in another tab signs nothing here.
  let port: { userId: string; auth: TransportAuthPort } | null = null
  const auth = () => {
    if (options.auth) return options.auth
    const userId = options.userId()
    if (port?.userId !== userId) port = { userId, auth: createSubjectBoundSupabaseTransportAuthPort(userId) }
    return port.auth
  }

  /** The signed headers, or null with no session for the person (the app's session handling takes over, C9). */
  const headers = async (): Promise<Headers | null> => {
    const signer = auth()
    const token = await signer.getAccessToken()
    if (!token) return null
    const result = new Headers({ Accept: 'application/json', Authorization: `Bearer ${token}` })
    const organizationId = await signer.getActiveOrganizationId?.()
    if (organizationId) result.set('X-Kyumi-Organization-Id', organizationId)
    return result
  }

  return {
    async health(o) {
      const fileVersionId = options.fileVersionId()
      if (!fileVersionId) throw new Error('Health unavailable')
      const signed = await headers()
      if (!signed) throw new Error('Health unavailable')
      const response = await fetchImpl(`${base()}/files/${encodeURIComponent(fileVersionId)}/cad-bundle?queue=false`, {
        headers: signed, redirect: 'error', ...(o?.signal ? { signal: o.signal } : {}),
      })
      const payload = await body(response)
      // The lab's own words for a health read that failed (lab-services.js createLabGeometry).
      if (!response.ok) throw new Error('Health unavailable')
      const capabilities = record(record(payload)?.capabilities)
      const version = typeof capabilities?.contractVersion === 'number' ? capabilities.contractVersion : 1
      const operations = Array.isArray(capabilities?.operations)
        ? capabilities.operations.filter((value): value is string => typeof value === 'string')
        : []
      // The lab's health shape (geometry-client.js normalizeCapabilities).
      const answer: Capabilities = { capabilities: { contractVersions: [version], operations } }
      return answer
    },

    async measure(request, o) {
      const fileVersionId = (request.bundleId ? options.fileVersionFor?.(request.bundleId) : null) ?? options.fileVersionId()
      if (!fileVersionId) return { ok: false, code: 'not_ready', error: NO_MODEL_LINE }
      const signed = await headers()
      if (!signed) {
        // C9: sign-in expiry is the app's session handling (34.8A); Measure says it in the transport's own words.
        return { ok: false, code: 'unauthenticated', error: 'Authentication is required.', status: 401, retryAfter: null }
      }
      signed.set('Content-Type', 'application/json')
      // A throw here (no answer at all, or the module's own cancel) is the module's failed fetch or stale request.
      const response = await fetchImpl(`${base()}/files/${encodeURIComponent(fileVersionId)}/cad-bundle/queries`, {
        method: 'POST', headers: signed, body: JSON.stringify(request), redirect: 'error', ...(o?.signal ? { signal: o.signal } : {}),
      })
      const payload = await body(response)
      if (response.ok) {
        const answer = record(payload)
        // A 200 that is not JSON throws, as the lab's own service does (createLabGeometry: response.json()): the module
        // reads it as a failed fetch.
        if (!answer) throw new Error(`The measuring service answered ${response.status}.`)
        return answer as CadMeasureAnswer
      }
      const refusal = refusalAnswer(response.status, payload, response.headers.get('Retry-After'))
      // A model superseded since it loaded (a re-key, 409 `details.reason`): the host reloads it; the module gets the
      // same answer as before and draws its own line for this request.
      if (response.status === 409 && refusal.code === 'cad_bundle_stale'
        && envelope(payload).details?.reason === 'superseded' && request.bundleId) {
        try { options.onSuperseded?.(request.bundleId) } catch (error) { (globalThis.reportError ?? console.error)(error) }
      }
      return refusal
    },

    async warm(bundleId) {
      const fileVersionId = options.fileVersionFor?.(bundleId) ?? options.fileVersionId()
      if (!fileVersionId) return
      const signed = await headers()
      if (!signed) return
      signed.set('Content-Type', 'application/json')
      const response = await fetchImpl(`${base()}/files/${encodeURIComponent(fileVersionId)}/cad-bundle/queries`, {
        method: 'POST', headers: signed, body: JSON.stringify(warmUpRequest(bundleId)), redirect: 'error',
      })
      await response.body?.cancel()
    },
  }
}
