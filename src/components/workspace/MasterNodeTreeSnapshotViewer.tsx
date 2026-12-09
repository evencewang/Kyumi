import { useEffect } from 'react'

import { viewableFileType } from '@/features/_shared'
import type {
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeIssuePinPlacement,
  MasterNodeTreeViewerMode,
  MasterNodeTreeViewerModelUpload,
  MasterNodeTreeViewerPins,
} from '@/features/master-node-tree'

import {
  WorkspaceEngineeringFileViewer,
  WorkspaceEngineeringSnapshotViewer,
} from './WorkspaceEngineeringSnapshotViewer'

export function MasterNodeTreeSnapshotViewer({
  focusId,
  modelUpload,
  onModeUsed,
  onFocusVisible,
  projectId,
  pinPlacement,
  registerBeforeLeave,
  target,
  viewerPins,
}: {
  focusId?: string
  /** The no-model state's "Add a STEP file" (card 4.3b). */
  modelUpload?: MasterNodeTreeViewerModelUpload
  onModeUsed: (mode: MasterNodeTreeViewerMode) => void
  onFocusVisible?: (focusId: string) => void
  projectId: string
  pinPlacement?: MasterNodeTreeIssuePinPlacement
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  target: MasterNodeTreeSnapshotTarget
  viewerPins?: MasterNodeTreeViewerPins
}) {
  useEffect(() => {
    onModeUsed(target.mode)
  }, [onModeUsed, target.mode])

  // No viewer shows a file of any other type, and no door offers one (R334).
  // Above the draft's own branch: both paths hand a target to a viewer typed
  // for the three it can render.
  const fileType = viewableFileType(target.fileType)
  if (!fileType) return null

  if (target.draftOwn) {
    // A shown draft's own model or drawing: no check-in holds it, so it reads
    // as the project's file, as its own route shows it (R263); a pin placed
    // on it still lands on the from-revision (R212).
    return (
      <WorkspaceEngineeringFileViewer
        focusId={focusId}
        key={`draft:${target.fileVersionId}`}
        modelUpload={modelUpload}
        onFocusVisible={onFocusVisible}
        pinPlacement={pinPlacement}
        viewerPins={viewerPins}
        registerBeforeLeave={registerBeforeLeave}
        target={{
          projectId,
          fileId: target.fileId,
          fileVersionId: target.fileVersionId,
          fileName: target.fileName,
          fileType,
          versionNumber: target.versionNumber,
          mimeType: target.mimeType,
          contentHash: target.contentHash,
          createdAt: target.createdAt,
          fileDeletedAt: target.fileDeletedAt,
          viewMode: target.mode,
          writeAccess: target.writeAccess,
        }}
      />
    )
  }

  return (
    <WorkspaceEngineeringSnapshotViewer
      focusId={focusId}
      key={`${target.checkinId}:${target.fileVersionId}`}
      modelUpload={modelUpload}
      onFocusVisible={onFocusVisible}
      pinPlacement={pinPlacement}
      viewerPins={viewerPins}
      target={{
        projectId,
        partId: target.partId,
        checkinId: target.checkinId,
        releaseNodeId: target.nodeId,
        revisionNumber: target.revisionNumber,
        draftId: target.draftId ?? null,
        fileId: target.fileId,
        fileVersionId: target.fileVersionId,
        fileName: target.fileName,
        fileType,
        versionNumber: target.versionNumber,
        mimeType: target.mimeType,
        contentHash: target.contentHash,
        createdAt: target.createdAt,
        fileDeletedAt: target.fileDeletedAt,
        viewMode: target.mode,
        writeAccess: target.writeAccess,
      }}
      registerBeforeLeave={registerBeforeLeave}
    />
  )
}
