import { useQuery } from '@tanstack/react-query'

import { fetchProjectCollaboration, type IssueBucketWire, type IssuePinSeverityWire, type IssueProjectionWire } from '@/features/_shared'

/** One Issue's pin on this model, as the projection names it (R126, R325). */
export interface MasterNodeTreeModelPin {
  /** The annotation row's id. */
  id: string
  issueId: string
  title: string
  severity: IssuePinSeverityWire | null
  position: { x: number; y: number; z: number }
  normal: { x: number; y: number; z: number }
  /** Keep the exact wire pin/version for later marker commands. */
  geometry?: Record<string, unknown>
  issueUpdatedAt?: string
}

const NONE: readonly MasterNodeTreeModelPin[] = []

function vector(value: unknown): { x: number; y: number; z: number } | null {
  if (!value || typeof value !== 'object') return null
  const point = value as Record<string, unknown>
  return typeof point.x === 'number' && typeof point.y === 'number' && typeof point.z === 'number'
    ? { x: point.x, y: point.y, z: point.z }
    : null
}

export function modelPinsFromIssues(
  issues: readonly IssueProjectionWire[], fileVersionId: string, includeMetadata = false,
): MasterNodeTreeModelPin[] {
  return issues.flatMap((issue) => {
    // Legacy DFM threads keep their numbered balloon layer and popover. This
    // collection is the ordinary Issue overlay only.
    if (issue.dfm_detail) return []
    if (issue.pin_target !== 'model') return []
    const row = (issue.annotations ?? [])
      .filter((annotation) => annotation.shape === 'pin_3d' && annotation.file_version_id === fileVersionId)
      .sort((left, right) => left.created_at === right.created_at
        ? left.id.localeCompare(right.id) : left.created_at.localeCompare(right.created_at))[0]
    const geometry = row?.geometry
    const position = vector(geometry?.position)
    const normal = vector(geometry?.normal)
    if (!row || !position || !normal) return []
    return [{
      id: row.id, issueId: issue.id, title: issue.title, severity: issue.severity,
      position, normal,
      ...(includeMetadata ? { geometry, issueUpdatedAt: issue.updated_at } : {}),
    }]
  })
}

/**
 * The pins the shown model carries (21-issues-tasks F9 fix, code 3): the
 * Issue pins beside DFM's own, which the DFM mapper drops because an Issue
 * has no `dfm_detail`. The server's predicate on this side: a `pin_3d` row,
 * one per Issue, the earliest by creation then id, and only for an Issue
 * whose `pin_target` is the model.
 */
export function useMasterNodeTreeModelPins(input: {
  projectId: string | null | undefined
  fileVersionId: string | null | undefined
  partId?: string | null
  releaseNodeId?: string | null
  issueBucket?: IssueBucketWire | null
  enabled?: boolean
}): readonly MasterNodeTreeModelPin[] {
  const { projectId, fileVersionId, partId, releaseNodeId, issueBucket, enabled = true } = input
  const read = useQuery({
    queryKey: [
      'annotations', '3d-pins', fileVersionId ?? null, projectId ?? null,
      partId ?? null, releaseNodeId ?? null, issueBucket ?? null,
    ],
    enabled: Boolean(enabled && projectId && fileVersionId),
    queryFn: async ({ signal }): Promise<MasterNodeTreeModelPin[]> => {
      const projection = await fetchProjectCollaboration({
        projectId: projectId!,
        // An ordinary Issue belongs to the revision and may have no thread-
        // level file id. Exact revision reads return it; the annotation filter
        // above then keeps only the pin on the displayed file.
        ...(partId && releaseNodeId ? {} : { fileVersionId: fileVersionId! }),
        ...(partId ? { partId } : {}),
        ...(releaseNodeId ? { releaseNodeId } : {}),
        ...(issueBucket ? { issueBucket } : {}),
        messageLimit: 1,
        attachmentLimit: 1,
        signal,
      })
      return modelPinsFromIssues(projection.threads ?? [], fileVersionId!)
    },
  })
  return read.data ?? NONE
}
