import type { IssueParticipantWire } from '@/features/_shared'

import type { MasterNodeTreeSideCardViewModel } from '../types'
import type { MasterNodeTreeRevisionSummary } from '../../lib/revision-summary-query'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

export interface MasterNodeTreeSideCardCollaborator {
  id: string
  name: string
}

export interface MasterNodeTreeSideCardEdit {
  at: string
  by: string | null
}

/** The stack never grows past four faces, however many people touched the node. */
const AVATAR_LIMIT = 4

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/**
 * The sheet's relative time: "just now", "12m ago", "2h ago", "3d ago",
 * "2w ago", "6mo ago". `now` is a parameter so a caller — every test — can
 * hand the helper its own clock; the helper reads the wall clock only when
 * nobody does, which keeps the reading out of a component's render.
 */
export function relativeTime(iso: string, now: number | Date = Date.now()): string | null {
  const at = new Date(iso).getTime()
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(at) || !Number.isFinite(nowMs)) return null

  const elapsed = nowMs - at
  if (elapsed < MINUTE) return 'just now'
  const minutes = Math.floor(elapsed / MINUTE)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(elapsed / HOUR)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(elapsed / DAY)
  if (days < 7) return `${days}d ago`
  if (days < 30) return `${Math.floor(days / 7)}w ago`
  return `${Math.floor(days / 30)}mo ago`
}

/**
 * The tile's bare unit (MNT Side Card v2 6A-a): "now", "12m", "2h", "3d",
 * "2w", "6mo". The collaborator row keeps the spoken form.
 */
export function bareRelativeTime(iso: string, now: number | Date = Date.now()): string | null {
  const spoken = relativeTime(iso, now)
  if (spoken === null) return null
  return spoken === 'just now' ? 'now' : spoken.replace(/ ago$/, '')
}

/** The avatar's letters: "Dev User" reads as "DU"; nothing reads as a dash. */
export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || EMPTY_DISPLAY
}

/** "Dev User" reads as "Dev U."; a single-word name is left alone. */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return ''
  if (parts.length === 1) return parts[0]!
  const initial = parts.at(-1)![0]!
  return `${parts[0]} ${initial.toUpperCase()}.`
}

/** The tile's short name (6A-a): "Dev U", without the period the row keeps. */
export function bareShortName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length < 2) return shortName(name)
  return shortName(name).replace(/\.$/, '')
}

/** A person the wire names with no name of their own (R128). */
const SOMEONE = 'Someone'

/**
 * Everyone who touched the node on this revision: thread authors, then the
 * people who commented, then the revision's own author. The list read carries
 * no comments (`message_limit=0`), so the commenters are its rows'
 * `participants`: members by user id, and a guest by the name they wrote
 * under. The order is the one the stack has always had: the issues in the
 * read's own order, authors before commenters, the revision's author last.
 */
export function sideCardCollaborators(
  viewModel: MasterNodeTreeSideCardViewModel,
): MasterNodeTreeSideCardCollaborator[] {
  const members: MasterNodeTreeSideCardCollaborator[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()

  const push = (id: string | null, label: string) => {
    const nameKey = label.toLowerCase()
    if (id) seenIds.add(id)
    seenNames.add(nameKey)
    members.push({ id: id ?? `name:${nameKey}`, name: label })
  }

  const add = (id: string | null | undefined, name: string | null | undefined) => {
    const label = name?.trim()
    if (!label) return
    if (id && seenIds.has(id)) return
    if (seenNames.has(label.toLowerCase())) return
    push(id ?? null, label)
  }

  /** A member is the same person by user id; a guest, by the name alone. */
  const addParticipant = (participant: IssueParticipantWire) => {
    const label = participant.name?.trim() || SOMEONE
    if (participant.kind === 'member' && participant.user_id) {
      if (seenIds.has(participant.user_id)) return
      push(participant.user_id, label)
      return
    }
    if (seenNames.has(label.toLowerCase())) return
    push(null, label)
  }

  for (const issue of viewModel.issues.items) {
    add(issue.author?.id, issue.author?.full_name)
  }
  for (const issue of viewModel.issues.items) {
    for (const participant of issue.participants ?? []) {
      addParticipant(participant)
    }
  }
  if (viewModel.revision.status === 'ready') {
    add(null, viewModel.revision.checkin.authorName)
  }

  return members.slice(0, AVATAR_LIMIT)
}

export function sideCardLastEdit(
  summary: MasterNodeTreeRevisionSummary | undefined,
): MasterNodeTreeSideCardEdit | null {
  const name = summary?.lastEdit?.by?.displayName.trim()
  return name && summary?.lastEdit ? { at: summary.lastEdit.at, by: name } : null
}
