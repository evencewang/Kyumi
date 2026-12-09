import { displayProjectIdentity } from '@/features/_shared'

import type { InboxActor, InboxItem, InboxItemKind } from '../types'

/**
 * The words an Inbox row shows (OpenSpec activity-inbox D8, decision Q11):
 * who did what to which Issue, the comment's excerpt, where the Issue lives
 * and when. The verbs are the Issue email's own (`notification_email`'s
 * subject verbs on the server), so a person reads the same sentence in both
 * places. Issues have no number, so the Issue is named by its title alone.
 * English only.
 */

const SEPARATOR = ' · '

/** Nobody's name, when the item has none to give. */
const SOMEONE = 'Someone'

/** An Issue whose title is blank, in the middle of a sentence. */
const UNTITLED = 'an Issue'

/** What the actor did, as the email subject says it, before the Issue's title. */
const ACTION: Record<InboxItemKind, string> = {
  mentioned: 'mentioned you on',
  task_assigned: 'gave you a task on',
  commented: 'commented on',
  closed: 'closed',
  reopened: 'reopened',
  raised: 'raised',
}

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * The person who made the change: a share-link guest reads "Sam · Visitor",
 * a member the name served, and a name the item does not have "Someone".
 */
export function inboxActorName(actor: InboxActor): string {
  const name = actor.name?.trim() ?? ''
  if (name === '') return SOMEONE
  return actor.kind === 'visitor' ? `${name}${SEPARATOR}Visitor` : name
}

/**
 * The avatar's letters, from the resolved name: a nameless actor reads "S"
 * for "Someone", a guest their own name's letters. The Queue keeps its own
 * copy of this rule; a feature does not reach into another's.
 */
export function inboxAvatarLetters(actor: InboxActor): string {
  const name = actor.name?.trim() ?? ''
  return (name === '' ? SOMEONE : name)
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('')
}

function elapsedSince(iso: string, now: number | Date): number | null {
  const at = new Date(iso).getTime()
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return null
  return nowMs - at
}

/**
 * The row's bare time: "now", "12m", "2h", "3d", "2w", "6mo". `now` is a
 * parameter so every caller, and every test, hands it its own clock.
 */
export function inboxBareTime(iso: string, now: number | Date = Date.now()): string | null {
  const elapsed = elapsedSince(iso, now)
  if (elapsed === null) return null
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

function spoken(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`
}

/**
 * The same time in the long form the row's accessible name carries ("2 hours
 * ago"). It is spoken, never drawn: the row keeps the bare unit.
 */
export function inboxSpokenTime(iso: string, now: number | Date = Date.now()): string | null {
  const elapsed = elapsedSince(iso, now)
  if (elapsed === null) return null
  if (elapsed < MINUTE) return 'just now'
  const minutes = Math.floor(elapsed / MINUTE)
  if (minutes < 60) return spoken(minutes, 'minute')
  const hours = Math.floor(elapsed / HOUR)
  if (hours < 24) return spoken(hours, 'hour')
  const days = Math.floor(elapsed / DAY)
  if (days < 7) return spoken(days, 'day')
  if (days < 30) return spoken(Math.floor(days / 7), 'week')
  return spoken(Math.floor(days / 30), 'month')
}

export type InboxRowWords = {
  /** The actor as the sentence names them. */
  actor: string
  /** What they did, up to the Issue: "mentioned you on". */
  action: string
  /** The Issue in the sentence: its title in quotes, or "an Issue". */
  issue: string
  /** The whole sentence, as one line of text. */
  sentence: string
  /** The comment's excerpt, when the change was one. */
  excerpt: string | null
  /** Where the Issue lives: the project, then the part when it has one. */
  context: string
  /** The bare time, drawn at the row's end. */
  time: string | null
  avatarLetters: string
  /** The row's spoken name: its read state, its words and the time in full. */
  name: string
  /** The read toggle's name, which says what pressing it does. */
  toggleLabel: string
}

export function inboxRowWords(item: InboxItem, now: number | Date = Date.now()): InboxRowWords {
  const actor = inboxActorName(item.actor)
  const action = ACTION[item.kind]
  const title = item.issue.title.trim()
  const issue = title === '' ? UNTITLED : `“${title}”`
  const sentence = `${actor} ${action} ${issue}`
  const excerpt = item.excerpt?.trim() || null
  const partName = item.issue.partName?.trim() || null
  const context = [displayProjectIdentity(item.project.name), partName]
    .filter((part): part is string => part !== null)
    .join(SEPARATOR)
  const name = [
    item.read ? null : 'Unread',
    sentence,
    excerpt === null ? null : `“${excerpt}”`,
    context,
    inboxSpokenTime(item.createdAt, now),
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join(', ')
  return {
    actor,
    action,
    issue,
    sentence,
    excerpt,
    context,
    time: inboxBareTime(item.createdAt, now),
    avatarLetters: inboxAvatarLetters(item.actor),
    name,
    toggleLabel: item.read ? 'Mark as unread' : 'Mark as read',
  }
}
