import type { MasterNodeTreeIssueProjection } from '../issue-collaboration'

import { bareRelativeTime, bareShortName } from './collaborators'
import { issueIsClosed } from './issue-closed'

type IssueMetaReader = Pick<
  MasterNodeTreeIssueProjection,
  'author' | 'created_at' | 'message_count' | 'outcome' | 'status' | 'updated_at'
> & {
  archived_at?: string | null
  archived_by_user?: MasterNodeTreeIssueProjection['archived_by_user']
}

/** A person with no name reads "Someone" (R128). */
function personName(person: { full_name?: string | null } | null | undefined): string {
  const name = person?.full_name?.trim()
  return name ? bareShortName(name) : 'Someone'
}

/**
 * The meta line under the title (6A-a). An open tile reads "Alex C · 3h · 1
 * comment": who raised it as the bare short name, how long ago as the bare
 * unit, and how many comments it has drawn. A closed one spends the line on
 * the outcome, an archived one on who archived it and when. The status is not
 * a word here: the tile says it with the tick.
 */
export function issueTileMeta(issue: IssueMetaReader): string {
  if (issue.archived_at) {
    if (!issue.archived_by_user) return 'Archived'
    const when = bareRelativeTime(issue.archived_at)
    const by = `Archived by ${personName(issue.archived_by_user)}`
    return when ? `${by} · ${when}` : by
  }
  if (issueIsClosed(issue)) return issue.outcome?.trim() || 'Closed without an outcome'
  const parts = [personName(issue.author)]
  const raised = bareRelativeTime(issue.created_at)
  if (raised) parts.push(raised)
  if (issue.message_count > 0) {
    parts.push(`${issue.message_count} ${issue.message_count === 1 ? 'comment' : 'comments'}`)
  }
  return parts.join(' · ')
}
