import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
  type components,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { ApiKeyScope } from './lib/api-key-scopes'

export type ApiKey = components['schemas']['ApiKeyProjection']
export type CreatedApiKey = components['schemas']['CreatedApiKeyProjection']
export type ApiKeyList = components['schemas']['ApiKeyList']
export type ApiSessionRequest = components['schemas']['ApiSessionRequestProjection']

export class ApiKeyRuntimeError extends Error {
  readonly code: string
  readonly status: number | null

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'ApiKeyRuntimeError'
    this.code = failure.code
    this.status = failure.status
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function record<T>(value: unknown): T {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The API keys service returned an unexpected result.')
  }
  return value as T
}

function failed(result: TransportFailure): never {
  throw new ApiKeyRuntimeError(result)
}

function keysPath(organizationId: string): string {
  return `/organizations/${encodeURIComponent(organizationId)}/api-keys`
}

function sessionRequestPath(organizationId: string, userCode: string): string {
  return `/organizations/${encodeURIComponent(organizationId)}/api-sessions/${encodeURIComponent(userCode)}`
}

export async function fetchApiKeysRuntime(
  organizationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ApiKeyList> {
  const result = await transport.request<ApiKeyList>({ method: 'GET', path: keysPath(organizationId), signal })
  if (!result.ok) failed(result)
  return record<ApiKeyList>(result.data)
}

/**
 * A key for the signed-in member. The answer carries the key itself, the only
 * time it is ever sent; the server keeps no receipt of it, so a retry makes
 * another key rather than replaying this one.
 */
export async function createApiKeyRuntime(
  input: { organizationId: string; name: string; scopes: ApiKeyScope[]; expiresAt: string | null },
  transport: CommandTransport = defaultTransport(),
): Promise<CreatedApiKey> {
  const result = await transport.request<CreatedApiKey, {
    name: string
    scopes: ApiKeyScope[]
    expires_at: string | null
  }>({
    method: 'POST',
    path: keysPath(input.organizationId),
    body: { name: input.name, scopes: input.scopes, expires_at: input.expiresAt },
    operationId: crypto.randomUUID(),
  })
  if (!result.ok) failed(result)
  return record<CreatedApiKey>(result.data)
}

/** Revoke a key; the answer is the key, revoked. A retry answers the same. */
export async function revokeApiKeyRuntime(
  input: { organizationId: string; apiKeyId: string },
  transport: CommandTransport = defaultTransport(),
): Promise<ApiKey> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<ApiKey>({
    method: 'DELETE',
    path: `${keysPath(input.organizationId)}/${encodeURIComponent(input.apiKeyId)}`,
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record<ApiKey>(result.data)
}

/** What the approval page shows the key's issuer; anyone else gets not found. */
export async function fetchApiSessionRequestRuntime(
  input: { organizationId: string; userCode: string },
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ApiSessionRequest> {
  const result = await transport.request<ApiSessionRequest>({
    method: 'GET',
    path: sessionRequestPath(input.organizationId, input.userCode),
    signal,
  })
  if (!result.ok) failed(result)
  return record<ApiSessionRequest>(result.data)
}

/** Approve (for one hour) or deny a program's API session. */
export async function decideApiSessionRuntime(
  input: { organizationId: string; userCode: string; approve: boolean },
  transport: CommandTransport = defaultTransport(),
): Promise<ApiSessionRequest> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<ApiSessionRequest, { approve: boolean }>({
    method: 'POST',
    path: `${sessionRequestPath(input.organizationId, input.userCode)}/decision`,
    body: { approve: input.approve },
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record<ApiSessionRequest>(result.data)
}
