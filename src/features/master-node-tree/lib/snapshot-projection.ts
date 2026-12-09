import type {
  MasterNodeTreeDefinition,
  MasterNodeTreeInput,
  MasterNodeTreePartKind,
  MasterNodeTreePin,
  MasterNodeTreeUsage,
} from '../types'
import { occurrenceRows } from '@/features/_shared'

export interface MasterNodeTreeOccurrenceAnchorSegment {
  partId: string
  occurrenceName: string | null
  referenceDesignator: string | null
  siblingIndex: number
  partSiblingCount: number
}

export type MasterNodeTreeOccurrenceAnchor = readonly MasterNodeTreeOccurrenceAnchorSegment[]

function sameAnchorIdentity(
  usage: Pick<MasterNodeTreeUsage, 'childPartId' | 'occurrenceName' | 'referenceDesignator'>,
  segment: MasterNodeTreeOccurrenceAnchorSegment,
) {
  return usage.childPartId === segment.partId
    && usage.occurrenceName === segment.occurrenceName
    && usage.referenceDesignator === segment.referenceDesignator
}

/**
 * Saved snapshots use revision-local Usage IDs. This anchor keeps the authored
 * assembly path instead: Part identity plus authored occurrence identity and
 * an explicit ordinal for otherwise indistinguishable repeated siblings.
 */
export function masterNodeTreeOccurrenceAnchor(
  structure: MasterNodeTreeInput,
  occurrencePath: string | null,
): MasterNodeTreeOccurrenceAnchor | null {
  if (!occurrencePath) return null
  const projected = occurrenceRows(structure)
  if (!('rows' in projected)) return null
  const rowByPath = new Map(projected.rows.map((row) => [row.key, row]))
  const usageById = new Map(structure.usages.map((usage) => [usage.usageId, usage]))
  const target = rowByPath.get(occurrencePath)
  if (!target) return null
  const chain = []
  let current = target
  while (current.parentKey) {
    const usage = current.usageId ? usageById.get(current.usageId) : undefined
    if (!usage) return null
    const siblings = projected.rows.filter((candidate) => {
      if (candidate.parentKey !== current.parentKey || !candidate.usageId) return false
      const siblingUsage = usageById.get(candidate.usageId)
      return !!siblingUsage && siblingUsage.childPartId === usage.childPartId
        && siblingUsage.occurrenceName === usage.occurrenceName
        && siblingUsage.referenceDesignator === usage.referenceDesignator
    })
    const siblingIndex = siblings.findIndex((candidate) => candidate.key === current.key)
    if (siblingIndex < 0) return null
    const partSiblingCount = projected.rows.filter((candidate) => {
      if (candidate.parentKey !== current.parentKey || !candidate.usageId) return false
      return usageById.get(candidate.usageId)?.childPartId === usage.childPartId
    }).length
    chain.unshift({
      partId: current.partId,
      occurrenceName: usage.occurrenceName,
      referenceDesignator: usage.referenceDesignator,
      siblingIndex,
      partSiblingCount,
    })
    const parent = rowByPath.get(current.parentKey)
    if (!parent) return null
    current = parent
  }
  return chain
}

export function resolveMasterNodeTreeOccurrenceAnchor(
  structure: MasterNodeTreeInput,
  anchor: MasterNodeTreeOccurrenceAnchor | null,
): string | null {
  if (!anchor) return null
  const projected = occurrenceRows(structure)
  if (!('rows' in projected)) return null
  const usageById = new Map(structure.usages.map((usage) => [usage.usageId, usage]))
  let parentPath = projected.rows.find((row) => row.parentKey === null)?.key ?? null
  if (anchor.length === 0) return parentPath
  for (const segment of anchor) {
    const partMatches = projected.rows.filter((row) => {
      if (row.parentKey !== parentPath || !row.usageId) return false
      const usage = usageById.get(row.usageId)
      return usage?.childPartId === segment.partId
    })
    const matches = partMatches.filter((row) => {
      const usage = row.usageId ? usageById.get(row.usageId) : undefined
      return !!usage && sameAnchorIdentity(usage, segment)
    })
    const match = matches[segment.siblingIndex]
    // Authored occurrence names can change between releases. Preserve an
    // unambiguous Part path, but never guess among repeated placements or
    // replace a missing repeated sibling with another ordinal.
    const unambiguousPartMatch = segment.partSiblingCount === 1
      && matches.length === 0 && partMatches.length === 1
      ? partMatches[0]
      : null
    if (!match && !unambiguousPartMatch) return null
    parentPath = (match ?? unambiguousPartMatch)!.key
  }
  return parentPath
}

/** The saved Part DTO subset needed to read an assembly without live usages. */
export interface MasterNodeTreeSnapshotPin {
  childPartId: string
  childName: string
  childKind: MasterNodeTreePartKind
  childPartNumber: string | null
  childReleaseNodeId: string
  childRevisionNumber: number | null
  usageId?: string | null
  occurrenceName?: string | null
  referenceDesignator?: string | null
  localTransform?: readonly number[] | null
  sortOrder?: number | null
  usageRowVersion?: number | null
  quantity?: number | null
}

export interface MasterNodeTreeSnapshotPart {
  id: string
  name: string
  kind: MasterNodeTreePartKind
  partNumber: string | null
  currentReleaseId: string | null
  nodes: readonly {
    id: string
    kind: 'change' | 'release'
    revisionNumber: number | null
    pinnedChildren?: readonly MasterNodeTreeSnapshotPin[]
  }[]
}

export interface MasterNodeTreeSnapshotProjection {
  structure: MasterNodeTreeInput | null
  revisionsByPartId: Readonly<Record<string, {
    releaseNodeId: string
    revisionNumber: number | null
  }>>
  missingPartIds: string[]
  unavailableReason: string | null
}

/** Legacy pins identify one child per saved parent, not a live Assembly Usage.
 * This deterministic, UUID-shaped key is ONLY for local read-only projection.
 * Never send it as a Usage ID or a live occurrence origin to a command/route. */
function legacySnapshotOccurrenceId(releaseNodeId: string, childPartId: string): string {
  const source = `snapshot:${releaseNodeId}:${childPartId}`.toLowerCase()
  let hash = 0x6c62272e07bb014262b821756295c58dn
  for (const character of source) {
    hash = BigInt.asUintN(128, (hash ^ BigInt(character.charCodeAt(0))) * 0x1000000000000000000013bn)
  }
  const hex = hash.toString(16).padStart(32, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function projectMasterNodeTreeSnapshot(input: {
  partId: string
  releaseNodeId: string
  partsById: Readonly<Record<string, MasterNodeTreeSnapshotPart | undefined>>
  structureVersion?: string
}): MasterNodeTreeSnapshotProjection {
  const definitions: MasterNodeTreeDefinition[] = []
  const usages: MasterNodeTreeUsage[] = []
  const pins: MasterNodeTreePin[] = []
  const revisionsByPartId: Record<string, { releaseNodeId: string; revisionNumber: number | null }> = {}
  const missingPartIds = new Set<string>()
  let unavailableReason: string | null = null
  const pending: { partId: string; releaseNodeId: string; pin?: MasterNodeTreeSnapshotPin }[] = [input]

  for (let index = 0; index < pending.length; index += 1) {
    const target = pending[index]
    const part = input.partsById[target.partId]
    const previous = revisionsByPartId[target.partId]
    if (previous) {
      if (previous.releaseNodeId !== target.releaseNodeId) {
        unavailableReason ??= `This snapshot uses different saved revisions of ${part?.name ?? target.pin?.childName ?? 'one Part'}; they cannot share one definition card.`
      }
      continue
    }

    const release = part?.nodes.find((node) => node.kind === 'release' && node.id === target.releaseNodeId)
    revisionsByPartId[target.partId] = {
      releaseNodeId: target.releaseNodeId,
      revisionNumber: release?.revisionNumber ?? target.pin?.childRevisionNumber ?? null,
    }
    const kind = target.pin?.childKind ?? part?.kind
    if (part || target.pin) {
      const currentRelease = part?.nodes.find((node) => node.kind === 'release' && node.id === part.currentReleaseId)
      definitions.push({
        partId: target.partId,
        kind: kind!,
        name: part?.name ?? target.pin!.childName,
        partNumber: part?.partNumber ?? target.pin?.childPartNumber ?? null,
        currentReleaseId: part?.currentReleaseId ?? null,
        revisionNumber: currentRelease?.revisionNumber ?? null,
      })
    }

    // A leaf's identity is already in its pin. Only assemblies need another
    // detail read to resolve the next level of saved children.
    if (kind === 'part' && target.pin) continue
    if (!part) {
      missingPartIds.add(target.partId)
      continue
    }
    if (!release || !release.pinnedChildren) {
      unavailableReason ??= `Saved assembly revision data for ${part.name} is unavailable.`
      continue
    }

    for (const [pinIndex, pin] of release.pinnedChildren.entries()) {
      const usage: MasterNodeTreeUsage = {
        quantity: pin.quantity ?? 1,
        usageId: pin.usageId ?? legacySnapshotOccurrenceId(release.id, pin.childPartId),
        parentAssemblyPartId: part.id,
        childPartId: pin.childPartId,
        occurrenceName: pin.occurrenceName ?? null,
        referenceDesignator: pin.referenceDesignator ?? null,
        localTransform: [...(pin.localTransform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])],
        sortOrder: pin.sortOrder ?? pinIndex,
        rowVersion: pin.usageRowVersion ?? 0,
      }
      usages.push(usage)
      pins.push({
        ...usage,
        localTransform: [...usage.localTransform],
        releaseNodeId: release.id,
        childReleaseNodeId: pin.childReleaseNodeId,
        usageRowVersion: usage.rowVersion,
      })
      pending.push({ partId: pin.childPartId, releaseNodeId: pin.childReleaseNodeId, pin })
    }
  }

  return {
    structure: unavailableReason || missingPartIds.size > 0 ? null : {
      rootPartId: input.partId,
      structureVersion: input.structureVersion ?? `snapshot:${input.partId}:${input.releaseNodeId}`,
      definitions,
      usages,
      pins,
    },
    revisionsByPartId,
    missingPartIds: [...missingPartIds],
    unavailableReason,
  }
}

/** Embed display-only saved children without replacing the live project context.
 * The caller supplies saved display revision numbers; current identity remains
 * live. Commands and Where Used must continue to use the original live input. */
export function embedMasterNodeTreeSnapshot(
  live: MasterNodeTreeInput,
  snapshot: MasterNodeTreeInput,
): MasterNodeTreeInput {
  if (!live.definitions.some((definition) => definition.partId === snapshot.rootPartId)) return live
  const children = new Map<string, string[]>()
  for (const usage of live.usages) {
    const siblings = children.get(usage.parentAssemblyPartId) ?? []
    siblings.push(usage.childPartId)
    children.set(usage.parentAssemblyPartId, siblings)
  }
  const reachable = new Set<string>()
  const pending = [live.rootPartId]
  for (let index = 0; index < pending.length; index += 1) {
    const partId = pending[index]
    if (reachable.has(partId)) continue
    reachable.add(partId)
    pending.push(...(children.get(partId) ?? []))
  }
  // An archived/unplaced root has no current project attachment to preserve.
  // Never invent one or fall back to an isolated snapshot graph.
  if (!reachable.has(snapshot.rootPartId)) return live

  const savedDefinitions = new Map(snapshot.definitions.map((definition) => [definition.partId, definition]))
  const livePartIds = new Set(live.definitions.map((definition) => definition.partId))
  const savedAssemblyIds = new Set(snapshot.definitions
    .filter((definition) => definition.kind === 'assembly')
    .map((definition) => definition.partId))
  // Even a normalized Usage may now live under another parent after a move.
  // Hash it into the local snapshot namespace so the historical and live
  // placements cannot collide or masquerade as the same command identity.
  const localUsageId = (usageId: string) => legacySnapshotOccurrenceId(
    `embedded:${snapshot.structureVersion}`, usageId,
  )

  return {
    ...live,
    definitions: [
      ...live.definitions.map((definition) => savedDefinitions.has(definition.partId)
        ? { ...definition, revisionNumber: savedDefinitions.get(definition.partId)!.revisionNumber }
        : definition),
      ...snapshot.definitions.filter((definition) => !livePartIds.has(definition.partId)),
    ],
    usages: [
      ...live.usages.filter((usage) => !savedAssemblyIds.has(usage.parentAssemblyPartId)),
      ...snapshot.usages.map((usage) => ({ ...usage, usageId: localUsageId(usage.usageId) })),
    ],
    pins: [
      ...live.pins.filter((pin) => !savedAssemblyIds.has(pin.parentAssemblyPartId)),
      ...snapshot.pins.map((pin) => ({ ...pin, usageId: localUsageId(pin.usageId) })),
    ],
  }
}

/** Translate embedded display IDs back to captured Usage IDs for an exact share.
 * Live ancestors above the inspected root are display context, not snapshot members.
 */
export function sharedSnapshotOccurrencePath(
  snapshot: MasterNodeTreeInput,
  displayedPath: readonly string[],
  targetPartId: string,
): string[] | null {
  const originalByDisplay = new Map(snapshot.usages.map((usage) => [
    legacySnapshotOccurrenceId(`embedded:${snapshot.structureVersion}`, usage.usageId), usage,
  ]))
  const firstSaved = displayedPath.findIndex((id) => originalByDisplay.has(id))
  if (firstSaved < 0) return targetPartId === snapshot.rootPartId ? [] : null
  const original: string[] = []
  let parent = snapshot.rootPartId
  for (const displayedId of displayedPath.slice(firstSaved)) {
    const usage = originalByDisplay.get(displayedId)
    if (!usage || usage.parentAssemblyPartId !== parent) return null
    original.push(usage.usageId)
    parent = usage.childPartId
  }
  return parent === targetPartId ? original : null
}
