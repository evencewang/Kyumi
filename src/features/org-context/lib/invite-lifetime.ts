// How long an organization invite link lasts, as kyumi-restapi-main's
// `invite_lifetime` holds it: from 1 hour to 30 days, 1 week unless the inviter
// chooses otherwise (#126). The form refuses what the server would; the server
// stays the authority and sets the expiry from its own clock.

export type InviteLifetimeUnit = 'hours' | 'days' | 'weeks'

export interface InviteLifetime {
  value: number
  unit: InviteLifetimeUnit
}

export const DEFAULT_INVITE_LIFETIME: InviteLifetime = { value: 1, unit: 'weeks' }

export const INVITE_LIFETIME_UNITS: readonly InviteLifetimeUnit[] = ['hours', 'days', 'weeks']

const HOURS_PER: Record<InviteLifetimeUnit, number> = { hours: 1, days: 24, weeks: 24 * 7 }
const MOST_HOURS = 30 * 24

/** The unit as it reads after its number: "1 week", "2 weeks". */
export function inviteLifetimeUnitLabel(unit: InviteLifetimeUnit, value: number): string {
  return value === 1 ? unit.slice(0, -1) : unit
}

/** The lifetime the form's number and unit name, or why they cannot be sent. */
export function readInviteLifetime(
  raw: string,
  unit: InviteLifetimeUnit,
): { lifetime: InviteLifetime; problem: null } | { lifetime: null; problem: string } {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return { lifetime: null, problem: 'Enter a whole number.' }
  const value = Number(text)
  if (value < 1 || value * HOURS_PER[unit] > MOST_HOURS) {
    return { lifetime: null, problem: 'A link can last from 1 hour to 30 days.' }
  }
  return { lifetime: { value, unit }, problem: null }
}
