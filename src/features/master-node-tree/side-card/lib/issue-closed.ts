import type { IssueProjectionWire } from '@/features/_shared'

import { bareRelativeTime, bareShortName } from './collaborators'

/**
 * The two the wire can answer. `open` covers open and in progress, `closed`
 * covers resolved and closed; there is no archive to offer.
 */
interface IssueClosedReader {
  status: IssueProjectionWire['status']
  resolved_at?: string | null
  resolved_by_name?: string | null
  updated_at: string
}

export function issueIsClosed(issue: IssueClosedReader): boolean {
  return issue.status === 'resolved' || issue.status === 'closed'
}

/**
 * "Closed by Dana K · 2h", or "Closed · 2h" when the wire names nobody (6A-e,
 * 6E-c: the bare name and unit the tile meta uses). The closer's name is the
 * projection's own `resolved_by_name`, never guessed from an id that happens
 * to appear among the loaded people. If the wire supplies no `resolved_at`,
 * no time is inferred from the issue's last update.
 */
export function issueClosedLine(issue: IssueClosedReader): string {
  const name = issue.resolved_by_name?.trim()
  const closed = name ? `Closed by ${bareShortName(name)}` : 'Closed'
  const when = issue.resolved_at ? bareRelativeTime(issue.resolved_at) : null
  return when ? `${closed} · ${when}` : closed
}
