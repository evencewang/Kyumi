import { viewableFileType } from '@/features/_shared'
import type { FileRecord, FileVersion } from '@/types'

import { WorkspaceEngineeringFileViewer } from './WorkspaceEngineeringSnapshotViewer'

export function WorkspaceEngineeringProjectFileViewer({
  file,
  focusId,
  onFocusVisible,
  projectId,
  registerBeforeLeave,
  version,
  viewMode,
  writeAccess,
}: {
  file: FileRecord
  focusId?: string
  onFocusVisible?: (focusId: string) => void
  projectId: string
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  version: FileVersion
  viewMode: '2d' | '3d'
  writeAccess: { allowed: boolean; reason: string | null }
}) {
  // No viewer shows a file of any other type, and no door offers one (R334).
  const fileType = viewableFileType(file.file_type)
  if (!fileType) return null

  return (
    <WorkspaceEngineeringFileViewer
      file={file}
      focusId={focusId}
      key={`${file.id}:${version.id}`}
      onFocusVisible={onFocusVisible}
      registerBeforeLeave={registerBeforeLeave}
      target={{
        projectId,
        fileId: file.id,
        fileVersionId: version.id,
        fileName: file.name,
        fileType,
        versionNumber: version.version_number,
        mimeType: version.mime_type,
        contentHash: version.content_hash ?? '',
        createdAt: version.created_at,
        fileDeletedAt: null,
        viewMode,
        writeAccess,
      }}
      version={version}
    />
  )
}
