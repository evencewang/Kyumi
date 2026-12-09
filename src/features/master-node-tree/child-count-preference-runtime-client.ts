import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export interface MasterNodeTreeChildCountPreference {
  childrenPerParent: number
}

interface ChildCountPreferenceResponse {
  children_per_parent: unknown
}

export class MasterNodeTreeChildCountPreferenceRuntimeError extends Error {
  readonly status: number | null

  constructor(message: string, status: number | null) {
    super(message)
    this.name = 'MasterNodeTreeChildCountPreferenceRuntimeError'
    this.status = status
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function parsePreference(value: unknown): MasterNodeTreeChildCountPreference {
  const count = (value as ChildCountPreferenceResponse | null)?.children_per_parent
  if (!Number.isInteger(count) || Number(count) < 2 || Number(count) > 8) {
    throw new MasterNodeTreeChildCountPreferenceRuntimeError(
      'The saved child count is invalid.',
      500,
    )
  }
  return { childrenPerParent: Number(count) }
}

function runtimeFailure(failure: TransportFailure): MasterNodeTreeChildCountPreferenceRuntimeError {
  return new MasterNodeTreeChildCountPreferenceRuntimeError(failure.message, failure.status)
}

export async function fetchMasterNodeTreeChildCountPreference(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<MasterNodeTreeChildCountPreference> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: '/mnt-child-count-preferences/current',
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return parsePreference(result.data)
}

export async function putMasterNodeTreeChildCountPreference(
  childrenPerParent: number,
  transport: CommandTransport = defaultTransport(),
): Promise<MasterNodeTreeChildCountPreference> {
  if (!Number.isInteger(childrenPerParent) || childrenPerParent < 2 || childrenPerParent > 8) {
    throw new MasterNodeTreeChildCountPreferenceRuntimeError(
      'Choose between 2 and 8 children per parent.',
      400,
    )
  }
  const result = await transport.request<unknown, { children_per_parent: number }>({
    method: 'PUT',
    path: '/mnt-child-count-preferences/current',
    body: { children_per_parent: childrenPerParent },
  })
  if (!result.ok) throw runtimeFailure(result)
  return parsePreference(result.data)
}
