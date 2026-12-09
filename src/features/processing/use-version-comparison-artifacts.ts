import type { FileRecord, FileVersion } from '@/types'
import { useVersionDisplayState } from './use-version-display-state'

interface VersionComparisonPairInput {
  oldVersion: FileVersion
  newVersion: FileVersion
}

export function useVersionComparisonArtifacts(
  pair: VersionComparisonPairInput | null,
  fileType: FileRecord['file_type'] | undefined,
) {
  const oldSource = useVersionDisplayState(pair?.oldVersion, fileType)
  const newSource = useVersionDisplayState(pair?.newVersion, fileType)
  const oldFileUrl = oldSource.url
  const newFileUrl = newSource.url
  const isLoading = oldSource.isLoadingArtifacts || newSource.isLoadingArtifacts
  const isFetching = oldSource.isFetchingArtifacts || newSource.isFetchingArtifacts
  const error = oldSource.artifactsError ?? newSource.artifactsError ?? null
  const status = !pair
    ? 'idle'
    : error
      ? 'error'
      : oldFileUrl && newFileUrl
        ? 'ready'
        : isLoading
          ? 'loading'
          : 'unavailable'

  return {
    oldFileUrl,
    newFileUrl,
    isLoading,
    isFetching,
    error,
    status,
  }
}
