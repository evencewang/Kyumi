import type { IssueImageIntent } from '../../side-card/components/IssueImageQueue'
import type { MentionRecord } from '../../side-card/lib/mentions'

export interface ViewerIssueDraft {
  text: string
  records: readonly MentionRecord[]
  files: readonly IssueImageIntent[]
  replyOperationId?: string
  pendingUploads?: readonly ViewerIssuePendingUpload[]
}

export interface ViewerIssuePendingUpload {
  messageId: string
  files: readonly IssueImageIntent[]
}

const drafts = new Map<string, ViewerIssueDraft>()

export function viewerIssueDraftKey(actorId: string, organizationId: string, issueId: string): string {
  return JSON.stringify([actorId, organizationId, issueId])
}

/**
 * A confirmed session end retires every viewer draft. Account and organization
 * switches stay isolated by viewerIssueDraftKey for the rest of the app
 * session, so returning to that exact identity can resume its own work.
 */
export function activateViewerIssueDraftIdentity(actorId: string, organizationId: string): void {
  void organizationId
  if (!actorId) drafts.clear()
}

export function readViewerIssueDraft(key: string): ViewerIssueDraft {
  return drafts.get(key) ?? { text: '', records: [], files: [] }
}

export function writeViewerIssueDraft(key: string, draft: ViewerIssueDraft): void {
  drafts.set(key, draft)
}

export function clearViewerIssueDraft(key: string): void {
  drafts.delete(key)
}
