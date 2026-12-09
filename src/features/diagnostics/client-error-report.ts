import type { ClientErrorReport } from './types'

const MESSAGE_LIMIT = 2_000
const STACK_LIMIT = 12_000
const ROUTE_LIMIT = 500

function bounded(value: string | undefined, limit: number): string | undefined {
  if (!value) return undefined
  return value.slice(0, limit)
}

function pathname(locationHref: string): string {
  try {
    return new URL(locationHref, window.location.origin).pathname.slice(0, ROUTE_LIMIT) || '/'
  } catch {
    return '/'
  }
}

export function createClientIncidentId(): string {
  return crypto.randomUUID()
}

export function buildClientErrorReport(input: {
  error: unknown
  componentStack?: string
  incidentId: string
  locationHref?: string
}): ClientErrorReport {
  const error = input.error instanceof Error
    ? input.error
    : new Error(typeof input.error === 'string' ? input.error : 'Unknown client error')

  return {
    incident_id: input.incidentId.slice(0, 100),
    kind: 'react_render',
    message: bounded(error.message || error.name, MESSAGE_LIMIT) ?? 'Unknown client error',
    stack: bounded(error.stack, STACK_LIMIT),
    component_stack: bounded(input.componentStack, STACK_LIMIT),
    route_path: pathname(input.locationHref ?? window.location.href),
  }
}
