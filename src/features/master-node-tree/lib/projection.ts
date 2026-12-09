import {
  masterNodeTreeCanvasCards,
  masterNodeTreeCardKey,
  masterNodeTreeOccurrenceCardKey,
} from './canvas-cards'
import type {
  MasterNodeTreeCardEdge,
  MasterNodeTreeDefinition,
  MasterNodeTreeModel,
  MasterNodeTreeNodeKind,
  MasterNodeTreeProjection,
  MasterNodeTreeProjectionOptions,
  MasterNodeTreeProjectionState,
} from '../types'

interface ChildGroup extends MasterNodeTreeCardEdge {
  partId: string
}

function childGroupsByParent(
  model: MasterNodeTreeModel,
): ReadonlyMap<string, readonly ChildGroup[]> {
  const groups = new Map<string, ChildGroup[]>()
  for (const edge of model.edges) {
    const children = groups.get(edge.parentPartId) ?? []
    children.push({ ...edge, partId: edge.childPartId })
    groups.set(edge.parentPartId, children)
  }
  return groups
}

function asEdge(parentPartId: string, child: ChildGroup): MasterNodeTreeCardEdge {
  return {
    parentPartId,
    childPartId: child.partId,
    usageIds: child.usageIds,
    occurrencePaths: child.occurrencePaths,
  }
}

function validScopeRoot(
  model: MasterNodeTreeModel,
  state: MasterNodeTreeProjectionState,
): string {
  if (state.scopePartId && model.cards.some(
    ({ definition }) => definition.partId === state.scopePartId,
  )) return state.scopePartId
  return model.rootPartId
}

/**
 * Master, component or part. Until the tree read carries `kind`
 * (12-structure B5) it is derived here: the root is the master, any other
 * assembly is a component and a part is a part. Delete the derivation when
 * the payload carries `kind`.
 */
export function masterNodeTreeNodeKind(
  rootPartId: string,
  definition: Pick<MasterNodeTreeDefinition, 'partId' | 'kind'>,
): MasterNodeTreeNodeKind {
  if (definition.partId === rootPartId) return 'master'
  return definition.kind === 'assembly' ? 'component' : 'part'
}

export function createMasterNodeTreeProjectionState(): MasterNodeTreeProjectionState {
  return {
    expandedPartIds: [],
    collapsedPartIds: [],
    expandedListPartIds: [],
    chosenChildPartIdsByParent: {},
    extraChildPartIdsByParent: {},
    scopePartId: null,
  }
}

export function expandMasterNodeTreePart(
  state: MasterNodeTreeProjectionState,
  partId: string,
): MasterNodeTreeProjectionState {
  const expandedPartIds = state.expandedPartIds.includes(partId)
    ? state.expandedPartIds
    : [...state.expandedPartIds, partId]
  const collapsedPartIds = state.collapsedPartIds.filter(
    (candidate) => candidate !== partId,
  )
  if (expandedPartIds === state.expandedPartIds
    && collapsedPartIds.length === state.collapsedPartIds.length) return state
  return { ...state, expandedPartIds, collapsedPartIds }
}

export function collapseMasterNodeTreePart(
  state: MasterNodeTreeProjectionState,
  partId: string,
): MasterNodeTreeProjectionState {
  return {
    ...state,
    expandedPartIds: state.expandedPartIds.filter((candidate) => candidate !== partId),
    collapsedPartIds: state.collapsedPartIds.includes(partId)
      ? state.collapsedPartIds
      : [...state.collapsedPartIds, partId],
  }
}

export function expandMasterNodeTreeList(
  state: MasterNodeTreeProjectionState,
  parentPartId: string,
): MasterNodeTreeProjectionState {
  return state.expandedListPartIds.includes(parentPartId)
    ? state
    : {
      ...state,
      expandedListPartIds: [...state.expandedListPartIds, parentPartId],
    }
}

// The children a parent shows (6C-a, 01f 2A): a stored choice is the user's
// own ticks and keeps them, with none the default first `childLimit`; on top
// of either, any extra child an opened path added for this visit.
function chosenChildPartIds(
  state: MasterNodeTreeProjectionState,
  parentPartId: string,
  defaultChildPartIds: readonly string[],
): readonly string[] {
  const stored = state.chosenChildPartIdsByParent[parentPartId] ?? defaultChildPartIds
  const extra = state.extraChildPartIdsByParent[parentPartId] ?? []
  return extra.length > 0 ? [...new Set([...stored, ...extra])] : stored
}

// A pick in a list node drops that parent's extra children for this visit,
// except one that holds the selection (the selected place or a parent of it):
// the selected card stays drawn (01f review). Unticking that child itself
// still drops it.
function withoutExtraChildren(
  byParent: Readonly<Record<string, readonly string[]>>,
  parentPartId: string,
  keptPartIds: ReadonlySet<string>,
): Readonly<Record<string, readonly string[]>> | null {
  const current = byParent[parentPartId]
  if (!current) return null
  const kept = current.filter((partId) => keptPartIds.has(partId))
  if (kept.length === current.length) return null
  const next: Record<string, readonly string[]> = { ...byParent }
  if (kept.length > 0) next[parentPartId] = kept
  else delete next[parentPartId]
  return next
}

export function selectMasterNodeTreeChild(
  model: MasterNodeTreeModel,
  state: MasterNodeTreeProjectionState,
  parentPartId: string,
  childPartId: string,
  selected: boolean,
  options: MasterNodeTreeProjectionOptions & {
    /** The selected place: an extra child on its way keeps its card. */
    selectedOccurrencePath?: string | null
  } = {},
): MasterNodeTreeProjectionState {
  const childIds = (childGroupsByParent(model).get(parentPartId) ?? [])
    .map(({ partId }) => partId)
  if (!childIds.includes(childPartId)) return state
  const childLimit = Math.max(1, options.childLimit ?? 5)
  // A pick starts from the user's own choice (or the default), never from
  // this visit's extra child: the extra is dropped by any pick in the list
  // node (unless it holds the selection) and is never written into the
  // stored choice (01f 2A).
  const current = state.chosenChildPartIdsByParent[parentPartId]
    ?? childIds.slice(0, childLimit)
  const chosen = new Set(current)
  if (selected) chosen.add(childPartId)
  else chosen.delete(childPartId)
  const next = childIds.filter((candidate) => chosen.has(candidate))
  const selectedWay = new Set((options.selectedOccurrencePath
    ? occurrenceLinks(model, options.selectedOccurrencePath) ?? []
    : [])
    .filter((link) => link.parentPartId === parentPartId)
    .map((link) => link.childPartId))
  if (!selected) selectedWay.delete(childPartId)
  const nextExtra = withoutExtraChildren(
    state.extraChildPartIdsByParent,
    parentPartId,
    selectedWay,
  )
  const sameChoice = current.length === next.length
    && current.every((candidate, index) => candidate === next[index])
  if (sameChoice && nextExtra === null) return state
  return {
    ...state,
    extraChildPartIdsByParent: nextExtra ?? state.extraChildPartIdsByParent,
    chosenChildPartIdsByParent: sameChoice
      ? state.chosenChildPartIdsByParent
      : { ...state.chosenChildPartIdsByParent, [parentPartId]: next },
  }
}

export function scopeMasterNodeTree(
  state: MasterNodeTreeProjectionState,
  partId: string | null,
): MasterNodeTreeProjectionState {
  return { ...state, scopePartId: partId }
}

// The links from an occurrence up to the root, as card keys, nearest first.
function occurrenceLinks(
  model: MasterNodeTreeModel,
  occurrencePath: string,
): Pick<MasterNodeTreeCardEdge, 'parentPartId' | 'childPartId'>[] | null {
  const occurrenceByPath = new Map(
    model.occurrences.map((occurrence) => [occurrence.occurrencePath, occurrence]),
  )
  const current = occurrenceByPath.get(occurrencePath)
  if (!current) return null
  const links: Pick<MasterNodeTreeCardEdge, 'parentPartId' | 'childPartId'>[] = []
  let child = current
  while (child.parentOccurrencePath) {
    const parent = occurrenceByPath.get(child.parentOccurrencePath)
    if (!parent) break
    links.push({
      parentPartId: masterNodeTreeOccurrenceCardKey(model, parent),
      childPartId: masterNodeTreeOccurrenceCardKey(model, child),
    })
    child = parent
  }
  return links
}

function drawsLinks(
  model: MasterNodeTreeModel,
  state: MasterNodeTreeProjectionState,
  links: readonly Pick<MasterNodeTreeCardEdge, 'parentPartId' | 'childPartId'>[],
  options: MasterNodeTreeProjectionOptions,
): boolean {
  const drawn = projectMasterNodeTree(model, state, options).edges
  return links.every(({ parentPartId, childPartId }) => drawn.some((edge) => (
    edge.parentPartId === parentPartId && edge.childPartId === childPartId
  )))
}

/** A projection state with a focused path's chain on it (01g). */
export type MasterNodeTreeRevealedState = MasterNodeTreeProjectionState & {
  chainChildPartIdsByParent: Readonly<Record<string, readonly string[]>>
}

/**
 * The parents on the way from the master to an occurrence, root first, each
 * with the child on the way, as card keys (01g "Show focused path"); null for
 * a place the model does not hold.
 */
export function masterNodeTreePathLinks(
  model: MasterNodeTreeModel,
  occurrencePath: string,
): Pick<MasterNodeTreeCardEdge, 'parentPartId' | 'childPartId'>[] | null {
  const links = occurrenceLinks(model, occurrencePath)
  return links ? [...links].reverse() : null
}

/**
 * "Show focused path" (01g, the linear reveal 6A-a and 6A-e on demand): every
 * parent from the master to the occurrence opens and narrows to the child on
 * the way, its other children behind its list node. It always narrows, even
 * where the way is already drawn, and focusing again replaces the chain. The
 * chain is visit state: it never touches the stored picks.
 */
export function revealMasterNodeTreeOccurrence(
  model: MasterNodeTreeModel,
  state: MasterNodeTreeProjectionState,
  occurrencePath: string,
): MasterNodeTreeRevealedState {
  const links = masterNodeTreePathLinks(model, occurrencePath)
  if (!links) return { ...state, chainChildPartIdsByParent: state.chainChildPartIdsByParent ?? {} }
  let next: MasterNodeTreeProjectionState = { ...state, scopePartId: null }
  const chain: Record<string, readonly string[]> = {}
  for (const { parentPartId, childPartId } of links) {
    chain[parentPartId] = [childPartId]
    next = expandMasterNodeTreePart(next, parentPartId)
  }
  return { ...next, chainChildPartIdsByParent: chain }
}

/**
 * Opens the way to an occurrence (01f step 1, 2A): each ancestor opens as a
 * blade or rail toggle would, with its usual children. Where the way down
 * runs through a child the parent does not show (past `childLimit` and not
 * among its stored picks), that child is added for this visit only: the
 * parent shows its usual children plus that one and its list node keeps the
 * rest. The extra is visit state, never the stored choice. A way already
 * drawn end to end leaves every parent as it is.
 */
export function openMasterNodeTreePath(
  model: MasterNodeTreeModel,
  state: MasterNodeTreeProjectionState,
  occurrencePath: string,
  options: MasterNodeTreeProjectionOptions = {},
): MasterNodeTreeProjectionState {
  const links = occurrenceLinks(model, occurrencePath)
  if (!links) return state
  let next: MasterNodeTreeProjectionState = { ...state, scopePartId: null }
  if (drawsLinks(model, next, links, options)) return next
  const childLimit = Math.max(1, options.childLimit ?? 5)
  const childrenByParent = childGroupsByParent(model)
  // Root first, so each parent opens in the order a hand would open them.
  for (const { parentPartId, childPartId } of [...links].reverse()) {
    next = expandMasterNodeTreePart(next, parentPartId)
    const childIds = (childrenByParent.get(parentPartId) ?? []).map(({ partId }) => partId)
    const shown = chosenChildPartIds(next, parentPartId, childIds.slice(0, childLimit))
    if (!shown.includes(childPartId)) {
      next = {
        ...next,
        extraChildPartIdsByParent: {
          ...next.extraChildPartIdsByParent,
          [parentPartId]: [
            ...(next.extraChildPartIdsByParent[parentPartId] ?? []),
            childPartId,
          ],
        },
      }
    }
  }
  return next
}

/**
 * A visit's extra children follow the selection (01f, Jimmy 3A): only the
 * ones on the selected place's way down (the place itself or a parent of it)
 * stay; the rest go, and with no place they all go. Returns the same state
 * when nothing changes.
 */
export function keepMasterNodeTreeExtraChildrenOnPath(
  model: MasterNodeTreeModel,
  state: MasterNodeTreeProjectionState,
  occurrencePath: string | null,
): MasterNodeTreeProjectionState {
  const parents = Object.keys(state.extraChildPartIdsByParent)
  if (parents.length === 0) return state
  const links = occurrencePath ? occurrenceLinks(model, occurrencePath) ?? [] : []
  const next: Record<string, readonly string[]> = {}
  let changed = false
  for (const parentPartId of parents) {
    const current = state.extraChildPartIdsByParent[parentPartId] ?? []
    const kept = current.filter((childPartId) => links.some((link) => (
      link.parentPartId === parentPartId && link.childPartId === childPartId
    )))
    if (kept.length !== current.length) changed = true
    if (kept.length > 0) next[parentPartId] = kept
  }
  return changed ? { ...state, extraChildPartIdsByParent: next } : state
}

export function projectMasterNodeTree(
  model: MasterNodeTreeModel,
  state: MasterNodeTreeProjectionState,
  options: MasterNodeTreeProjectionOptions = {},
): MasterNodeTreeProjection {
  const childLimit = Math.max(1, options.childLimit ?? 5)
  const scopeRoot = validScopeRoot(model, state)
  const visiblePartIds = new Set<string>()
  const edges: MasterNodeTreeCardEdge[] = []
  const listNodes: MasterNodeTreeProjection['listNodes'][number][] = []
  const childMenus: MasterNodeTreeProjection['childMenus'][number][] = []
  const traversed = new Set<string>()
  const childrenByParent = childGroupsByParent(model)

  function visit(partId: string) {
    visiblePartIds.add(partId)
    if (traversed.has(partId)) return
    traversed.add(partId)
    if (state.collapsedPartIds.includes(partId)) return

    const children = childrenByParent.get(partId) ?? []
    const explicitlyExpanded = state.expandedPartIds.includes(partId)
    if (partId !== scopeRoot && !explicitlyExpanded) return

    const defaultChildren = children.slice(0, childLimit)
    const overflowChildren = children.slice(childLimit)
    // A focused path's parent draws its chain alone, stored picks or not (01g).
    const chain = state.chainChildPartIdsByParent?.[partId]
    const chosenPartIdSet = new Set(chain ?? chosenChildPartIds(
      state, partId, defaultChildren.map(({ partId: childPartId }) => childPartId),
    ))
    const shown = [
      ...defaultChildren.filter(({ partId: childPartId }) => (
        chosenPartIdSet.has(childPartId)
      )),
      ...overflowChildren.filter(({ partId: childPartId }) => (
        chosenPartIdSet.has(childPartId)
      )),
    ]
    const shownPartIds = new Set(shown.map(({ partId: childPartId }) => childPartId))
    const hidden = children.filter(({ partId: childPartId }) => (
      !shownPartIds.has(childPartId)
    ))
    // Every open parent with children has the data of its "On the stage"
    // menu, which 01g's "Arrange child nodes" can open under the parent's
    // card. The list node itself is drawn only where the cap or a stored
    // choice keeps a child off the stage (less this visit's extra child):
    // exactly five children draw none, six or more always earn one, and
    // with every one of them ticked it reads "All N shown" (01f-follow
    // right-click ruling, 4 Oct 2026).
    if (children.length > 0) {
      const menu = {
        parentPartId: partId,
        childPartIds: children.map((child) => child.partId),
        hiddenPartIds: hidden.map((child) => child.partId),
        hiddenCount: hidden.length,
        selectedPartIds: shown.map(({ partId: childPartId }) => childPartId),
        open: state.expandedListPartIds.includes(partId),
      }
      childMenus.push(menu)
      if (children.length > childLimit || hidden.length > 0) listNodes.push(menu)
    }
    for (const child of shown) {
      edges.push(asEdge(partId, child))
      visit(child.partId)
    }
  }

  visit(scopeRoot)

  return {
    cards: masterNodeTreeCanvasCards(model).filter(
      (card) => visiblePartIds.has(masterNodeTreeCardKey(card)),
    ),
    edges,
    listNodes,
    childMenus,
  }
}
