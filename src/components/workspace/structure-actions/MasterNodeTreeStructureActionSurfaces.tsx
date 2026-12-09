import {
  ManualReuseWorkspaceSurfaces,
  type ManualReuseWorkspaceController,
  type PartMembershipCandidate,
} from '@/features/parts'

interface MasterNodeTreeStructureActionSurfacesProps {
  unassignedFiles: readonly PartMembershipCandidate[]
  manualReuse: ManualReuseWorkspaceController
}

/**
 * Established Product Structure surfaces mounted for the MNT composition
 * root. This component owns no commands or policy. The Files region owns its
 * own uploads, replaces and removes (11-files).
 */
export function MasterNodeTreeStructureActionSurfaces({
  unassignedFiles,
  manualReuse,
}: MasterNodeTreeStructureActionSurfacesProps) {
  return <ManualReuseWorkspaceSurfaces controller={manualReuse} files={unassignedFiles} />
}
