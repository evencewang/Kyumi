import type { ReviewPackageFile } from '@/types'

function reviewFilePriority(
  file: ReviewPackageFile,
  viewability?: ReadonlyMap<string, boolean>,
) {
  const viewable = viewability?.get(file.file_version_id) ?? true
  if (viewable && (file.role === 'model' || file.file_type === 'cad')) return 0
  if (viewable && (file.file_type === 'pdf' || file.file_type === 'image')) return 1
  if (viewable) return 2
  return 3
}

export function preferredReviewFile(
  files: readonly ReviewPackageFile[],
  viewability?: ReadonlyMap<string, boolean>,
): ReviewPackageFile | null {
  let preferred: ReviewPackageFile | null = null
  let preferredPriority = Number.POSITIVE_INFINITY

  for (const file of files) {
    const priority = reviewFilePriority(file, viewability)
    const winsTie = priority === preferredPriority
      && preferred !== null
      && (
        file.file_name.localeCompare(preferred.file_name, undefined, { sensitivity: 'base' })
        || file.file_version_id.localeCompare(preferred.file_version_id)
      ) < 0
    if (priority < preferredPriority || winsTie) {
      preferred = file
      preferredPriority = priority
    }
  }

  return preferred
}
