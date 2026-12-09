import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export interface AuthContextWire {
  profile: unknown
  org_memberships: unknown[]
  capabilities: unknown
  policy_registry?: unknown
}

export class AuthContextRuntimeError extends Error {
  readonly code: string
  readonly status: number | null

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'AuthContextRuntimeError'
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

export async function fetchAuthContextRuntime(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<AuthContextWire> {
  const result = await transport.request<AuthContextWire>({
    method: 'GET',
    path: '/auth/context',
    signal,
  })
  if (!result.ok) throw new AuthContextRuntimeError(result)
  if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
    throw new Error('The authentication service returned an unexpected result.')
  }
  return result.data
}
