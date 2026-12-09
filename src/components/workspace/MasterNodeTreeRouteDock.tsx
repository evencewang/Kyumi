import type { MasterNodeTreeSnapshotCollaborationPort } from '@/features/master-node-tree'

/**
 * The review docked beside a file route's viewer (20-uprev F5), drawn through
 * the port on the route of the file it opened and no other, or on that
 * file's pair when the head's 3D | 2D toggle switched to it (R326).
 * `onLeave` is the route's own way back to the canvas.
 */
export function MasterNodeTreeRouteDock({
  alternateFileVersionId = null,
  collaboration,
  fileVersionId,
  onLeave,
}: {
  alternateFileVersionId?: string | null
  collaboration?: MasterNodeTreeSnapshotCollaborationPort
  fileVersionId: string
  onLeave: () => void
}) {
  return collaboration?.uprevDock?.renderDock({ onLeave, fileVersionId, alternateFileVersionId }) ?? null
}
