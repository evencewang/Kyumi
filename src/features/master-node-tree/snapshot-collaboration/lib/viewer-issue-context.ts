import type { MasterNodeTreeSnapshotTarget, MasterNodeTreeViewerIssueHost } from '../types'

/** A content callback captures this key; it must not apply a result to another file or actor. */
export function viewerIssueContextKey(host: MasterNodeTreeViewerIssueHost, target: MasterNodeTreeSnapshotTarget): string {
  return JSON.stringify([
    host.actorId, host.organizationId, host.projectId, target.partId, target.nodeId,
    target.revisionNumber, target.checkinId, target.draftId ?? null,
    target.fileVersionId, target.mode,
  ])
}
