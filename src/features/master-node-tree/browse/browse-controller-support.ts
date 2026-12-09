import { useEffect, useState } from 'react'

import {
  createMasterNodeTreeProjectionState,
  openMasterNodeTreePath,
} from '../lib/projection'
import { masterNodeTreeCardKey, masterNodeTreeOccurrenceCardKey } from '../lib/canvas-cards'
import type {
  MasterNodeTreeModel,
  MasterNodeTreeProjection,
  MasterNodeTreeProjectionState,
  MasterNodeTreeSelection,
} from '../types'
import { masterNodeTreeOccurrenceChain } from './lib/view-model'

export const MNT_NARROW_QUERY = '(max-width: 1279px)'
export const ROOT_OCCURRENCE_PATH = 'o1'
export const CHILD_LIMIT = 5
export const DEFAULT_VIEWPORT = { width: 1280, height: 720 } as const
export const LAYOUT_OPTIONS = {
  originX: 20,
  originY: 30,
  columnGap: 356,
  rowPitch: { two: 260, three: 190, many: 156 },
  cardWidth: 296,
  cardHeight: 121,
  listNodeWidth: 296,
  listNodeHeight: 44,
} as const
export const CAMERA_OPTIONS = {
  padding: 96,
  minScale: 0.25,
  maxScale: 1.1,
  minHandScale: 0.25,
  maxHandScale: 2,
} as const
/** The room a card followed onto the stage keeps from the stage's edges. */
export const REVEAL_MARGIN = 24
/** The side card laid over the stage below 1280px: `--k-w-side-card`, which a card followed there keeps clear of. */
export const SIDE_CARD_OVERLAY_WIDTH = 360
/** The buttons' step, and a mouse wheel notch's: 1.2× in or out (spec stage-camera). */
export const ZOOM_STEP = 1.2

function mediaMatches(query: string): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia(query).matches
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => mediaMatches(query))
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined
    }
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    media.addEventListener?.('change', update)
    return () => media.removeEventListener?.('change', update)
  }, [query])
  return matches
}

export function initialProjectionState(
  model: MasterNodeTreeModel,
  selection: MasterNodeTreeSelection,
): MasterNodeTreeProjectionState {
  const state = createMasterNodeTreeProjectionState()
  return selection.occurrencePath
    ? openMasterNodeTreePath(model, state, selection.occurrencePath, { childLimit: CHILD_LIMIT })
    : state
}

// An opened path opens each ancestor as a part, so every rail row of that part
// reads expanded (6A-d), exactly as the blade and the rail toggle mark it.
export function initialRailExpansion(
  model: MasterNodeTreeModel,
  selection: MasterNodeTreeSelection,
): readonly string[] {
  const expandedPartIds = new Set(
    masterNodeTreeOccurrenceChain(model, selection.occurrencePath)
      .slice(0, -1)
      .map(({ partId }) => partId),
  )
  return [...new Set([
    ROOT_OCCURRENCE_PATH,
    ...model.occurrences
      .filter(({ partId }) => expandedPartIds.has(partId))
      .map(({ occurrencePath }) => occurrencePath),
  ])]
}

/**
 * The drawn card that holds the selection (01f): the selected place's own card
 * while the stage draws it, else the part's card. Null with no selection or
 * while its card is not drawn: the outline goes on no other card (the 4E-b
 * carrier is gone; closing a branch moves the selection instead).
 */
export function masterNodeTreeSelectedCardKey(
  model: MasterNodeTreeModel,
  projection: MasterNodeTreeProjection,
  selection: MasterNodeTreeSelection,
): string | null {
  const { partId } = selection
  if (!partId) return null
  const drawn = new Set(projection.cards.map(masterNodeTreeCardKey))
  const ownKey = selection.occurrencePath
    ? masterNodeTreeOccurrenceCardKey(model, { occurrencePath: selection.occurrencePath, partId })
    : partId
  if (drawn.has(ownKey)) return ownKey
  return drawn.has(partId) ? partId : null
}

/**
 * Where a closed branch leaves the selection (01f, answer A): the selected
 * place while its card is still drawn, else the nearest place up its own chain
 * whose card the stage still draws (the branch that was closed). Null when the
 * selection has no place or nothing of its chain is drawn.
 */
export function masterNodeTreeNearestDrawnPlace(
  model: MasterNodeTreeModel,
  projection: MasterNodeTreeProjection,
  selection: MasterNodeTreeSelection,
): string | null {
  if (!selection.occurrencePath) return null
  const drawn = new Set(projection.cards.map(masterNodeTreeCardKey))
  const chain = masterNodeTreeOccurrenceChain(model, selection.occurrencePath)
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const occurrence = chain[index]!
    if (drawn.has(masterNodeTreeOccurrenceCardKey(model, occurrence))) {
      return occurrence.occurrencePath
    }
  }
  return null
}

/**
 * The place a card picked on the stage selects (01f): the selected place when
 * it is this card's, else the place the card is drawn for, read down its
 * drawn parent edges from the stage's top card (the scope's place, or the
 * master's). A card no edge draws takes its first place; an unplaced card has
 * none, and stays a definition pick.
 */
export function masterNodeTreeStagePlace(
  model: MasterNodeTreeModel,
  projection: MasterNodeTreeProjection,
  cardKey: string,
  {
    selectedOccurrencePath,
    scopeOccurrencePath,
  }: { selectedOccurrencePath: string | null, scopeOccurrencePath: string | null },
): string | null {
  const occurrenceByPath = new Map(
    model.occurrences.map((occurrence) => [occurrence.occurrencePath, occurrence]),
  )
  const keyOf = (occurrencePath: string) => {
    const occurrence = occurrenceByPath.get(occurrencePath)
    return occurrence ? masterNodeTreeOccurrenceCardKey(model, occurrence) : null
  }
  if (selectedOccurrencePath && keyOf(selectedOccurrencePath) === cardKey) {
    return selectedOccurrencePath
  }
  const edgeByChild = new Map(projection.edges.map((edge) => [edge.childPartId, edge]))
  const seen = new Set<string>()
  const placeOf = (key: string): string | null => {
    if (seen.has(key)) return null
    seen.add(key)
    const edge = edgeByChild.get(key)
    if (!edge) {
      if (scopeOccurrencePath && keyOf(scopeOccurrencePath) === key) return scopeOccurrencePath
      if (keyOf(ROOT_OCCURRENCE_PATH) === key) return ROOT_OCCURRENCE_PATH
      return model.occurrences.find((occurrence) => (
        masterNodeTreeOccurrenceCardKey(model, occurrence) === key
      ))?.occurrencePath ?? null
    }
    const parentPlace = placeOf(edge.parentPartId)
    return edge.occurrencePaths.find((occurrencePath) => (
      occurrenceByPath.get(occurrencePath)?.parentOccurrencePath === parentPlace
    )) ?? edge.occurrencePaths[0] ?? null
  }
  return placeOf(cardKey)
}
