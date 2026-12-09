// Pure, framework-free manifest-derived maps (unit-tested). These live OUTSIDE the
// zustand store on purpose: the store holds only ephemeral UI state, never
// manifest-derived data. Recomputed only when the manifest identity changes (memoized
// by the use-assembly-maps hook).

import type {
  AssemblyGeometry,
  ModelStructureInstance,
  ModelStructureManifest,
  ModelStructureNode,
  GeometryId,
  InstanceId,
  NodeId,
} from '../types'
import type { GestureCtx, ResolveInstances } from './gestures/types'

export interface InstanceHandle {
  /** Serializable handle: geometry id + the per-geometry local slot the renderer's
   * InstancedMesh2 uses. Resolve the live mesh at apply-time — never store a mesh ref. */
  geometryId: GeometryId
  localIndex: number
}

export interface ModelStructureMaps {
  geometryById: Map<GeometryId, AssemblyGeometry>
  nodeById: Map<NodeId, ModelStructureNode>
  /** Every instance id in a node's subtree (a leaf maps to itself). One DFS over
   * `nodes[].children`, banking the manifest fact that a component leaf's node id IS
   * its instance id — never a join through geometry_id (that's many-to-many). */
  subtreeInstances: Map<NodeId, InstanceId[]>
  instanceIndexById: Map<InstanceId, InstanceHandle>
  /** Instances grouped per geometry in MANIFEST ORDER — the single source of the
   * renderer's local slot ordering (instanceIndexById is derived from it). */
  instancesByGeometry: Map<GeometryId, ModelStructureInstance[]>
}

export function buildModelStructureMaps(manifest: ModelStructureManifest): ModelStructureMaps {
  const geometryById = new Map<GeometryId, AssemblyGeometry>(
    manifest.geometries.map((geometry) => [geometry.id, geometry]),
  )
  const nodeById = new Map<NodeId, ModelStructureNode>(
    manifest.nodes.map((node) => [node.id, node]),
  )

  const instancesByGeometry = new Map<GeometryId, ModelStructureInstance[]>()
  const instanceIndexById = new Map<InstanceId, InstanceHandle>()
  for (const instance of manifest.instances) {
    const list = instancesByGeometry.get(instance.geometry_id) ?? []
    instanceIndexById.set(instance.instance_id, {
      geometryId: instance.geometry_id,
      localIndex: list.length,
    })
    list.push(instance)
    instancesByGeometry.set(instance.geometry_id, list)
  }

  // Occurrence-path node ids are unique (a shared sub-assembly appears once per
  // occurrence), so a memoized top-down DFS visits each node exactly once.
  const instanceIdSet = new Set<InstanceId>(
    manifest.instances.map((instance) => instance.instance_id),
  )
  const subtreeInstances = new Map<NodeId, InstanceId[]>()
  const collect = (nodeId: NodeId): InstanceId[] => {
    const memo = subtreeInstances.get(nodeId)
    if (memo) return memo
    const node = nodeById.get(nodeId)
    let result: InstanceId[]
    if (!node) {
      result = []
    } else if (node.type === 'assembly') {
      result = (node.children ?? []).flatMap(collect)
    } else {
      // Component leaf: node id === instance id. Guard against a leaf with no
      // matching instance (malformed manifest) rather than isolating a ghost id.
      result = instanceIdSet.has(node.id) ? [node.id] : []
    }
    subtreeInstances.set(nodeId, result)
    return result
  }
  for (const rootId of manifest.root_ids) collect(rootId)
  for (const node of manifest.nodes) collect(node.id)

  return { geometryById, nodeById, subtreeInstances, instanceIndexById, instancesByGeometry }
}

/** The single seam between gesture context and instance ids, injected into the
 * dispatch layer so the keymap/registry stay manifest-agnostic. An explicit
 * `ctx.instanceIds` wins (per-instance-subset-ready — a future selection UI passes
 * specific ids with no store or effect change); otherwise the node's whole subtree. */
export function makeResolveInstances(maps: ModelStructureMaps): ResolveInstances {
  return (ctx: GestureCtx) => ctx.instanceIds ?? maps.subtreeInstances.get(ctx.nodeId) ?? []
}
