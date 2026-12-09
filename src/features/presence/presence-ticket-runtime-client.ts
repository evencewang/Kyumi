import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import type { TicketOutcome } from './lib/presence-session'

interface PresenceTicketWire {
  ticket: string
  url: string
  room: string
  expiresIn: number
  renewIn: number
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function isTicketWire(value: unknown): value is PresenceTicketWire {
  if (!value || typeof value !== 'object') return false
  const wire = value as Record<string, unknown>
  return typeof wire.ticket === 'string'
    && typeof wire.url === 'string'
    && /^wss?:\/\//.test(wire.url)
    && typeof wire.room === 'string'
    && typeof wire.expiresIn === 'number'
    && typeof wire.renewIn === 'number'
    && wire.renewIn > 0
    && wire.expiresIn > wire.renewIn
}

/**
 * A presence room ticket for this tab (add-live-presence D3). Never throws: the session decides what each outcome
 * means. 401/403/404 are "access ended or presence off", never retried; network and 5xx are retried with backoff.
 */
export async function fetchPresenceTicketRuntime(
  input: { projectId: string; sid: string; signal: AbortSignal; now: () => number },
  transport: CommandTransport = defaultTransport(),
): Promise<TicketOutcome> {
  const result = await transport.request<unknown, { sid: string }>({
    method: 'POST',
    path: `/projects/${encodeURIComponent(input.projectId)}/presence-ticket`,
    body: { sid: input.sid },
    auth: 'required',
    signal: input.signal,
    timeoutMs: 10_000,
  })
  if (!result.ok) {
    if (result.status === 404) return { kind: 'off' }
    if (result.status === 401 || result.status === 403) return { kind: 'forbidden' }
    return { kind: 'unavailable' }
  }
  if (!isTicketWire(result.data)) return { kind: 'unavailable' }
  const issuedAt = input.now()
  return {
    kind: 'granted',
    grant: {
      ticket: result.data.ticket,
      url: result.data.url,
      expiresAt: issuedAt + result.data.expiresIn * 1000,
      renewAt: issuedAt + result.data.renewIn * 1000,
    },
  }
}
