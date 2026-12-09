import type { MasterNodeTreeCollaborationReader } from '../side-card/issue-collaboration'

/**
 * The pages the list has read, as the one reader the card works on. A page is
 * a position in a live list, so an Issue whose activity moved it while the
 * caller paged can arrive twice: the repeats go by id, the first place
 * winning (contract §4.5). The counts are never counted from the rows loaded:
 * they are the newest answer's own `matching_counts`, the server's count of
 * each bucket under the list's search and filters before the bucket and the
 * paging narrow it (LIST-02), and its `thread_counts` only for an answer that
 * carries none. The newest answer's `next_cursor` says whether a page is
 * still out.
 */
export function masterNodeTreeIssuePagesReader(
  pages: readonly MasterNodeTreeCollaborationReader[],
): MasterNodeTreeCollaborationReader | undefined {
  const first = pages[0]
  const last = pages.at(-1)
  if (!first || !last) return undefined
  const counts = last.matching_counts ?? last.thread_counts
  if (pages.length === 1) return counts ? { ...first, thread_counts: counts } : first
  const seen = new Set<string>()
  const threads: NonNullable<MasterNodeTreeCollaborationReader['threads']>[number][] = []
  for (const page of pages) {
    for (const issue of page.threads ?? []) {
      if (seen.has(issue.id)) continue
      seen.add(issue.id)
      threads.push(issue)
    }
  }
  return {
    ...first,
    matching_counts: last.matching_counts,
    thread_counts: counts,
    next_cursor: last.next_cursor,
    threads,
  }
}
