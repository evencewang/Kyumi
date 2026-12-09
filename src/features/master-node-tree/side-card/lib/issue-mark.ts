import type { IssuePinSeverityWire, IssueProjectionWire } from '@/features/_shared'

import { issueIsClosed } from './issue-closed'

/** The corner marks a tile can carry. A tile carries at most one. */
export type MasterNodeTreeIssueMark = 'pin' | 'file'

/** What a mark is decided from: the read state, the pin, the file, the state. */
type IssueMarkReader = Pick<
  IssueProjectionWire,
  'annotations' | 'file_version_id' | 'status' | 'updated_at'
> & {
  archived_at?: string | null
  resolved_at?: string | null
  resolved_by_name?: string | null
  unread?: boolean
}

type PinnedIssue = Pick<
  IssueProjectionWire,
  'annotations' | 'pin_draft_label' | 'pin_severity' | 'pin_target' | 'pinned_file_version_id' | 'severity'
>

/**
 * The issue's one pin as its projection names it (R169, R325, F9): the view
 * it sits on, the severity it was placed with, and the draft's label
 * ("Draft 2 › 3") while it sits on a draft's file. The projection's pin
 * fields decide; a pin row without them (a pin placed before severities)
 * still counts, as the server's pin predicate reads it: a 3D pin, or a 2D
 * pin with a severity. A raise's own 2D annotation is not the pin. Null when
 * the issue has none.
 */
export function issuePin(issue: PinnedIssue): {
  target: 'model' | 'drawing'
  severity: IssuePinSeverityWire | null
  draftLabel: string | null
} | null {
  const row = (issue.annotations ?? []).find((annotation) => (
    annotation.shape === 'pin_3d' || (annotation.shape === 'pin' && annotation.severity != null)
  ))
  // The server reads "pinned on Draft" from the pinned file (G2 notes, 7).
  const onDraft = issue.pinned_file_version_id != null
  if (issue.pin_severity == null && !onDraft && !row) return null
  return {
    target: issue.pin_target ?? (row?.shape === 'pin' ? 'drawing' : 'model'),
    severity: issue.severity,
    draftLabel: onDraft ? issue.pin_draft_label ?? null : null,
  }
}

/**
 * "pinned on Draft 2 › 3" (R212, R248, the spec's Pins requirement): the
 * line an issue reads while its pin sits on a draft's own file. Null for a
 * pin on the revision's own file, and for an issue with no pin.
 */
export function issuePinDraftLine(issue: PinnedIssue): string | null {
  const label = issuePin(issue)?.draftLabel
  return label ? `pinned on ${label}` : null
}

/**
 * Whether the tile reads unread (the caller has not opened the Issue since
 * the newest comment that is not their own). A closed or an archived Issue
 * never does: nothing there is waiting to be read. The tile shows it with
 * its teal rim and tint, and says it in its name (G5c, d 4, 1C).
 */
export function issueIsUnread(issue: IssueMarkReader): boolean {
  return Boolean(issue.unread && !issue.archived_at && !issueIsClosed(issue))
}

/**
 * One corner mark per tile, in the ruled precedence: draft, then pin, then
 * file (G5c: unread is no longer a corner mark but the tile's own highlight,
 * so an unread tile shows its pin or file mark). Draft belongs to the
 * kept-draft work and is decided by the region, not by the issue. Of the two
 * the issue decides for itself, the pin (the projection's pin) wins, then
 * the file (the issue was raised against a file version).
 */
export function issueMark(
  issue: IssueMarkReader & PinnedIssue,
): MasterNodeTreeIssueMark | null {
  if (issuePin(issue)) return 'pin'
  if (issue.file_version_id) return 'file'
  return null
}
