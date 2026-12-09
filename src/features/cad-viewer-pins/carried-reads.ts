/**
 * The revision trip's carried Issue on rev N (card 5.11b review fix 1; R189). Every exact read answers the Issues of
 * one revision node, and a "Pinned on rev N" Issue belongs to rev M: only its pin sits on rev N's model. So on rev N
 * the pins read and the list's pinned set also read `pin_scope=pinned` under the carried Issue's own node, on the same
 * file version (the API's own `test_carried_pin_reads_exact_older_file_on_new_issue_revision`), merged by id after
 * rev N's own. The other sets stay rev N's own, and the tab counts add the carried Issues (card 5.18). Everything else
 * (writes, the stream) is rev N's.
 */
import type { IssueProjectionWire } from '@/features/_shared'

import type { CadIssueBucketCounts, CadIssueListQuery, CadIssueListRuntime } from './issue-list-runtime-client'
import type { CadIssueBucket } from './lib/issue-list-data'
import type { CadPinsRuntime } from './pins-service'

type Page = { threads: IssueProjectionWire[]; next_cursor: string | null; matching_counts?: CadIssueBucketCounts | null }
type Read = { threads: IssueProjectionWire[]; matching: CadIssueBucketCounts | null }

async function allPages(read: (cursor: string | null) => Promise<Page>, signal: AbortSignal): Promise<Read> {
  const threads: IssueProjectionWire[] = []
  let matching: CadIssueBucketCounts | null = null
  let cursor: string | null = null
  do {
    const page: Page = await read(cursor)
    threads.push(...page.threads)
    matching ??= page.matching_counts ?? null
    cursor = page.next_cursor
  } while (cursor && !signal.aborted)
  return { threads, matching }
}

function mergeById(own: IssueProjectionWire[], carried: IssueProjectionWire[]) {
  const seen = new Set(own.map((issue) => issue.id))
  return [...own, ...carried.filter((issue) => !seen.has(issue.id))]
}

/** Rev N's pins with the carried node's pins on the same model, read with rev N's first page. */
export function withCarriedPins(own: CadPinsRuntime, carried: CadPinsRuntime): CadPinsRuntime {
  return {
    ...own,
    readPinned: async (input) => {
      const page = await own.readPinned(input)
      if (input.cursor) return page
      const extra = await allPages((cursor) => carried.readPinned({ ...input, cursor }), input.signal)
      return { ...page, threads: mergeById(page.threads, extra.threads) }
    },
  }
}

/**
 * Card 5.18 (71.4 B, changes 5.11b's note 5): rev N's tab counts plus the carried Issues, so the chip matches the tiles.
 * Per bucket from the carried read's own matches (pinned on this model, under its node), read without the search so
 * the counts ignore it as rev N's do (39 X1A, CC3); a read without them counts the shown bucket's. An Issue rev N's own
 * read already holds is counted there. (Under a search rev N's read is narrowed, so an Issue it hides could count twice;
 * the API never answers one Issue under two nodes, so this does not happen.)
 */
function withCarriedCounts(counts: CadIssueBucketCounts | null, carried: Read, bucket: CadIssueBucket,
  own: readonly IssueProjectionWire[]): CadIssueBucketCounts | null {
  if (!counts) return null
  const ownIds = new Set(own.map((issue) => issue.id))
  const counted = carried.threads.filter((issue) => ownIds.has(issue.id)).length
  const extra = carried.matching ?? { open: 0, closed: 0, archived: 0, [bucket]: carried.threads.length }
  const add = (each: CadIssueBucket) => counts[each] + Math.max(0, extra[each] - (each === bucket ? counted : 0))
  return { open: add('open'), closed: add('closed'), archived: add('archived') }
}

/** Rev N's list with the carried node's pinned Issues on the same model in its pinned set, and in its tab counts. */
export function withCarriedList(own: CadIssueListRuntime, carried: CadIssueListRuntime): CadIssueListRuntime {
  return {
    readSet: async (input) => {
      const page = await own.readSet(input)
      // Only the pinned set's first answer carries the tab counts, the carried Issues added: no other answer (another
      // set, a later page) sets them back to rev N's own.
      if (input.set !== 'pinned' || input.cursor) return { ...page, bucket_counts: null }
      const read = (query: CadIssueListQuery) =>
        allPages((cursor) => carried.readSet({ ...input, query, cursor }), input.signal)
      const { titleQuery, kinds, severities } = input.query
      const [extra, whole] = await Promise.all([
        read(input.query),
        titleQuery || kinds?.length || severities?.length ? read({}) : null,
      ])
      return {
        ...page,
        threads: mergeById(page.threads, extra.threads),
        bucket_counts: withCarriedCounts(page.bucket_counts, whole ?? extra, input.bucket, page.threads),
      }
    },
  }
}
