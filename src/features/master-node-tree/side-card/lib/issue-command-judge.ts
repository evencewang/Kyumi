import type { IssueProjectionWire } from '@/features/_shared'

import { issueIsClosed } from './issue-closed'

/**
 * What a lifecycle command whose answer was lost asked for, so a single read
 * of the Issue can say whether it landed (G4 fix 1). The delete is judged by
 * the read itself: a 404 is the answer, which is the caller's to read.
 */
export type IssueCommandIntent =
  | { verb: 'archive' }
  | { verb: 'restore' }
  | { verb: 'close' }
  | { verb: 'reopen' }
  | { verb: 'carry'; on: boolean }

interface IssueCommandJudgeReader {
  status: IssueProjectionWire['status']
  updated_at: string
  archived_at?: string | null
  carry?: boolean | null
}

/**
 * True when the Issue now stands in the state the command asked for. The read
 * is the server's own, taken after the answer was lost, so it settles the
 * command either way: landed reads as done, anything else is offered for the
 * retry the refusal line asks for.
 */
export function issueCommandLanded(
  intent: IssueCommandIntent,
  issue: IssueCommandJudgeReader,
): boolean {
  switch (intent.verb) {
    case 'archive':
      return Boolean(issue.archived_at)
    case 'restore':
      return !issue.archived_at
    case 'close':
      return issueIsClosed(issue)
    case 'reopen':
      return !issueIsClosed(issue)
    case 'carry':
      return Boolean(issue.carry) === intent.on
  }
}

/**
 * The newest `updated_at` this client knows, across the places an Issue's
 * version lives: the archive answer held for the toast's Undo, the Issue's
 * own answered copy, and the list row. A command carries this one, so Undo on
 * an Issue archived from the Closed bucket no longer sends the stale row's
 * version and is refused `thread_stale` (G4 fix 3). Anything unreadable as a
 * time is kept behind a readable one and used only when nothing else is
 * known.
 */
export function newestIssueVersion(
  ...versions: readonly (string | null | undefined)[]
): string | null {
  let best: string | null = null
  let bestAt = Number.NEGATIVE_INFINITY
  for (const version of versions) {
    if (!version) continue
    const at = Date.parse(version)
    if (Number.isNaN(at)) {
      if (best === null) best = version
      continue
    }
    if (best === null || at > bestAt) {
      best = version
      bestAt = at
    }
  }
  return best
}
