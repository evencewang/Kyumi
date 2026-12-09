import type { SelectedIssueDraftStore } from '../../issue-detail/use-selected-issue'
import type { ViewerIssueDraft } from '../../snapshot-collaboration/lib/viewer-issue-drafts'

/**
 * The canvas Issue view's unsent reply, in memory only (a3 5B): it stays
 * while the Issue is open, across Comments and Tasks, and the "Discard this
 * comment draft?" prompt guards leaving it. It never outlives the open: the
 * card lets it go as the Issue leaves the view (`keepCanvasIssueDraft`),
 * unlike the viewer's, which is kept per person, org and Issue (Q76, Q77).
 */
const drafts = new Map<string, ViewerIssueDraft>()

const EMPTY_DRAFT: ViewerIssueDraft = Object.freeze({ text: '', records: [], files: [] })

export const canvasIssueDraftStore: SelectedIssueDraftStore = {
  read: (key) => drafts.get(key) ?? EMPTY_DRAFT,
  write: (key, draft) => { drafts.set(key, draft) },
  clear: (key) => { drafts.delete(key) },
}

/** Keep the open Issue's draft alone (none while no Issue is open). */
export function keepCanvasIssueDraft(openIssueId: string | null) {
  for (const key of drafts.keys()) {
    const issueId = (JSON.parse(key) as unknown[]).at(-1)
    if (openIssueId === null || issueId !== openIssueId) drafts.delete(key)
  }
}
