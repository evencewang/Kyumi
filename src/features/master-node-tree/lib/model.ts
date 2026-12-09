import { occurrenceRows } from '@/features/_shared'

import { masterNodeTreeNodeKind } from './projection'

import type {
  MasterNodeTreeCard,
  MasterNodeTreeCardEdge,
  MasterNodeTreeDefinition,
  MasterNodeTreeInput,
  MasterNodeTreeModel,
  MasterNodeTreeOccurrence,
  MasterNodeTreePin,
  MasterNodeTreeUsage,
} from '../types'

function copyDefinition(
  definition: MasterNodeTreeDefinition,
): MasterNodeTreeDefinition {
  return { ...definition }
}

function copyUsage(usage: MasterNodeTreeUsage): MasterNodeTreeUsage {
  return { ...usage, localTransform: [...usage.localTransform] }
}

function copyPin(pin: MasterNodeTreePin): MasterNodeTreePin {
  return { ...pin, localTransform: [...pin.localTransform] }
}

/**
 * A node's places grouped by the release each shows, its pin or else the
 * node's latest, in tree order. Null when the node draws one card: it is the
 * master or has working children (which do not vary by revision, so a card
 * per revision would draw them twice), some place shows no release, or every
 * place shows the same one.
 */
function placesByShownRelease(
  card: MasterNodeTreeCard,
  usagesById: ReadonlyMap<string, MasterNodeTreeUsage>,
  parentOccurrencePaths: ReadonlySet<string>,
): Map<string, MasterNodeTreeOccurrence[]> | null {
  if (card.nodeKind === 'master') return null
  if (card.occurrences.some(({ occurrencePath }) => parentOccurrencePaths.has(occurrencePath))) return null
  const groups = new Map<string, MasterNodeTreeOccurrence[]>()
  for (const occurrence of card.occurrences) {
    const usage = occurrence.usageId ? usagesById.get(occurrence.usageId) : undefined
    const releaseNodeId = usage?.pinnedReleaseNodeId ?? card.definition.currentReleaseId
    if (!usage || !releaseNodeId) return null
    const group = groups.get(releaseNodeId)
    if (group) group.push(occurrence)
    else groups.set(releaseNodeId, [occurrence])
  }
  return groups.size > 1 ? groups : null
}

/**
 * The part's own card keeps the latest's places, or the first release's when
 * no place shows the latest; each other release draws a card of its own.
 */
function revisionCards(
  card: MasterNodeTreeCard,
  groups: ReadonlyMap<string, readonly MasterNodeTreeOccurrence[]>,
  usagesById: ReadonlyMap<string, MasterNodeTreeUsage>,
): MasterNodeTreeCard[] {
  const { definition } = card
  const ownRelease = definition.currentReleaseId && groups.has(definition.currentReleaseId)
    ? definition.currentReleaseId
    : groups.keys().next().value!
  return [...groups].map(([releaseNodeId, occurrences]) => {
    const shownNumber = usagesById.get(occurrences[0]!.usageId!)?.shownRevisionNumber
    const revisionNumber = shownNumber
      ?? (releaseNodeId === definition.currentReleaseId ? definition.revisionNumber : null)
    return {
      ...card,
      occurrences,
      ...(releaseNodeId === ownRelease ? {} : { canvasKey: `${definition.partId}@${releaseNodeId}` }),
      shownRelease: { releaseNodeId, revisionNumber },
    }
  }).sort((left, right) => Number(left.canvasKey !== undefined) - Number(right.canvasKey !== undefined))
}

export function buildMasterNodeTreeModel(
  input: MasterNodeTreeInput,
): MasterNodeTreeModel {
  const definitions = input.definitions.map(copyDefinition)
  const usages = input.usages.map(copyUsage)
  const pins = input.pins.map(copyPin)
  const projected = occurrenceRows({
    rootPartId: input.rootPartId,
    definitions,
    usages,
  })
  const rows = 'rows' in projected ? projected.rows : []
  const rowByPath = new Map(rows.map((row) => [row.key, row]))
  const occurrences: MasterNodeTreeOccurrence[] = rows.map((row) => ({
    partId: row.partId,
    usageId: row.usageId,
    usagePath: [...row.path],
    occurrencePath: row.key,
    parentOccurrencePath: row.parentKey,
    depth: row.depth,
  }))

  const occurrencesByPart = new Map<string, MasterNodeTreeOccurrence[]>()
  for (const occurrence of occurrences) {
    const partOccurrences = occurrencesByPart.get(occurrence.partId) ?? []
    partOccurrences.push(occurrence)
    occurrencesByPart.set(occurrence.partId, partOccurrences)
  }

  const cards: MasterNodeTreeCard[] = definitions.map((definition) => {
    const cardOccurrences = occurrencesByPart.get(definition.partId) ?? []
    return {
      definition,
      nodeKind: masterNodeTreeNodeKind(input.rootPartId, definition),
      occurrences: cardOccurrences,
      usedInCount: cardOccurrences.length,
    }
  })

  const usagesById = new Map(usages.map((usage) => [usage.usageId, usage]))
  const parentOccurrencePaths = new Set(occurrences.flatMap(({ parentOccurrencePath }) => (
    parentOccurrencePath ? [parentOccurrencePath] : []
  )))
  const canvasCards: MasterNodeTreeCard[] = []
  const splitCards: MasterNodeTreeCard[] = []
  const canvasKeyByOccurrencePath: Record<string, string> = {}
  for (const card of cards) {
    const groups = placesByShownRelease(card, usagesById, parentOccurrencePaths)
    if (!groups) {
      canvasCards.push(card)
      continue
    }
    const [own, ...others] = revisionCards(card, groups, usagesById)
    canvasCards.push(own!)
    for (const other of others) {
      splitCards.push(other)
      for (const occurrence of other.occurrences) {
        canvasKeyByOccurrencePath[occurrence.occurrencePath] = other.canvasKey!
      }
    }
  }
  canvasCards.push(...splitCards)
  const keyOf = (row: { key: string; partId: string }) => (
    canvasKeyByOccurrencePath[row.key] ?? row.partId
  )

  const edgeByCardPair = new Map<string, {
    parentPartId: string
    childPartId: string
    usageIds: Set<string>
    occurrencePaths: string[]
  }>()
  for (const row of rows) {
    if (!row.usageId || !row.parentKey) continue
    const parent = rowByPath.get(row.parentKey)
    if (!parent) continue
    const parentKey = keyOf(parent)
    const childKey = keyOf(row)
    const key = `${parentKey}:${childKey}`
    const existing = edgeByCardPair.get(key)
    if (existing) {
      existing.usageIds.add(row.usageId)
      existing.occurrencePaths.push(row.key)
      continue
    }
    edgeByCardPair.set(key, {
      parentPartId: parentKey,
      childPartId: childKey,
      usageIds: new Set([row.usageId]),
      occurrencePaths: [row.key],
    })
  }
  const edges: MasterNodeTreeCardEdge[] = [...edgeByCardPair.values()]
    .map((entry) => ({
      parentPartId: entry.parentPartId,
      childPartId: entry.childPartId,
      usageIds: [...entry.usageIds],
      occurrencePaths: entry.occurrencePaths,
    }))

  return {
    rootPartId: input.rootPartId,
    structureVersion: input.structureVersion,
    cards,
    canvasCards,
    canvasKeyByOccurrencePath,
    occurrences,
    edges,
    usages,
    pins,
    projectionError: 'error' in projected ? projected.error : null,
  }
}
