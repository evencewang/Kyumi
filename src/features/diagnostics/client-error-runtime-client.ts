import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { ClientErrorReport } from './types'

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

export async function reportClientError(
  report: ClientErrorReport,
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const result = await transport.request<null, ClientErrorReport>({
    method: 'POST',
    path: '/client-errors',
    body: report,
  })
  if (!result.ok) throw new Error(result.message)
}
