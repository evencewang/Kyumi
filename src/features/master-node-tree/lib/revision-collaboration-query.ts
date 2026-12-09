/** Every revision-collaboration read of one part, whichever revision it pins. */
export function masterNodeTreePartCollaborationKeyPrefix(projectId: string, partId: string) {
  return ['issues', projectId, 'master-node-tree', 'revision-collaboration', partId] as const
}

/** Every exact-file viewer filter and bucket for one project's Part. */
export function viewerIssueListKeyPrefix(projectId: string, partId: string) {
  return ['viewer-exact-issues', projectId, partId] as const
}

/**
 * One Issue's own read (`GET /issues/{id}`), the only one that fills
 * `tasks[]` (contract §4.5). One key for every reader of it: the Tasks face
 * and Delete's confirm share the answer, and the freshness hook invalidates
 * it on `issue.changed.v1`, `task_changed` included (21-issues-tasks F7).
 */
export function masterNodeTreeIssueDetailKey(issueId: string) {
  return ['issue', issueId] as const
}

/** One revision's Issues, keyed by its release node (21-issues-tasks F0). */
export function masterNodeTreeRevisionCollaborationQueryKey(
  projectId: string,
  partId: string,
  releaseNodeId: string,
) {
  return [...masterNodeTreePartCollaborationKeyPrefix(projectId, partId), releaseNodeId] as const
}
