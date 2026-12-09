import type {
  CommandTransport,
  TransportAuthPort,
  TransportFailure,
  TransportMethod,
  TransportRequest,
  TransportResult,
} from './types'

interface ErrorEnvelope {
  error?: {
    code?: unknown
    message?: unknown
    request_id?: unknown
    details?: unknown
  }
}

export interface CreateCommandTransportOptions {
  baseUrl: string
  auth: TransportAuthPort
  fetch?: typeof globalThis.fetch
  defaultTimeoutMs?: number
  maxReadAttempts?: number
}

const SAFE_METHODS = new Set<TransportMethod>(['GET', 'HEAD'])
const RETRYABLE_STATUSES = new Set([502, 503, 504])
const ORGANIZATION_ID_HEADER = 'X-Kyumi-Organization-Id'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isSafeMethod(method: TransportMethod): boolean {
  return SAFE_METHODS.has(method)
}

function failure(
  value: Omit<TransportFailure, 'ok' | 'certainty'>,
  method: TransportMethod,
  mayHaveDispatched = false,
): TransportFailure {
  return {
    ok: false,
    ...value,
    certainty: !isSafeMethod(method) && mayHaveDispatched ? 'uncertain' : 'definite',
  }
}

async function responsePayload(
  response: Response,
  responseType: TransportRequest['responseType'],
): Promise<unknown> {
  if (responseType === 'blob' && response.ok) return response.blob()
  const text = await response.text()
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function errorEnvelope(payload: unknown): ErrorEnvelope['error'] {
  if (!isRecord(payload) || !isRecord(payload.error)) return undefined
  return payload.error
}

export function createCommandTransport({
  baseUrl,
  auth,
  fetch: fetchImpl = globalThis.fetch,
  defaultTimeoutMs = 15_000,
  maxReadAttempts = 1,
}: CreateCommandTransportOptions): CommandTransport {
  const normalizedBaseUrl = baseUrl.replace(/\/$/, '')
  const boundedReadAttempts = Math.max(1, Math.min(3, Math.floor(maxReadAttempts)))

  return {
    async request<TData, TBody = unknown>(
      request: TransportRequest<TBody>,
    ): Promise<TransportResult<TData>> {
      const safe = isSafeMethod(request.method)
      const attempts = safe ? boundedReadAttempts : 1

      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        if (request.signal?.aborted) {
          return failure({
            kind: 'cancelled',
            code: 'request_cancelled',
            message: 'The request was cancelled.',
            status: null,
            requestId: null,
            details: null,
          }, request.method)
        }

        // Deliberately immediately before dispatch, including each safe retry.
        // A keepalive request takes the credential known now when the port has
        // one: it goes as the page goes, before an awaited read could answer.
        let accessToken: string | null = null
        let activeOrganizationId: string | null = null
        const known = request.keepalive ? auth.peekCredentials?.() ?? null : null
        if (known) {
          accessToken = known.accessToken
          activeOrganizationId = known.activeOrganizationId
        } else {
          try {
            accessToken = await auth.getAccessToken()
            activeOrganizationId = await auth.getActiveOrganizationId?.() ?? null
          } catch {
            return failure({
              kind: 'auth',
              code: 'authentication_unavailable',
              message: 'Authentication could not be refreshed.',
              status: null,
              requestId: null,
              details: null,
            }, request.method)
          }
        }
        if (!accessToken && request.auth !== 'optional') {
          return failure({
            kind: 'auth',
            code: 'unauthenticated',
            message: 'Authentication is required.',
            status: 401,
            requestId: null,
            details: null,
          }, request.method)
        }

        const headers = new Headers(request.headers)
        const requestedOrganizationId = headers.get(ORGANIZATION_ID_HEADER)
        if (requestedOrganizationId && activeOrganizationId
          && requestedOrganizationId !== activeOrganizationId) {
          return failure({
            kind: 'auth',
            code: 'organization_context_conflict',
            message: 'The request organization does not match the active organization.',
            status: null,
            requestId: null,
            details: null,
          }, request.method)
        }
        if (!headers.has('Accept')) {
          headers.set(
            'Accept',
            request.responseType === 'blob' ? 'application/octet-stream' : 'application/json',
          )
        }
        if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
        if (activeOrganizationId) {
          headers.set(ORGANIZATION_ID_HEADER, activeOrganizationId)
        }
        if (request.operationId) headers.set('X-Operation-ID', request.operationId)
        if (request.idempotencyKey) headers.set('Idempotency-Key', request.idempotencyKey)
        if (request.body !== undefined) headers.set('Content-Type', 'application/json')

        const controller = new AbortController()
        let timedOut = false
        const abortFromCaller = () => controller.abort(request.signal?.reason)
        request.signal?.addEventListener('abort', abortFromCaller, { once: true })
        const timeout = globalThis.setTimeout(() => {
          timedOut = true
          controller.abort()
        }, request.timeoutMs ?? defaultTimeoutMs)

        try {
          const response = await fetchImpl(`${normalizedBaseUrl}${request.path}`, {
            method: request.method,
            headers,
            body: request.body === undefined ? undefined : JSON.stringify(request.body),
            signal: controller.signal,
            ...(request.keepalive ? { keepalive: true } : {}),
          })
          const payload = await responsePayload(response, request.responseType)
          const envelope = errorEnvelope(payload)
          const responseRequestId = response.headers.get('X-Request-ID')
          const envelopeRequestId = typeof envelope?.request_id === 'string'
            ? envelope.request_id
            : null
          const requestId = responseRequestId || envelopeRequestId

          if (!response.ok) {
            if (safe && RETRYABLE_STATUSES.has(response.status) && attempt < attempts) {
              continue
            }
            return failure({
              kind: 'http',
              code: typeof envelope?.code === 'string' ? envelope.code : `http_${response.status}`,
              message: typeof envelope?.message === 'string'
                ? envelope.message
                : 'The request could not be completed.',
              status: response.status,
              requestId,
              details: envelope?.details ?? null,
            }, request.method, response.status >= 500)
          }

          if (payload === undefined) {
            return failure({
              kind: 'invalid_response',
              code: 'invalid_response',
              message: 'The server returned an invalid response.',
              status: response.status,
              requestId,
              details: null,
            }, request.method, true)
          }

          return {
            ok: true,
            data: payload as TData,
            status: response.status,
            requestId,
          }
        } catch {
          if (request.signal?.aborted) {
            return failure({
              kind: 'cancelled',
              code: 'request_cancelled',
              message: 'The request was cancelled.',
              status: null,
              requestId: null,
              details: null,
            }, request.method, true)
          }
          if (timedOut) {
            return failure({
              kind: 'timeout',
              code: 'request_timeout',
              message: 'The request timed out.',
              status: null,
              requestId: null,
              details: null,
            }, request.method, true)
          }
          if (safe && attempt < attempts) continue
          return failure({
            kind: 'network',
            code: 'network_error',
            message: 'The server could not be reached.',
            status: null,
            requestId: null,
            details: null,
          }, request.method, true)
        } finally {
          globalThis.clearTimeout(timeout)
          request.signal?.removeEventListener('abort', abortFromCaller)
        }
      }

      return failure({
        kind: 'network',
        code: 'network_error',
        message: 'The server could not be reached.',
        status: null,
        requestId: null,
        details: null,
      }, request.method)
    },
  }
}
