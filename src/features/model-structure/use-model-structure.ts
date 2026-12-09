import { useQuery } from '@tanstack/react-query'

import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import { isSupportedManifest, type ModelStructureManifest, type ModelStructureResponse } from './types'

// Mirrors useProcessingArtifacts' signing pattern: the backend signs component GLB
// URLs with a 1h expiry, so a fixed staleTime of half the expiry re-fetches fresh
// URLs well before they lapse (NOT a per-URL expiry timer).
const SIGNED_URL_EXPIRY_SECONDS = 3600
const PENDING_POLL_INTERVAL_MS = 5_000

export class ModelStructureApiError extends Error {
  code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'ModelStructureApiError'
    this.code = code
  }
}

/** `null` means "no model-structure record exists" (uploaded before the flag was enabled, or
 * extraction never ran) — a quiet fall-back-to-flat state, not an error. */
async function fetchModelStructure(
  fileVersionId: string,
  signal?: AbortSignal,
): Promise<ModelStructureResponse | null> {
  const result = await createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  }).request<ModelStructureResponse>({
    method: 'GET',
    path: `/files/${encodeURIComponent(fileVersionId)}/model-structure`,
    signal,
  })

  if (!result.ok) {
    if (result.status === 404) return null
    throw new ModelStructureApiError(result.message, result.code)
  }
  return result.data
}

/** Single source of the ['model-structure', id] query so every consumer (the panel/viewer
 * hook below, the dropdown's status list) shares one cache entry with one shape. */
export function modelStructureQueryOptions(fileVersionId: string | null | undefined) {
  return {
    queryKey: ['model-structure', fileVersionId] as const,
    enabled: !!fileVersionId,
    staleTime: (SIGNED_URL_EXPIRY_SECONDS / 2) * 1000,
    refetchInterval: (query: {
      state: {
        status: 'pending' | 'error' | 'success'
        data?: ModelStructureResponse | null
      }
    }) => {
      if (query.state.status === 'error') return false
      const status = query.state.data?.status
      // Poll only while the extraction is in flight, like processing artifacts.
      return status === 'pending' || status === 'running' ? PENDING_POLL_INTERVAL_MS : false
    },
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchModelStructure(fileVersionId!, signal),
  }
}

export function useModelStructure(fileVersionId: string | null | undefined) {
  return useQuery(modelStructureQueryOptions(fileVersionId))
}

/** The inline manifest when (and only when) this response is renderable by this
 * viewer: ready + structured + a manifest version we understand. */
export function usableManifest(response: ModelStructureResponse | null | undefined): ModelStructureManifest | null {
  if (!response || response.status !== 'ready' || response.has_model_structure !== true) {
    return null
  }
  return isSupportedManifest(response.manifest) ? response.manifest : null
}

/** True when a manifest arrived but its contract version is newer than this viewer
 * understands — surface a "viewer out of date" notice instead of mis-parsing. */
export function isUnsupportedManifestVersion(response: ModelStructureResponse | null | undefined): boolean {
  return (
    !!response
    && response.status === 'ready'
    && response.has_model_structure === true
    && response.manifest != null
    && !isSupportedManifest(response.manifest)
  )
}
