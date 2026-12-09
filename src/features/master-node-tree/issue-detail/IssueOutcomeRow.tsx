import type { IssueProjectionWire } from '@/features/_shared'
import { KyumiIcon } from '@/design-system'

import type { MasterNodeTreeIssueMessage } from '../side-card/issue-collaboration'
import { issueClosedLine, issueIsClosed } from '../side-card/lib/issue-closed'

/** What the row reads of the Issue, on either card's projection. */
type OutcomeIssue = Pick<IssueProjectionWire,
  'outcome' | 'reopened' | 'resolved_at' | 'resolved_by_name' | 'status' | 'updated_at'>

/**
 * The close's outcome (21 "Close needs an outcome"), which rides the Issue.
 * An Issue closed before the switch-over kept it as a system message stamped
 * at the close; that one still reads, and shows once, here.
 */
function issueOutcome(issue: OutcomeIssue,
  messages: readonly MasterNodeTreeIssueMessage[]): string | null {
  const legacy = issue.resolved_at && !issue.outcome
    ? messages.find((message) => (
        message.message_type === 'system'
        && new Date(message.created_at).getTime() === new Date(issue.resolved_at!).getTime()
      ))
    : undefined
  return issue.outcome ?? legacy?.body ?? null
}

/**
 * 6E-c / 6G-a: the outcome row between the first post and the replies,
 * worded as the tile words it: "Closed by Dana K · 2h" and the outcome. A
 * closed Issue shows it as it stands; a reopened one keeps its old outcome
 * and dims it (p.js:4267-4270). Nothing for an Issue never closed.
 */
export function IssueOutcomeRow({ issue, messages }: {
  issue: OutcomeIssue
  messages: readonly MasterNodeTreeIssueMessage[]
}) {
  const closed = issueIsClosed(issue)
  if (!closed && !issue.reopened) return null
  const outcome = issueOutcome(issue, messages)
  return (
    <div className={closed ? 'k-mnt-side-card__outcome' : 'k-mnt-side-card__outcome k-mnt-side-card__outcome--past'}>
      <KyumiIcon aria-hidden="true" className="k-mnt-side-card__outcome-tick" name="check" />
      <div>
        <div className="k-mnt-side-card__outcome-line">{issueClosedLine(issue)}</div>
        {outcome ? <div className="k-mnt-side-card__outcome-message">{outcome}</div> : null}
      </div>
    </div>
  )
}
