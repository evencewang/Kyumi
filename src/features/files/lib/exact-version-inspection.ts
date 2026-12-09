export interface ExactVersionIdentity {
  partId: string
  nodeId: string
  checkinId: string
  fileId: string
  fileVersionId: string
}

export function exactVersionInspectionMatches(
  inspection: ExactVersionIdentity | null | undefined,
  expected: ExactVersionIdentity | null | undefined,
): boolean {
  return !!inspection
    && !!expected
    && inspection.partId === expected.partId
    && inspection.nodeId === expected.nodeId
    && inspection.checkinId === expected.checkinId
    && inspection.fileId === expected.fileId
    && inspection.fileVersionId === expected.fileVersionId
}
