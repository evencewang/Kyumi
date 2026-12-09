/**
 * The six canonical Related classifications (#64); the wire enum is
 * lowercase. Shared (03c-1) so every window that lists related files speaks
 * the same kind words.
 */
export type RelatedFileClassification =
  | 'analysis'
  | 'test'
  | 'datasheet'
  | 'photo'
  | 'document'
  | 'others'

const RELATED_CLASSIFICATION_LABELS: Readonly<Record<RelatedFileClassification, string>> = Object.freeze({
  analysis: 'Analysis',
  test: 'Test',
  datasheet: 'Datasheet',
  photo: 'Photo',
  document: 'Document',
  others: 'Other',
})

/** The canonical display label for one Related classification (#64). */
export function relatedClassificationLabel(value: RelatedFileClassification): string {
  return RELATED_CLASSIFICATION_LABELS[value]
}
