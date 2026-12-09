import { addDays, addYears, endOfDay, isValid, parse } from 'date-fns'

/** When a new API key stops working (kyumi-app#128): a preset, a chosen day, or never. */
export type ApiKeyExpiryChoice = '7d' | '30d' | '90d' | '1y' | 'custom' | 'never'

export const DEFAULT_API_KEY_EXPIRY: ApiKeyExpiryChoice = '90d'

export const API_KEY_EXPIRY_CHOICES: ReadonlyArray<{ value: ApiKeyExpiryChoice; label: string }> = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: '1y', label: '1 year' },
  { value: 'custom', label: 'Custom date' },
  { value: 'never', label: 'No expiration' },
]

export function isApiKeyExpiryChoice(value: string): value is ApiKeyExpiryChoice {
  return API_KEY_EXPIRY_CHOICES.some((choice) => choice.value === value)
}

export type ApiKeyExpiryReading =
  | { ok: true; expiresAt: string | null }
  | { ok: false; error: string }

/**
 * The `expires_at` a create sends: an ISO instant, or null for a key that never
 * expires. A custom date (`yyyy-MM-dd`) lasts to the end of that day in the
 * viewer's time zone. The server refuses an expiry that is not in the future.
 */
export function readApiKeyExpiry(
  choice: ApiKeyExpiryChoice,
  customDate: string,
  now: Date = new Date(),
): ApiKeyExpiryReading {
  switch (choice) {
    case 'never':
      return { ok: true, expiresAt: null }
    case '7d':
      return { ok: true, expiresAt: addDays(now, 7).toISOString() }
    case '30d':
      return { ok: true, expiresAt: addDays(now, 30).toISOString() }
    case '90d':
      return { ok: true, expiresAt: addDays(now, 90).toISOString() }
    case '1y':
      return { ok: true, expiresAt: addYears(now, 1).toISOString() }
    case 'custom': {
      if (!customDate) return { ok: false, error: 'Choose a date.' }
      const day = parse(customDate, 'yyyy-MM-dd', now)
      if (!isValid(day)) return { ok: false, error: 'Choose a date.' }
      const end = endOfDay(day)
      if (end.getTime() <= now.getTime()) return { ok: false, error: 'Choose a date in the future.' }
      return { ok: true, expiresAt: end.toISOString() }
    }
  }
}
