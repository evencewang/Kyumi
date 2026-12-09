import type {
  MasterNodeTreeModel,
  MasterNodeTreeOccurrence,
  MasterNodeTreeSelection,
} from '../../types'
import { clearMasterNodeTreeSelection } from '../../lib/selection'
import { masterNodeTreeOccurrenceChain } from './view-model'

export interface MasterNodeTreeOccurrenceRecoveryChoice {
  label: string
  occurrencePath: string
  pathLabel: string
}

export type MasterNodeTreeOccurrenceRouteResolution =
  | {
      status: 'ready'
      additiveOccurrencePath: string | null
      selection: MasterNodeTreeSelection
    }
  | {
      status: 'recovery'
      kind: 'ambiguous' | 'unavailable'
      choices: readonly MasterNodeTreeOccurrenceRecoveryChoice[]
      partName: string
      selection: MasterNodeTreeSelection
    }

function occurrenceChoices(
  model: MasterNodeTreeModel,
  partId: string,
  occurrences: readonly MasterNodeTreeOccurrence[],
): readonly MasterNodeTreeOccurrenceRecoveryChoice[] {
  const namesByPartId = new Map(model.cards.map(({ definition }) => (
    [definition.partId, definition.name]
  )))
  return occurrences.map((occurrence, index) => ({
    label: `${namesByPartId.get(partId) ?? 'Part'}, occurrence ${index + 1} of ${occurrences.length}`,
    occurrencePath: occurrence.occurrencePath,
    pathLabel: masterNodeTreeOccurrenceChain(model, occurrence.occurrencePath)
      .map(({ partId: ancestorPartId }) => namesByPartId.get(ancestorPartId))
      .filter((name): name is string => Boolean(name))
      .join(' / '),
  }))
}

export function resolveMasterNodeTreeOccurrenceRoute(input: {
  definitionSelectionPartId?: string | null
  model: MasterNodeTreeModel
  requestedSelection: MasterNodeTreeSelection
  /**
   * A way back from the part's viewer (01f, Jimmy 1A): a place that is gone while the part stands falls back to the
   * part's first place in tree order, with no recovery. The address is then rewritten to that place.
   */
  fallBackToFirstPlace?: boolean
}): MasterNodeTreeOccurrenceRouteResolution {
  const { definitionSelectionPartId, fallBackToFirstPlace = false, model, requestedSelection } = input
  const { occurrencePath, partId } = requestedSelection
  if (!partId) {
    return {
      status: 'ready',
      additiveOccurrencePath: null,
      selection: clearMasterNodeTreeSelection(),
    }
  }

  const card = model.cards.find(({ definition }) => definition.partId === partId)
  const choices = card
    ? occurrenceChoices(model, partId, card.occurrences)
    : []
  if (occurrencePath) {
    const exactOccurrence = card?.occurrences.find((occurrence) => (
      occurrence.occurrencePath === occurrencePath
    ))
    if (exactOccurrence) {
      return {
        status: 'ready',
        additiveOccurrencePath: null,
        selection: { partId, occurrencePath },
      }
    }
    if (card && fallBackToFirstPlace) {
      const firstOccurrencePath = card.occurrences[0]?.occurrencePath ?? null
      return {
        status: 'ready',
        additiveOccurrencePath: firstOccurrencePath,
        selection: { partId, occurrencePath: firstOccurrencePath },
      }
    }
    return {
      status: 'recovery',
      kind: 'unavailable',
      choices,
      partName: card?.definition.name ?? 'Selected Part',
      selection: clearMasterNodeTreeSelection(),
    }
  }

  if (!card) {
    return {
      status: 'recovery',
      kind: 'unavailable',
      choices: [],
      partName: 'Selected Part',
      selection: clearMasterNodeTreeSelection(),
    }
  }
  if (definitionSelectionPartId === partId || card.occurrences.length === 0) {
    return {
      status: 'ready',
      additiveOccurrencePath: null,
      selection: { partId, occurrencePath: null },
    }
  }
  if (card.occurrences.length === 1) {
    const onlyOccurrencePath = card.occurrences[0]!.occurrencePath
    return {
      status: 'ready',
      additiveOccurrencePath: onlyOccurrencePath,
      selection: { partId, occurrencePath: onlyOccurrencePath },
    }
  }
  return {
    status: 'recovery',
    kind: 'ambiguous',
    choices,
    partName: card.definition.name,
    selection: clearMasterNodeTreeSelection(),
  }
}
