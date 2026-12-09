import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

/** Saves the signed-in person's own name (`PATCH /v1/me/profile`). */
export async function saveMyNameRuntime(
  fullName: string,
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const result = await transport.request<unknown, { full_name: string }>({
    method: 'PATCH',
    path: '/me/profile',
    body: { full_name: fullName },
  })
  if (!result.ok) throw new Error(result.message || 'Your name could not be saved.')
}
