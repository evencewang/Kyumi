import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'

import { projectTreeKey } from '@/features/_shared'

import { productStructureTree } from './lib/product-structure-adapter'
import type { OccurrenceProjectionError } from './lib/occurrences'
import { fetchProductStructureRuntime } from './part-runtime-client'
import type { ProductStructureRead } from './part-runtime-client'
import type { ProjectTree } from './types'

interface ServedProjectTree extends ProjectTree {
  structureVersion: string | null
  projectionError: OccurrenceProjectionError | null
  productStructure: ProductStructureRead | null
}

/**
 * The containment tree, one request per project.
 *
 * The server already returns it depth-first with a `depth` per row, so the
 * panel indents rather than recursing, and adding a level costs nothing.
 *
 * The shape is served from the normalized authorized Product Structure read:
 * one node per
 * occurrence, each carrying its `rowKey`/`usageId` identity, expanded by the
 * pure kernel. A projection failure arrives as `projectionError` — an
 * explicit "could not be displayed", never a partial tree. The cache key
 * names the SCREEN (the project's containment tree), and every existing
 * invalidation path must keep hitting it.
 *
 * Reads only. Product Structure writes live in their own controllers, so this
 * file changes when the tree's projection changes and nothing else.
 */
export function useProjectTree(projectId: string | undefined, active = true) {
  const query = useQuery({
    queryKey: projectTreeKey(projectId ?? ''),
    enabled: active && !!projectId,
    queryFn: async ({ signal }): Promise<ServedProjectTree> => {
      const productStructure = await fetchProductStructureRuntime(projectId!, signal)
      return { ...productStructureTree(productStructure), productStructure }
    },
  })

  const nodes = useMemo(() => query.data?.nodes ?? [], [query.data?.nodes])
  // Definition lookup: the FIRST occurrence wins when a definition renders
  // several rows. Consumers needing row identity use `rowKeyOf`, never this
  // definition-keyed map.
  const nodeById = useMemo(
    () => {
      const byId = new Map<string, (typeof nodes)[number]>()
      for (const node of nodes) {
        if (!byId.has(node.id)) byId.set(node.id, node)
      }
      return byId
    },
    [nodes],
  )
  const root = nodes.find((node) => node.parentPartId === null) ?? null

  return {
    nodes,
    nodeById,
    root,
    // Every visible Part's version graph, folded into this same read. The
    // Versions pane derives its lanes from here rather than asking per Part.
    revisions: query.data?.revisions ?? null,
    /** Opaque concurrency token from the normalized read. */
    structureVersion: query.data?.structureVersion ?? null,
    /** Fail-closed projection error: render the explicit unavailable state. */
    projectionError: query.data?.projectionError ?? null,
    /** Authorized definitions/usages for catalog, reuse, and Where used. */
    productStructure: query.data?.productStructure ?? null,
    status: query.status,
    error: query.error,
    refetch: query.refetch,
  }
}

export type PartTreeTool = ReturnType<typeof useProjectTree>
