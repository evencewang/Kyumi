import type { PinAnchor, PinView, XYZ } from '@kyumi-ai/cad-engine'
import type { SharedIssue } from '@/features/anonymous-sharing'

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function xyz(value: unknown): XYZ | null {
  const source = object(value)
  return source && typeof source.x === 'number' && Number.isFinite(source.x) && typeof source.y === 'number' && Number.isFinite(source.y) && typeof source.z === 'number' && Number.isFinite(source.z)
    ? { x: source.x, y: source.y, z: source.z } : null
}

/** Shared pins have no member mutation rights, even for the author of the issue. */
export function sharedModelPins(issues: SharedIssue[], fileVersionId: string): PinView[] {
  return issues.flatMap((issue) => {
    const pin = issue.pins?.find((item) => item.file_version_id === fileVersionId && item.shape === 'pin_3d')
    const geometry = pin?.geometry
    const position = xyz(geometry?.position)
    if (!pin || !geometry || !position) return []
    return [{
      issueId: issue.id, title: issue.title, description: issue.body, kind: issue.kind,
      version: pin.updated_at, revision: 0, canMove: false,
      status: issue.state === 'open' || issue.state === 'in_progress' ? 'open' as const : issue.state === 'archived' ? 'archived' as const : 'closed' as const,
      severity: pin.severity === 'crit' ? 'critical' as const : pin.severity === 'min' ? 'minor' as const : 'major' as const,
      raiser: { name: '', initials: '' }, createdAt: pin.created_at,
      position, normal: xyz(geometry.normal), anchor: object(geometry.anchor) as PinAnchor | null,
      headOffset3d: xyz(geometry.headOffset3d),
      ...(object(geometry.drawings) ? { drawings: geometry.drawings as PinView['drawings'] } : {}),
      savedCut: object(geometry.savedCut) as PinView['savedCut'],
      cameraState: object(geometry.cameraState) as unknown as PinView['cameraState'],
    }]
  })
}
