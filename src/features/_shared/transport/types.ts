export type TransportMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface TransportRequest<TBody = unknown> {
  method: TransportMethod
  path: string
  body?: TBody
  headers?: HeadersInit
  signal?: AbortSignal
  timeoutMs?: number
  auth?: 'required' | 'optional'
  operationId?: string
  idempotencyKey?: string
  responseType?: 'json' | 'blob'
  /**
   * Sent with `fetch`'s `keepalive`, so it still reaches the server when the
   * page goes (a reload or a close) right after it leaves.
   */
  keepalive?: boolean
}

export interface TransportSuccess<TData> {
  ok: true
  data: TData
  status: number
  requestId: string | null
}

export type TransportFailureKind =
  | 'auth'
  | 'cancelled'
  | 'timeout'
  | 'network'
  | 'http'
  | 'invalid_response'

export interface TransportFailure {
  ok: false
  kind: TransportFailureKind
  code: string
  message: string
  status: number | null
  requestId: string | null
  details: unknown
  /** A mutation may have reached the server even though no response arrived. */
  certainty: 'definite' | 'uncertain'
}

export type TransportResult<TData> = TransportSuccess<TData> | TransportFailure

export interface TransportAuthPort {
  /** Return the current credential at dispatch time; never cache it in transport. */
  getAccessToken: () => Promise<string | null>
  /** Return the active org selector at dispatch time; the backend still validates it. */
  getActiveOrganizationId?: () => Promise<string | null>
  /**
   * The credential known right now, without waiting, or null when none is.
   * Only a `keepalive` request reads it: one sent as the page goes cannot
   * wait for the session read, which the page is gone before it answers.
   */
  peekCredentials?: () => { accessToken: string; activeOrganizationId: string | null } | null
}

export interface CommandTransport {
  request: <TData, TBody = unknown>(
    request: TransportRequest<TBody>,
  ) => Promise<TransportResult<TData>>
}
