import { occurrenceRows } from '@/features/_shared'
import type { MasterNodeTreeInput } from '../types'

interface SharedNodeLocation {
  kind?: string
  partId?: string
  selectedPartId?: string
  nodeId?: string
}

/** Choose one authorized root for presentation; the server owns its scope. */
export function sharedNodeStructure<T extends MasterNodeTreeInput>(
  structure: T | null,
  location: SharedNodeLocation,
): T | null {
  if (!structure?.guestScope) return structure
  const definitions = new Set(structure.definitions.map((definition) => definition.partId))
  const roots = (structure.roots ?? []).filter((root) => definitions.has(root.partId))
  if (!roots.length) return null
  const descendants = (rootId: string) => {
    const ids = new Set([rootId])
    const pending = [rootId]
    while (pending.length) {
      const parent = pending.pop()!
      for (const usage of structure.usages) {
        if (usage.parentAssemblyPartId !== parent || ids.has(usage.childPartId)) continue
        ids.add(usage.childPartId)
        pending.push(usage.childPartId)
      }
    }
    return ids
  }
  const selected = location.partId ?? location.selectedPartId
  const root = roots.find((candidate) => candidate.partId === selected
    && candidate.releaseNodeId === location.nodeId)
    ?? roots.find((candidate) => candidate.partId === selected)
    ?? roots.find((candidate) => selected && descendants(candidate.partId).has(selected))
    ?? roots[0]!
  const allowed = descendants(root.partId)
  return {
    ...structure,
    rootPartId: root.partId,
    definitions: structure.definitions.filter((definition) => allowed.has(definition.partId)),
    usages: structure.usages.filter((usage) => allowed.has(usage.parentAssemblyPartId)
      && allowed.has(usage.childPartId) && usage.childPartId !== root.partId),
    pins: structure.pins.filter((pin) => allowed.has(pin.parentAssemblyPartId)
      && allowed.has(pin.childPartId) && pin.childPartId !== root.partId),
  }
}

/** A saved project path can contain ancestors that a Guest cannot receive. */
export function sharedNodeSelection(
  structure: MasterNodeTreeInput | null,
  selection: { partId: string | null; occurrencePath: string | null },
) {
  if (!structure?.guestScope) return selection
  const projected = occurrenceRows(structure)
  if ('error' in projected) return { partId: null, occurrencePath: null }
  const rows = projected.rows
  if (!selection.partId || !structure.definitions.some((item) => item.partId === selection.partId)) {
    return { partId: structure.rootPartId, occurrencePath: rows[0]?.key ?? null }
  }
  if (rows.some((row) => row.partId === selection.partId && row.key === selection.occurrencePath)) return selection
  const matches = rows.filter((row) => row.partId === selection.partId)
  // Never guess a reused occurrence: definition selection is explicit when
  // the old ancestor path no longer identifies a single place in this scope.
  return { partId: selection.partId, occurrencePath: matches.length === 1 ? matches[0]!.key : null }
}
