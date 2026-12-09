import type { QueuePerson, QueueRow } from '../queue-runtime-client'

/**
 * The words a Queue row shows, and nothing else (R56, R241). The row knows
 * only what the read served it: no severity, no status, no reading of what
 * was said. Every row is an ask; mentions live in the Activity Inbox.
 */

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const SEPARATOR = ' · '

/**
 * The tile's bare unit: "now", "12m", "2h", "3d", "2w", "6mo". `now` is a
 * parameter so every caller, and every test, hands it its own clock. The
 * side card keeps its own copy; a feature does not reach into another's.
 */
export function queueBareTime(iso: string, now: number | Date = Date.now()): string | null {
  const at = new Date(iso).getTime()
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return null

  const elapsed = nowMs - at
  if (elapsed < MINUTE) return 'now'
  const minutes = Math.floor(elapsed / MINUTE)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(elapsed / HOUR)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(elapsed / DAY)
  if (days < 7) return `${days}d`
  if (days < 30) return `${Math.floor(days / 7)}w`
  return `${Math.floor(days / 30)}mo`
}

/** The tile's short name: "Maya Okafor" reads "Maya O"; one word is left alone. */
export function queueShortName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0]!
  return `${parts[0]} ${parts.at(-1)![0]!.toUpperCase()}`
}

/** Nobody's name, when the read has none to give. */
const SOMEONE = 'Someone'

/**
 * The other person as the row writes them: a guest reads "Sam · Visitor"
 * (principle 11), a member reads the name served, and a name the read does
 * not have reads "Someone".
 */
export function queuePersonName(person: QueuePerson): string {
  const name = person.name?.trim() ?? ''
  if (name === '') return SOMEONE
  return person.kind === 'visitor' ? `${name}${SEPARATOR}Visitor` : name
}

/**
 * The other person shortened for the spoken clause: a member reads "Maya O",
 * a guest "Sam · Visitor", and nameless still reads "Someone".
 */
function shortPersonName(person: QueuePerson): string {
  const name = person.name?.trim() ?? ''
  if (name === '') return SOMEONE
  if (person.kind === 'visitor') return `${name}${SEPARATOR}Visitor`
  return queueShortName(name)
}

/**
 * The avatar's letters, the side card's way: the name is resolved first and
 * the initials taken from it, so a nameless person reads "S" for "Someone"
 * and a guest reads their own name's letters, never a dash. The side card's
 * own rule (`side-card/lib/activity.ts`) written out here: a feature does not
 * reach into another's.
 */
export function queueAvatarLetters(person: QueuePerson): string {
  const name = person.name?.trim() ?? ''
  return (name === '' ? SOMEONE : name)
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
}

const MINUTES_SPOKEN = 'minute'
const HOURS_SPOKEN = 'hour'
const DAYS_SPOKEN = 'day'
const WEEKS_SPOKEN = 'week'
const MONTHS_SPOKEN = 'month'

function spoken(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`
}

/**
 * The sent time in the long form a row's accessible name carries ("2 hours
 * ago"). It is spoken, never drawn: the tile keeps the bare unit.
 */
export function queueSpokenTime(iso: string, now: number | Date = Date.now()): string | null {
  const at = new Date(iso).getTime()
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return null

  const elapsed = nowMs - at
  if (elapsed < MINUTE) return 'just now'
  const minutes = Math.floor(elapsed / MINUTE)
  if (minutes < 60) return spoken(minutes, MINUTES_SPOKEN)
  const hours = Math.floor(elapsed / HOUR)
  if (hours < 24) return spoken(hours, HOURS_SPOKEN)
  const days = Math.floor(elapsed / DAY)
  if (days < 7) return spoken(days, DAYS_SPOKEN)
  if (days < 30) return spoken(Math.floor(days / 7), WEEKS_SPOKEN)
  return spoken(Math.floor(days / 30), MONTHS_SPOKEN)
}

export type QueueRowWords = {
  title: string
  subLine: string | null
  tag: string | null
  /** The bare sent time, trailing. */
  time: string | null
  personName: string
  avatarLetters: string
  /** The row's spoken name. Never drawn, so it carries the person in words. */
  name: string
}

/**
 * How the row names the other person when it is read out: the asker of an
 * approval, the approver still to answer, or whoever sent a draft back.
 */
function personClause(row: QueueRow): string {
  const who = shortPersonName(row.person)
  if (row.kind === 'approval_pending') return `from ${who}`
  if (row.kind === 'approver_waiting') return `waiting on ${who}`
  return `sent back by ${who}`
}

/**
 * The row's accessible name (code 4): the words on the row, then the person
 * in words rather than as two letters in a tooltip, then the sent time in
 * its long form. The drawing does not change (principle 12).
 */
function rowName(row: QueueRow, title: string, now: number | Date): string {
  return [title, personClause(row), queueSpokenTime(row.at, now)]
    .filter((part): part is string => part !== null && part !== '')
    .join(', ')
}

export function queueRowWords(row: QueueRow, now: number | Date = Date.now()): QueueRowWords {
  const time = queueBareTime(row.at, now)
  const rev = `Rev ${row.revisionNumber}${SEPARATOR}${row.nodeName}`
  const title = row.kind === 'approval_pending' ? `Approve ${rev}` : rev
  return {
    title,
    subLine: row.projectName,
    tag: row.kind === 'sent_back' ? 'Sent back' : null,
    time,
    personName: queuePersonName(row.person),
    avatarLetters: queueAvatarLetters(row.person),
    name: rowName(row, title, now),
  }
}
