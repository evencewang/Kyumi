import { useQuery } from '@tanstack/react-query'

import { fetchProjectCollaboration, type IssueBucketWire, type IssuePinSeverityWire, type IssueProjectionWire } from '@/features/_shared'

/** One Issue's pin on this drawing, as the projection names it (R325). */
export interface MasterNodeTreeDrawingPin {
  /** The annotation row's id. */
  id: string
  issueId: string
  title: string
  severity: IssuePinSeverityWire
  page: number
  xPercent: number
  yPercent: number
  geometry?: Record<string, unknown>
  issueUpdatedAt?: string
}

const NONE: readonly MasterNodeTreeDrawingPin[] = []

export function drawingPinsFromIssues(
  issues: readonly IssueProjectionWire[], fileVersionId: string, includeMetadata = false,
): MasterNodeTreeDrawingPin[] {
  return issues.flatMap((issue) => {
    // Legacy DFM threads keep their numbered balloon layer and popover. This
    // collection is the ordinary Issue overlay only.
    if (issue.dfm_detail) return []
    if (issue.pin_target !== 'drawing') return []
    const row = (issue.annotations ?? [])
      .filter((annotation) => annotation.shape === 'pin'
        && annotation.severity != null
        && annotation.file_version_id === fileVersionId
        && annotation.x_percent != null && annotation.y_percent != null)
      .sort((left, right) => left.created_at === right.created_at
        ? left.id.localeCompare(right.id) : left.created_at.localeCompare(right.created_at))[0]
    // G1's 2D pin predicate requires annotation severity, so an authorized
    // projected Issue pin has at least a `legacy_pin` effective severity.
    if (!row || !issue.severity) return []
    return [{
      id: row.id, issueId: issue.id, title: issue.title, severity: issue.severity,
      page: row.page_number ?? 1, xPercent: row.x_percent!, yPercent: row.y_percent!,
      ...(includeMetadata ? { geometry: row.geometry, issueUpdatedAt: issue.updated_at } : {}),
    }]
  })
}

/**
 * The pins the shown drawing carries (21-issues-tasks F9c, R325): the
 * server's own pin predicate read on the client, a 2D `pin` row that carries
 * a severity. A raise's own 2D annotation carries none, so it is never drawn
 * as a pin. The same read the 3D pins come from, asked for the drawing.
 */
export function useMasterNodeTreeDrawingPins(input: {
  projectId: string | null | undefined
  fileVersionId: string | null | undefined
  partId?: string | null
  releaseNodeId?: string | null
  /** The bucket the region shows, so a closed issue's pin goes with its tile. */
  issueBucket?: IssueBucketWire | null
  enabled?: boolean
}): readonly MasterNodeTreeDrawingPin[] {
  const { projectId, fileVersionId, partId, releaseNodeId, issueBucket, enabled = true } = input
  const read = useQuery({
    queryKey: [
      'annotations', '2d-pins', fileVersionId ?? null, projectId ?? null,
      partId ?? null, releaseNodeId ?? null, issueBucket ?? null,
    ],
    enabled: Boolean(enabled && projectId && fileVersionId),
    queryFn: async ({ signal }): Promise<MasterNodeTreeDrawingPin[]> => {
      const projection = await fetchProjectCollaboration({
        projectId: projectId!,
        // An ordinary Issue belongs to the revision and may have no thread-
        // level file id. Exact revision reads return it; the annotation filter
        // above then keeps only the pin on the displayed file.
        ...(partId && releaseNodeId ? {} : { fileVersionId: fileVersionId! }),
        ...(partId ? { partId } : {}),
        ...(releaseNodeId ? { releaseNodeId } : {}),
        ...(issueBucket ? { issueBucket } : {}),
        // The layer draws marks, not comments: the smallest page §4.5 takes
        // (the range is 1 to 200; 0 is refused).
        messageLimit: 1,
        attachmentLimit: 1,
        signal,
      })
      return drawingPinsFromIssues(projection.threads ?? [], fileVersionId!)
    },
  })
  return read.data ?? NONE
}
