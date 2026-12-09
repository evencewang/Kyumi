import type {
  MasterNodeTreeBreadcrumbItem,
  MasterNodeTreeBreadcrumbModel,
  MasterNodeTreeRailRow,
  MasterNodeTreeSearchMatch,
  MasterNodeTreeSearchResult,
  MasterNodeTreeSubAssembly,
} from '../types'
import type {
  MasterNodeTreeCard,
  MasterNodeTreeModel,
  MasterNodeTreeOccurrence,
  MasterNodeTreeSelection,
} from '../../types'

function revisionLabel(revisionNumber: number | null): string {
  return revisionNumber === null ? 'No revision' : `Revision ${revisionNumber}`
}

function occurrenceLabel(
  card: MasterNodeTreeCard,
  reuseIndex: number,
  revisionNumber = card.definition.revisionNumber,
): { accessibleLabel: string; reuseCount: number; reuseIndex: number } {
  const reuseCount = card.occurrences.length
  const reuse = reuseCount > 1 && reuseIndex > 0
    ? `, occurrence ${reuseIndex} of ${reuseCount}`
    : ''
  return {
    accessibleLabel: `${card.definition.name}, ${revisionLabel(revisionNumber)}${reuse}`,
    reuseCount,
    reuseIndex,
  }
}

function occurrenceMaps(model: MasterNodeTreeModel) {
  return {
    byPath: new Map(model.occurrences.map((occurrence) => (
      [occurrence.occurrencePath, occurrence]
    ))),
    childrenByParent: model.occurrences.reduce(
      (children, occurrence) => {
        if (!occurrence.parentOccurrencePath) return children
        const siblings = children.get(occurrence.parentOccurrencePath) ?? []
        siblings.push(occurrence)
        children.set(occurrence.parentOccurrencePath, siblings)
        return children
      },
      new Map<string, MasterNodeTreeOccurrence[]>(),
    ),
  }
}

export function masterNodeTreeOccurrenceChain(
  model: MasterNodeTreeModel,
  occurrencePath: string | null,
): readonly MasterNodeTreeOccurrence[] {
  if (!occurrencePath) return []
  const { byPath } = occurrenceMaps(model)
  const chain: MasterNodeTreeOccurrence[] = []
  let current = byPath.get(occurrencePath)
  while (current) {
    chain.push(current)
    current = current.parentOccurrencePath
      ? byPath.get(current.parentOccurrencePath)
      : undefined
  }
  return chain.reverse()
}

export function masterNodeTreeExpandedAncestors(
  model: MasterNodeTreeModel,
  occurrencePath: string | null,
): readonly string[] {
  const chain = masterNodeTreeOccurrenceChain(model, occurrencePath)
  return chain.slice(0, -1).map((occurrence) => occurrence.occurrencePath)
}

function reuseIndexes(model: MasterNodeTreeModel): ReadonlyMap<string, number> {
  const reuseIndexByOccurrencePath = new Map<string, number>()
  for (const card of model.cards) {
    card.occurrences.forEach((occurrence, index) => {
      reuseIndexByOccurrencePath.set(occurrence.occurrencePath, index + 1)
    })
  }
  return reuseIndexByOccurrencePath
}

/**
 * The rail's rows, and under a scope the scoped occurrence's subtree alone
 * (spec rail-scope): the scope stands at level 1 and its descendants read
 * relative to it, so a scoped rail is a whole tree rather than an indented
 * fragment of one.
 */
export function buildMasterNodeTreeRailRows(
  model: MasterNodeTreeModel,
  expandedOccurrencePaths: ReadonlySet<string>,
  selection: MasterNodeTreeSelection,
  scopeOccurrencePath?: string | null,
): readonly MasterNodeTreeRailRow[] {
  const cardsByPartId = new Map(model.cards.map((card) => (
    [card.definition.partId, card]
  )))
  const reuseIndexByOccurrencePath = reuseIndexes(model)
  const usagesById = new Map(model.usages.map((usage) => [usage.usageId, usage]))
  const { byPath, childrenByParent } = occurrenceMaps(model)
  const selectedChain = new Set(masterNodeTreeOccurrenceChain(
    model,
    selection.occurrencePath,
  ).map((occurrence) => occurrence.occurrencePath))
  const rows: MasterNodeTreeRailRow[] = []
  const scopeOccurrence = scopeOccurrencePath
    ? byPath.get(scopeOccurrencePath)
    : undefined
  const levelOffset = scopeOccurrence?.depth ?? 0
  const roots = scopeOccurrence
    ? [scopeOccurrence]
    : model.occurrences.filter(
      (occurrence) => occurrence.parentOccurrencePath === null,
    )

  const visit = (occurrence: MasterNodeTreeOccurrence) => {
    const card = cardsByPartId.get(occurrence.partId)
    if (!card) return
    const children = childrenByParent.get(occurrence.occurrencePath) ?? []
    // Each place shows one revision, with no signal when a newer one exists
    // (R249, R251); the master shows its own. The read gives the place's
    // number; a place it cannot number shows the node's latest rather than
    // no tag.
    const shown = occurrence.usageId ? usagesById.get(occurrence.usageId)?.shownRevisionNumber : undefined
    const revisionNumber = shown ?? card.definition.revisionNumber
    const label = occurrenceLabel(
      card,
      reuseIndexByOccurrencePath.get(occurrence.occurrencePath) ?? 0,
      revisionNumber,
    )
    const containsSelectedDescendant = selectedChain.has(
      occurrence.occurrencePath,
    ) && selection.occurrencePath !== occurrence.occurrencePath
    rows.push({
      ...label,
      accessibleLabel: containsSelectedDescendant
        ? `${label.accessibleLabel}, contains selected descendant`
        : label.accessibleLabel,
      containsSelectedDescendant,
      definition: card.definition,
      nodeKind: card.nodeKind,
      expanded: children.length > 0
        && expandedOccurrencePaths.has(occurrence.occurrencePath),
      hasChildren: children.length > 0,
      level: occurrence.depth - levelOffset + 1,
      occurrence,
      revisionNumber,
      selected: selection.occurrencePath === occurrence.occurrencePath,
    })
    if (!expandedOccurrencePaths.has(occurrence.occurrencePath)) return
    children.forEach(visit)
  }

  roots.forEach(visit)
  return rows
}

/**
 * What the head's focus menu offers (3c-B): every sub-assembly occurrence in
 * tree order, the root excluded — it is the thing being scoped from. A part
 * used twice appears twice, and `detail` names the parent and which use it is,
 * so two rows of the same name never read the same (4c-A).
 */
export function buildMasterNodeTreeSubAssemblies(
  model: MasterNodeTreeModel,
): readonly MasterNodeTreeSubAssembly[] {
  const cardsByPartId = new Map(model.cards.map((card) => (
    [card.definition.partId, card]
  )))
  const reuseIndexByOccurrencePath = reuseIndexes(model)
  const { byPath, childrenByParent } = occurrenceMaps(model)
  const items: MasterNodeTreeSubAssembly[] = []

  const visit = (occurrence: MasterNodeTreeOccurrence) => {
    const card = cardsByPartId.get(occurrence.partId)
    if (!card) return
    const parentPartId = occurrence.parentOccurrencePath
      ? byPath.get(occurrence.parentOccurrencePath)?.partId
      : undefined
    if (occurrence.parentOccurrencePath && card.definition.kind === 'assembly') {
      const reuseIndex = reuseIndexByOccurrencePath.get(occurrence.occurrencePath) ?? 0
      const parentName = parentPartId
        ? cardsByPartId.get(parentPartId)?.definition.name
        : undefined
      items.push({
        accessibleLabel: occurrenceLabel(card, reuseIndex).accessibleLabel,
        detail: card.occurrences.length > 1 && parentName
          ? `${parentName} · ${reuseIndex} of ${card.occurrences.length}`
          : null,
        name: card.definition.name,
        occurrencePath: occurrence.occurrencePath,
        partId: occurrence.partId,
      })
    }
    for (const child of childrenByParent.get(occurrence.occurrencePath) ?? []) {
      visit(child)
    }
  }

  model.occurrences
    .filter((occurrence) => occurrence.parentOccurrencePath === null)
    .forEach(visit)
  return items
}

/**
 * The run to emphasise: the first case-insensitive hit, the name before the
 * part number, so the result row marks the word the reader typed rather than
 * every occurrence of it (4b-B).
 */
function firstSearchMatch(
  card: MasterNodeTreeCard,
  normalized: string,
): MasterNodeTreeSearchMatch | null {
  const name = card.definition.name.toLocaleLowerCase().indexOf(normalized)
  if (name >= 0) {
    return { field: 'name', start: name, end: name + normalized.length }
  }
  const partNumber = card.definition.partNumber
    ?.toLocaleLowerCase()
    .indexOf(normalized) ?? -1
  if (partNumber >= 0) {
    return {
      field: 'partNumber',
      start: partNumber,
      end: partNumber + normalized.length,
    }
  }
  return null
}

export function buildMasterNodeTreeSearchResults(
  model: MasterNodeTreeModel,
  query: string,
): readonly MasterNodeTreeSearchResult[] {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return []
  const results: MasterNodeTreeSearchResult[] = []
  for (const card of model.cards) {
    const match = firstSearchMatch(card, normalized)
    if (!match) continue
    const occurrences = card.occurrences.length > 0
      ? card.occurrences
      : [null]
    for (const [index, occurrence] of occurrences.entries()) {
      results.push({
        card,
        match,
        occurrence,
        ...occurrenceLabel(card, occurrence ? index + 1 : 0),
      })
    }
  }
  return results
}

function asCurrentItems(
  items: readonly MasterNodeTreeBreadcrumbItem[],
): readonly MasterNodeTreeBreadcrumbItem[] {
  return items.map((item, index) => ({
    ...item,
    current: index === items.length - 1,
  }))
}

/**
 * The trail (spec rail-scope): a selection names the trail, and with nothing
 * selected under a scope the scope names it instead, so the header says where
 * the rail and the stage actually are.
 */
export function buildMasterNodeTreeBreadcrumb(
  model: MasterNodeTreeModel,
  projectName: string,
  selection: MasterNodeTreeSelection,
  scopeOccurrencePath?: string | null,
): MasterNodeTreeBreadcrumbModel {
  const cardsByPartId = new Map(model.cards.map((card) => (
    [card.definition.partId, card]
  )))
  const project: MasterNodeTreeBreadcrumbItem = {
    current: false,
    key: `project:${model.rootPartId}`,
    label: projectName,
    revisionNumber: cardsByPartId.get(model.rootPartId)?.definition.revisionNumber
      ?? null,
    selection: { partId: model.rootPartId, occurrencePath: null },
  }
  const items: MasterNodeTreeBreadcrumbItem[] = [project]
  const unselected = !selection.occurrencePath && !selection.partId
  const chain = unselected && scopeOccurrencePath
    ? masterNodeTreeOccurrenceChain(model, scopeOccurrencePath)
    : masterNodeTreeOccurrenceChain(model, selection.occurrencePath)

  if (chain.length > 0) {
    for (const occurrence of chain.slice(1)) {
      const definition = cardsByPartId.get(occurrence.partId)?.definition
      if (!definition) continue
      items.push({
        current: false,
        key: occurrence.occurrencePath,
        label: definition.name,
        revisionNumber: definition.revisionNumber,
        selection: {
          partId: occurrence.partId,
          occurrencePath: occurrence.occurrencePath,
        },
      })
    }
  } else if (selection.partId && selection.partId !== model.rootPartId) {
    const definition = cardsByPartId.get(selection.partId)?.definition
    if (definition) {
      items.push({
        current: false,
        key: `definition:${definition.partId}`,
        label: definition.name,
        revisionNumber: definition.revisionNumber,
        selection: { partId: definition.partId, occurrencePath: null },
      })
    }
  }

  const currentItems = asCurrentItems(items)
  if (currentItems.length <= 3) return { hidden: [], visible: currentItems }
  return {
    hidden: currentItems.slice(1, -2),
    visible: [currentItems[0]!, ...currentItems.slice(-2)],
  }
}
