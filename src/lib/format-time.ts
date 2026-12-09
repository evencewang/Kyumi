export function compactRelativeTime(iso: string): string {
  try {
    const ms = new Date(iso).getTime()
    if (!Number.isFinite(ms)) return ''
    const diff = Date.now() - ms
    if (diff < 0) return 'just now'
    const seconds = Math.floor(diff / 1000)
    if (seconds < 60) return 'just now'
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `${minutes}m ago`
    const hours = Math.floor(minutes / 60)
    if (hours < 24) return `${hours}h ago`
    const days = Math.floor(hours / 24)
    if (days < 30) return `${days}d ago`
    const months = Math.floor(days / 30)
    if (months < 12) return `${months}mo ago`
    return `${Math.floor(months / 12)}y ago`
  } catch {
    return ''
  }
}

export function absoluteTimestamp(iso: string): string {
  try {
    const d = new Date(iso)
    if (!Number.isFinite(d.getTime())) return iso
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const
const DAY_MS = 24 * 60 * 60 * 1000

/** Whole calendar days between two instants, in local time (a DST day counts once). */
function calendarDaysBetween(earlier: Date, later: Date): number {
  const start = new Date(earlier.getFullYear(), earlier.getMonth(), earlier.getDate())
  const end = new Date(later.getFullYear(), later.getMonth(), later.getDate())
  return Math.round((end.getTime() - start.getTime()) / DAY_MS)
}

/**
 * The Rebuild's one date (R341: "just now", "2h", "Tue", "14 Sep"): "just
 * now" under a minute (and for a time ahead of the clock), "12m" under an
 * hour, "2h" within the calendar day, the weekday for the six calendar days
 * before, then the day and the month; a year only when it is not this year
 * ("14 Sep 2025"). Local time.
 *
 * Every surface of the rebuild that writes a date reads this: the Activity
 * lines, the drafts window, the side card's file rows, the History ledger and
 * its revision detail, the card's release meta and the up-rev rows.
 */
export function ageWord(iso: string, now: number = Date.now()): string {
  const at = new Date(iso)
  const elapsed = now - at.getTime()
  if (!Number.isFinite(elapsed)) return ''
  const minutes = Math.floor(elapsed / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m`
  const today = new Date(now)
  const days = calendarDaysBetween(at, today)
  if (days === 0) return `${Math.floor(minutes / 60)}h`
  if (days < 7) return WEEKDAYS[at.getDay()]!
  return dayMonthWord(iso, now)
}

/**
 * The day and the month always ("2 Oct"), with the year only when it is not
 * this year ("14 Sep 2025"): `ageWord`'s far form, for a list that names the
 * day itself whatever its age (the New draft window's Based on rows, 03b).
 * Local time; '' for a date that does not parse.
 */
export function dayMonthWord(iso: string, now: number = Date.now()): string {
  const at = new Date(iso)
  if (!Number.isFinite(at.getTime())) return ''
  const day = `${at.getDate()} ${MONTHS[at.getMonth()]}`
  return at.getFullYear() === new Date(now).getFullYear()
    ? day
    : `${day} ${at.getFullYear()}`
}
