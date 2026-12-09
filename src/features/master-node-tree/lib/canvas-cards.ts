import type {
  MasterNodeTreeCard,
  MasterNodeTreeModel,
  MasterNodeTreeOccurrence,
} from '../types'

/** The canvas's key for a card: its own, else its part id. */
export function masterNodeTreeCardKey(card: MasterNodeTreeCard): string {
  return card.canvasKey ?? card.definition.partId
}

/** What the canvas draws (see `MasterNodeTreeModel.canvasCards`). */
export function masterNodeTreeCanvasCards(
  model: Pick<MasterNodeTreeModel, 'cards' | 'canvasCards'>,
): readonly MasterNodeTreeCard[] {
  return model.canvasCards ?? model.cards
}

/** The canvas key of the card an occurrence is drawn on. */
export function masterNodeTreeOccurrenceCardKey(
  model: Pick<MasterNodeTreeModel, 'canvasKeyByOccurrencePath'>,
  occurrence: Pick<MasterNodeTreeOccurrence, 'occurrencePath' | 'partId'>,
): string {
  return model.canvasKeyByOccurrencePath?.[occurrence.occurrencePath] ?? occurrence.partId
}
