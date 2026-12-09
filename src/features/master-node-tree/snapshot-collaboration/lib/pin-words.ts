import { CollaborationRuntimeError, type IssuePinSeverityWire } from '@/features/_shared'

/** The three severities a pin is placed with (R168), in the spec's order. */
export const PIN_SEVERITIES: readonly {
  value: IssuePinSeverityWire
  label: string
  /** The side card's severity mark it draws with. */
  mark: 'critical' | 'major' | 'minor'
}[] = [
  { value: 'crit', label: 'Critical', mark: 'critical' },
  { value: 'maj', label: 'Major', mark: 'major' },
  { value: 'min', label: 'Minor', mark: 'minor' },
]

/** Any refusal §6 does not word, and the ones it words as a plain retry. */
const PIN_PLACE_FAILED = 'Couldn’t place the pin. Try again.'
export const PIN_REMOVE_FAILED = 'Couldn’t remove the pin. Try again.'

// Refusals whose served message is the line (contract §6, "Pins", "Races").
const SERVED_LINES: ReadonlySet<string> = new Set([
  'raise_on_revision',
  'pin_invalid',
  'validation_error',
  'thread_stale',
  'thread_conflict',
  'thread_archived',
  'thread_action_forbidden',
  'collaboration_unavailable',
  'DRAFT_STATE_CONFLICT',
  'DRAFTS_UNAVAILABLE',
  'resource_not_found',
  'permission_denied',
])

/**
 * The refusals the same button cannot retry: what the person is looking at
 * has moved on, so the ask says its line and offers Close, not Place pin
 * (principle 13's "the same button retries" assumes a retry can succeed).
 */
const NO_RETRY: ReadonlySet<string> = new Set([
  'raise_on_revision',
  'DRAFT_STATE_CONFLICT',
  'DRAFTS_UNAVAILABLE',
  'resource_not_found',
  'thread_archived',
])

export function pinRefusalIsFinal(error: unknown): boolean {
  return error instanceof CollaborationRuntimeError && NO_RETRY.has(error.code)
}

/** The one line a refused pin command says beside its same button (principle 13). */
export function pinRefusalLine(error: unknown, fallback: string = PIN_PLACE_FAILED): string {
  if (error instanceof CollaborationRuntimeError && SERVED_LINES.has(error.code) && error.message.trim()) {
    return error.message
  }
  return fallback
}
