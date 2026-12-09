import type { FileRecord } from '@/types'

/**
 * Resolve the file that owns a given version id - matching either the file's
 * current version or any of its historical versions. Shared by the workspace
 * dfm-reveal code and the spotlight results builder.
 */
export function fileForVersion(
  files: FileRecord[],
  versionId: string | null | undefined,
): FileRecord | undefined {
  if (!versionId) return undefined
  return files.find(
    (file) =>
      file.current_version_id === versionId ||
      file.versions?.some((version) => version.id === versionId),
  )
}

/**
 * Resolve a file version id to its owning file's type (`unknown` if not found).
 * Neutral file/version helper shared by the dfm slice (scoping/placement gates),
 * the processing slice (reprocess routing), and the Workspace composition root.
 */
export function fileTypeForVersion(
  files: FileRecord[],
  versionId: string | null | undefined,
): FileRecord['file_type'] | 'unknown' {
  return fileForVersion(files, versionId)?.file_type ?? 'unknown'
}
