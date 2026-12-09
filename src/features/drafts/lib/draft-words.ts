import { ageWord } from '@/lib/format-time'

import type { DraftSummary } from '../drafts-runtime-client'

/**
 * The words a draft reads in (final-surfaces-words §2.4, §2.5; the spec wins).
 * Pure, so the bar, the card, the side card head, the drop-down and the
 * drafts window read one draft the same way.
 */

/** "2 › 3", or "2 › next" while more than one draft sits on the node (R40, R41). */
export function draftPair(draft: Pick<DraftSummary, 'fromRevision' | 'toRevision'>): string {
  return `${draft.fromRevision} › ${draft.toRevision ?? 'next'}`
}

/**
 * A draft stands sent back while its last ask came back and it waits to be
 * sent again (R241, R327). Sending it again makes it In review, and the last
 * ask is then the pending one, so the id is no longer read.
 */
export function draftSentBack(draft: Pick<DraftSummary, 'state' | 'sentBackRequestId'>): boolean {
  return draft.state === 'open' && draft.sentBackRequestId !== null
}

/**
 * The tag's full form: "Draft 2 › 3 · lighter gusset", "· In review" once sent
 * (R39), or "· Sent back" once its ask came back (R327).
 */
export function draftTag(
  draft: Pick<DraftSummary, 'fromRevision' | 'toRevision' | 'name' | 'state' | 'sentBackRequestId'>,
): string {
  const base = `Draft ${draftPair(draft)}`
  if (draft.state === 'in_review') return `${base} · In review`
  if (draftSentBack(draft)) return `${base} · Sent back`
  const name = draft.name?.trim()
  return name ? `${base} · ${name}` : base
}

/** The tile's title: the draft's name, or "Untitled draft" (R105). */
export function draftTitle(draft: Pick<DraftSummary, 'name'>): string {
  return draft.name?.trim() || 'Untitled draft'
}

/** "Alex Chen" reads "Alex C"; one word stays as it is. */
export function starterShortName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length < 2) return parts[0] ?? ''
  return `${parts[0]} ${parts.at(-1)![0]!.toUpperCase()}`
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? ''
}

/**
 * How long ago a draft was started: "now", "12m", "2h" within the day, the
 * weekday within the week ("Tue"), else the date ("12 Sep"), as the words'
 * "You · 2h" and "Alex C · Tue" read.
 */
export function draftAge(iso: string, now: number = Date.now()): string {
  return ageWord(iso, now)
}

/** Who started it: "You" for the viewer, else the starter's short name. */
function startedBy(draft: Pick<DraftSummary, 'startedBy' | 'startedByName'>, viewerId: string | null, short: (name: string) => string) {
  if (viewerId && draft.startedBy === viewerId) return 'You'
  return draft.startedByName ? short(draft.startedByName) : null
}

/**
 * A drafts-window tile's line under the title (R40, R105): "Draft 2 › next ·
 * You · 2h", "Draft 2 › next · Alex C · In review" once sent, or "· Sent back"
 * once its ask came back (R327).
 */
export function draftTileLine(draft: DraftSummary, viewerId: string | null, now?: number): string {
  const who = startedBy(draft, viewerId, starterShortName)
  const when = draft.state === 'in_review' ? 'In review'
    : draftSentBack(draft) ? 'Sent back'
      : draftAge(draft.startedAt, now)
  return [`Draft ${draftPair(draft)}`, who, when].filter(Boolean).join(' · ')
}

/**
 * A drop-down draft row's right side (prototype R33): "In review", "Sent back"
 * (R327), "You · 2h", or the starter's first name and age, "Alex · Tue".
 */
export function draftRowStanding(draft: DraftSummary, viewerId: string | null, now?: number): string {
  if (draft.state === 'in_review') return 'In review'
  if (draftSentBack(draft)) return 'Sent back'
  const who = startedBy(draft, viewerId, firstName)
  return [who, draftAge(draft.startedAt, now)].filter(Boolean).join(' · ')
}

/**
 * The drafts window's order: the viewer's own first, then newest first (R93).
 */
export function orderDraftTiles(drafts: readonly DraftSummary[], viewerId: string | null): DraftSummary[] {
  return [...drafts].sort((left, right) => {
    const leftMine = viewerId !== null && left.startedBy === viewerId
    const rightMine = viewerId !== null && right.startedBy === viewerId
    if (leftMine !== rightMine) return leftMine ? -1 : 1
    return right.startedAt.localeCompare(left.startedAt) || left.id.localeCompare(right.id)
  })
}
