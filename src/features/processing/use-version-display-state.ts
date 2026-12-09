import { useMemo } from 'react'

import { useProcessingArtifacts } from './use-processing-queries'
import type { FileRecord, FileVersion } from '@/types'

import { getPreferredVersionArtifactUrl } from './lib/processing-status'

/**
 * Resolve the display artifacts + URL for a single file version. In-flight
 * (Zustand) artifacts take precedence over persisted ones so a just-uploaded
 * surface paints immediately; otherwise we fall back to the Supabase-backed
 * `useProcessingArtifacts` query. Returns the query's loading/error flags so the
 * status ladder can decide between "loading" and "failed".
 */
export function useVersionDisplayState(
  version: FileVersion | null | undefined,
  fileType: FileRecord['file_type'] | undefined,
  inMemoryArtifacts: readonly { kind: string; artifactUrl: string | null }[] = [],
  enabled = true,
) {
  const {
    data: persistedArtifacts,
    isLoading: isLoadingArtifacts,
    isFetching: isFetchingArtifacts,
    error: artifactsError,
  } = useProcessingArtifacts(enabled ? version?.id : undefined)

  const artifacts = useMemo(
    // A defined query result is authoritative, including the temporary empty
    // result used while an expired signed grant is being renewed. Fall back to
    // in-memory artifacts only before the persisted query has produced data.
    () => (persistedArtifacts != null ? persistedArtifacts : inMemoryArtifacts),
    [inMemoryArtifacts, persistedArtifacts],
  )

  const url = useMemo(
    () => getPreferredVersionArtifactUrl(fileType, artifacts),
    [artifacts, fileType],
  )

  return {
    artifacts,
    url,
    isLoadingArtifacts,
    isFetchingArtifacts,
    artifactsError,
  }
}
