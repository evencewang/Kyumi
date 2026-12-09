import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import type { OrientationAxis } from '@kyumi-ai/cad-engine'

import { DEFAULT_CAD_ORIENTATION, loadCadOrientation, type CadOrientationPair } from '@/features/cad-orientation'
import {
  fetchViewerPreferences,
  saveViewerPreferences,
} from '@/features/version-tree'
import type { Json } from '@/types/database'
import {
  DEFAULT_VIEWER_MODEL_COLOR,
  normalizeViewerModelColor,
  type ViewerModelColor,
} from '@/lib/viewer-model-color'

export type Quat = [number, number, number, number]

export interface ViewState {
  position: [number, number, number]
  target: [number, number, number]
}

/** Identity = canonical Y-up orientation (GLB default). */
export const CANONICAL_Y_UP: Quat = [0, 0, 0, 1]
/** -pi/2 around X - canonical Z-up: rotates model +Z to world +Y. */
export const CANONICAL_Z_UP: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]

type Vec3 = [number, number, number]

const axisVector = (axis: OrientationAxis): Vec3 => {
  const sign = axis[0] === '-' ? -1 : 1
  const vector: Vec3 = [0, 0, 0]
  vector[{ X: 0, Y: 1, Z: 2 }[axis[1] as 'X' | 'Y' | 'Z']] = sign
  return vector
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

/**
 * view-cube-axes G2c (design.md 2 "Frame", "Processing screen"): the scene-root rotation of the processing screen's
 * Y-up viewer for the revision's shared Up U and Front F. Up goes to world +Y, Front to world +Z (the camera's front) and
 * Right R = U x F to world +X, so +Z / -Y is `CANONICAL_Z_UP` and +Y / +Z is `CANONICAL_Y_UP`.
 */
function orientationQuat({ up, front }: CadOrientationPair): Quat {
  const u = axisVector(up)
  const f = axisVector(front)
  // The rotation's rows are R, U and F: model R, U, F land on world X, Y, Z.
  const m = [cross(u, f), u, f]
  const trace = m[0][0] + m[1][1] + m[2][2]
  let q: Quat
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1)
    q = [(m[2][1] - m[1][2]) * s, (m[0][2] - m[2][0]) * s, (m[1][0] - m[0][1]) * s, 0.25 / s]
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = 2 * Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2])
    q = [0.25 * s, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s]
  } else if (m[1][1] > m[2][2]) {
    const s = 2 * Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2])
    q = [(m[0][1] + m[1][0]) / s, 0.25 * s, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s]
  } else {
    const s = 2 * Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1])
    q = [(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, 0.25 * s, (m[1][0] - m[0][1]) / s]
  }
  // A turn between axes has parts 0, +-1/2, +-sqrt(1/2) or +-1: snapped to those exactly (no float drift, no signed
  // zero), so +Z / -Y is exactly CANONICAL_Z_UP.
  return q.map((value) => {
    const size = [0, 0.5, Math.SQRT1_2, 1].reduce((best, step) => (Math.abs(Math.abs(value) - step) < Math.abs(Math.abs(value) - best) ? step : best))
    return size === 0 ? 0 : Math.sign(value) * size
  }) as Quat
}

/**
 * Per-file-version 3D viewer preferences of the processing screen's viewer.
 *
 * `orientation` is the scene-root quaternion for the revision's shared Up and Front (view-cube-axes G2c), read with the
 * orientation client (`@/features/cad-orientation`); a failed read shows the default, +Z / -Y. The file's own per-file
 * orientation (the old Y/Z toggle and "set current view as new top") is retired: it is neither read nor written here.
 * `modelColor` stays per file in `file_versions.viewer_prefs`.
 */
export interface ViewerPrefs {
  orientation: Quat
  modelColor: ViewerModelColor
}

interface StoredPrefs {
  modelColor: ViewerModelColor
}

const DEFAULT_STORED: StoredPrefs = { modelColor: DEFAULT_VIEWER_MODEL_COLOR }
const DEFAULT_ORIENTATION_QUAT = orientationQuat(DEFAULT_CAD_ORIENTATION)

const prefsKey = (fileVersionId: string | null | undefined) =>
  ['viewer-prefs', fileVersionId ?? 'none'] as const
const orientationKey = (fileVersionId: string | null | undefined) =>
  ['processing-viewer-orientation', fileVersionId ?? 'none'] as const

function parsePrefs(raw: Json | null | undefined): StoredPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_STORED
  return { modelColor: normalizeViewerModelColor((raw as Record<string, Json>).modelColor) }
}

/**
 * Per-file-version 3D viewer preferences. Reads the revision's shared orientation and `file_versions.viewer_prefs`
 * JSONB (model colour, saved via direct UPDATE, RLS-gated, with optimistic update + rollback). Pass `null` for
 * fileVersionId to no-op.
 */
export function useViewerPrefs(fileVersionId: string | null | undefined) {
  const queryClient = useQueryClient()
  const key = prefsKey(fileVersionId)

  const query = useQuery({
    queryKey: key,
    enabled: !!fileVersionId,
    staleTime: 5 * 60 * 1000,
    queryFn: async (): Promise<StoredPrefs> => {
      const projection = await fetchViewerPreferences(fileVersionId!)
      return parsePrefs(projection.viewer_prefs)
    },
  })

  // The shared Up and Front for the revision (design.md 2 "Processing screen"). Never rejects for a failed read: the
  // unknown state is the default. Read again on each open, so a change made elsewhere shows the next time; not on window
  // focus (review fix 8: the screen does not turn under the person when they come back to the tab).
  const orientationQuery = useQuery({
    queryKey: orientationKey(fileVersionId),
    enabled: !!fileVersionId,
    staleTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<Quat> => {
      const { orientation } = await loadCadOrientation({ fileVersionId: fileVersionId!, signal })
      return orientationQuat(orientation)
    },
  })

  const mutation = useMutation({
    mutationFn: async (next: StoredPrefs): Promise<StoredPrefs> => {
      if (!fileVersionId) throw new Error('No file version selected')
      const projection = await saveViewerPreferences({
        fileVersionId,
        viewerPrefs: { modelColor: next.modelColor } as unknown as Json,
      })
      return parsePrefs(projection.viewer_prefs)
    },
    onMutate: async (next) => {
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData<StoredPrefs>(key)
      queryClient.setQueryData<StoredPrefs>(key, next)
      return { previous }
    },
    onError: (err, _next, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(key, context.previous)
      }
      const message = err instanceof Error ? err.message : 'Failed to save viewer preferences'
      toast.error(message)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: key })
    },
  })

  const stored = query.data ?? DEFAULT_STORED
  const orientation = orientationQuery.data ?? DEFAULT_ORIENTATION_QUAT
  const data = useMemo<ViewerPrefs>(() => ({ orientation, modelColor: stored.modelColor }), [orientation, stored.modelColor])
  const mutate = mutation.mutate

  return useMemo(
    () => ({
      data,
      isLoading: query.isLoading || orientationQuery.isLoading,
      isPending: mutation.isPending,
      setModelColor: (modelColor: ViewerModelColor) => mutate({ modelColor }),
    }),
    [data, query.isLoading, orientationQuery.isLoading, mutation.isPending, mutate],
  )
}
