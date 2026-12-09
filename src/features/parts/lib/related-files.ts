import type { NodeRelatedClassification } from '../node-runtime-client'

/**
 * A related file's kind on the wire (R336): the command's own six, in the order
 * the side card's related upload lists them. The last one is spoken "Other" and
 * written `others`; `relatedClassificationLabel` from the side card speaks them
 * all, and nothing here repeats it.
 */
export type RelatedClassification = NodeRelatedClassification

export const RELATED_CLASSIFICATIONS: readonly RelatedClassification[] = [
  'analysis', 'test', 'datasheet', 'photo', 'document', 'others',
]

/** The kind a row starts on until someone names another. */
export const DEFAULT_RELATED_CLASSIFICATION: RelatedClassification = 'others'

/** Two files are the same choice when the name, the size and the stamp match. */
export function isSameChosenFile(
  left: { name: string; size: number; lastModified: number },
  right: { name: string; size: number; lastModified: number },
): boolean {
  return left.name === right.name
    && left.size === right.size
    && left.lastModified === right.lastModified
}
