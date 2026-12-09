import type { MasterNodeTreeIssueProjection } from '../side-card/issue-collaboration'
import { taskDueRead } from '../side-card/lib/tasks'

type IssueSlotReader = Pick<
  MasterNodeTreeIssueProjection,
  'carry' | 'next_due' | 'from_revision'
>

/**
 * The node's live drafts, as the carry rung reads them (contract §4.2: the
 * revisions read carries the node's open drafts). `toRevision` is the single
 * draft's server target, or latest known release plus one with no drafts.
 * Several drafts leave it unknown (R40).
 */
export interface MasterNodeTreeNodeDrafts {
  count: number
  toRevision: number | null
}

/**
 * The node's live drafts from its revisions read: one draft's server target,
 * or the latest known release plus one with none; several leave it unknown.
 * Null while the read has not answered.
 */
export function masterNodeTreeNodeDrafts(
  read: { revisions: readonly { revisionNumber: number }[]; drafts: readonly { toRevision: number | null }[] } | null,
  releaseNumbers: readonly number[] = [],
): MasterNodeTreeNodeDrafts | null {
  if (!read) return null
  const latest = Math.max(0, ...read.revisions.map((revision) => revision.revisionNumber), ...releaseNumbers)
  return {
    count: read.drafts.length,
    toRevision: read.drafts.length === 1
      ? read.drafts[0]!.toRevision
      : read.drafts.length === 0 && latest > 0 ? latest + 1 : null,
  }
}

/**
 * The revision a carried Issue moves to (R38): the number with exactly one
 * open draft, or none when the next number is known; unknown otherwise.
 */
export function issueCarryRevision(drafts?: MasterNodeTreeNodeDrafts | null): number | null {
  return drafts && drafts.count <= 1 && drafts.toRevision !== null ? drafts.toRevision : null
}

/**
 * The tile's one slot, at the meta row's end (R38, prototype R31): the carry
 * mark, then the soonest open due date, then where the issue came from.
 *
 * A marked issue reads where it is going: "→ Rev 3" with exactly one open
 * draft, or none when the next number is known, and "→ next" with several
 * or an unread target. The due rung reads the
 * projection's `next_due`, the soonest date of the Issue's own open tasks,
 * short, or "4d late" once it is past.
 */
export function issueSlot(
  issue: IssueSlotReader,
  drafts?: MasterNodeTreeNodeDrafts | null,
  now: number | Date = Date.now(),
): string | null {
  if (issue.carry) {
    const revision = issueCarryRevision(drafts)
    return revision !== null ? `→ Rev ${revision}` : '→ next'
  }
  // mnt.html:637 keeps meta before the due at the row end.
  const from = issue.from_revision == null ? null : `from Rev ${issue.from_revision}`
  const due = issue.next_due ? taskDueRead(issue.next_due, now) : null
  return [from, due].filter(Boolean).join(' · ') || null
}
