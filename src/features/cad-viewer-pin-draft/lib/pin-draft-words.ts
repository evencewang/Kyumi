/**
 * The New issue form's About for a pin placed in the lab viewer (card 5.3; 39 P1A, 31.9A, 17.2A). About is the file,
 * locked, and under it the target line: the part the pin sits on and what on it, in the lab's own words
 * (`pin-model.js` `cleanName`, `featureWord`; the pins board 1 cell A3 reads "15x5 (1 of 4), on a face"). The part is
 * "Part" when the model names none (17.2A: "Part" for the part a pin sits on; "component" only for product-tree nodes).
 */
import type { PinAnchor } from '@kyumi-ai/cad-engine'

/** The lab's IT1 feature words (`pin-model.js` FEATURE_WORDS): the kind of feature with its article, never a number. */
const FEATURE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  face: 'a face',
  edge: 'an edge',
  vertex: 'a vertex',
  centre: 'a centre point',
  cap: 'a cut surface',
  part: 'a part',
})

/** "a face", "an edge", ... or "a point" for anything else (`pin-model.js` featureWord). */
export function pinFeatureWord(anchor: Pick<PinAnchor, 'target'> | null | undefined): string {
  const target = anchor?.target ?? ''
  return Object.hasOwn(FEATURE_WORDS, target) ? FEATURE_WORDS[target]! : 'a point'
}

/** The part the pin sits on, as the lab named it at the click (the draft's `occurrenceLabel`), else "Part". */
export function pinPartName(anchor: Pick<PinAnchor, 'occurrenceLabel'> | null | undefined): string {
  const name = typeof anchor?.occurrenceLabel === 'string' ? anchor.occurrenceLabel.trim() : ''
  return name || 'Part'
}

/** About's target line: "{part}, on {a feature}" ("15x5 (1 of 4), on a face"). */
export function pinTargetLine(anchor: Pick<PinAnchor, 'occurrenceLabel' | 'target'> | null | undefined): string {
  return `${pinPartName(anchor)}, on ${pinFeatureWord(anchor)}`
}
