import type { MasterNodeTreeIssueBucket, MasterNodeTreeIssueProjection } from '../side-card/issue-collaboration'

type IssueOrderReader = Pick<MasterNodeTreeIssueProjection, 'thread_type' | 'updated_at'>

function latestActivityFirst(left: IssueOrderReader, right: IssueOrderReader): number {
  return new Date(right.updated_at).getTime() - new Date(left.updated_at).getTime()
}

/**
 * The stage mirror's order (prototype R4): on Open the Blockers come first,
 * then latest activity; Closed and Archived are latest activity alone. The
 * only activity time a list row carries is `updated_at`. The side card draws
 * the server's own order instead (LIST-02).
 */
export function issuesInListOrder<T extends IssueOrderReader>(
  issues: readonly T[],
  bucket: MasterNodeTreeIssueBucket,
): T[] {
  if (bucket !== 'open') return issues.toSorted(latestActivityFirst)
  return [
    ...issues.filter((issue) => issue.thread_type === 'blocker').toSorted(latestActivityFirst),
    ...issues.filter((issue) => issue.thread_type !== 'blocker').toSorted(latestActivityFirst),
  ]
}

/**
 * Where the kept draft's tile sits: after the Blockers on Default Open with
 * no filters (prototype R20), and at the top of the list under any Sort or
 * filter, whose order says nothing about Blockers (answer 2, 24 Sep 2026).
 */
export function issueDraftTileIndex(
  issues: readonly IssueOrderReader[],
  bucket: MasterNodeTreeIssueBucket,
  arranged = false,
): number {
  if (bucket !== 'open' || arranged) return 0
  return issues.filter((issue) => issue.thread_type === 'blocker').length
}
