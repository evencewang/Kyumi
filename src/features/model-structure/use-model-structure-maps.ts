import { useMemo } from 'react'

import { buildModelStructureMaps, makeResolveInstances, type ModelStructureMaps } from './lib/model-structure-maps'
import type { ResolveInstances } from './lib/gestures/types'
import type { ModelStructureManifest } from './types'

export interface ModelStructureMapsBundle {
  maps: ModelStructureMaps
  /** Injected into dispatchGesture/runCommand — `ctx.instanceIds ?? subtree`. */
  resolveInstances: ResolveInstances
}

/** Memoized manifest-derived maps, computed OUTSIDE the store (the store holds only
 * ephemeral UI state). Recomputed only when the manifest identity changes. */
export function useModelStructureMaps(manifest: ModelStructureManifest | null): ModelStructureMapsBundle | null {
  return useMemo(() => {
    if (!manifest) return null
    const maps = buildModelStructureMaps(manifest)
    return { maps, resolveInstances: makeResolveInstances(maps) }
  }, [manifest])
}
