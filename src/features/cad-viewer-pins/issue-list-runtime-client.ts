/**
 * The 3D issue list's reads (3.11b): one bucket's set on the shown file, each
 * answer carrying the revision's tab counts (`bucket_counts`, 39 X1A). The
 * sets are `pinned` (pinned on this file), `older_revision` (pinned on an older
 * revision's model; each row carries `pinned_on_revision`), `on_drawing` (3.11e,
 * card 5.2b: pinned on this revision's own drawing, 58.9 A; the "On 2D" row) and
 * `unpinned` (the rest of the bucket: a pin on a draft's file, an older
 * revision's drawing, or nowhere). A project file reads pinned, older_revision
 * and unpinned on the file alone (3.11d): its `older_revision` holds the Issues
 * pinned on an earlier version of the file, each row with `pinned_on_version`
 * ("Pinned on version N", card 4.12b); it has no `on_drawing` (CC32).
 */
import {
  fetchProjectCollaboration,
  type CommandTransport,
  type IssueProjectionWire,
} from '@/features/_shared'

import type { CadIssueBucket } from './lib/issue-list-data'

export type CadIssueListSet = 'pinned' | 'older_revision' | 'unpinned' | 'on_drawing'

/** The list's search, Kind and Severity on the wire (5.2c drives them; empty reads the whole set). */
export interface CadIssueListQuery {
  titleQuery?: string
  kinds?: readonly ('question' | 'finding' | 'blocker' | 'note')[]
  severities?: readonly ('crit' | 'maj' | 'min')[]
}

export interface CadIssueBucketCounts { open: number; closed: number; archived: number }

export interface CadIssueListRuntime {
  readSet(input: {
    set: CadIssueListSet
    bucket: CadIssueBucket
    query: CadIssueListQuery
    cursor: string | null
    signal: AbortSignal
  }): Promise<{
    threads: IssueProjectionWire[]
    next_cursor: string | null
    bucket_counts: CadIssueBucketCounts | null
    /** This read's own matches per bucket (its set, search and filters, before the bucket); a trip's carried count. */
    matching_counts?: CadIssueBucketCounts | null
  }>
}

/** The largest page the list route takes (`ISSUE_PAGE_MAX`). */
const PAGE = 500

export function createCadIssueListRuntime(input: {
  projectId: string
  fileVersionId: string
  partId?: string | null
  releaseNodeId?: string | null
  draftId?: string | null
  transport?: CommandTransport
}): CadIssueListRuntime {
  const exact = Boolean(input.partId && input.releaseNodeId)
  return {
    readSet: async ({ set, bucket, query, cursor, signal }) => {
      // Card 5.2b: a project file has no on-drawing set (one view, CC32; 3.11e refuses it
      // without the exact part and revision), so it is never read there.
      if (!exact && set === 'on_drawing') return { threads: [], next_cursor: null, bucket_counts: null }
      const page = await fetchProjectCollaboration({
        projectId: input.projectId,
        ...(exact ? { partId: input.partId!, releaseNodeId: input.releaseNodeId!, dimension: '3d' as const } : {}),
        fileVersionId: input.fileVersionId,
        pinScope: set,
        issueBucket: bucket,
        ...(input.draftId && exact ? { draftId: input.draftId } : {}),
        ...(query.titleQuery ? { titleQuery: query.titleQuery } : {}),
        ...(query.kinds?.length ? { kinds: query.kinds } : {}),
        ...(query.severities?.length ? { severities: query.severities } : {}),
        issueLimit: PAGE,
        messageLimit: 0,
        attachmentLimit: 1,
        cursor,
        signal,
      }, input.transport)
      return {
        threads: page.threads ?? [],
        next_cursor: page.next_cursor ?? null,
        bucket_counts: page.bucket_counts ?? null,
        matching_counts: page.matching_counts ?? null,
      }
    },
  }
}
