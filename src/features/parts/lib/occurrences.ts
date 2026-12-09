// Compatibility surface: Product Structure occurrence semantics live in the
// shared workspace kernel so Parts and Master Node Tree cannot diverge.
export {
  ROOT_OCCURRENCE_KEY,
  occurrenceRowKey,
  occurrenceRows,
  parseOccurrencePath,
  serializeOccurrencePath,
} from '@/features/_shared'
export type {
  OccurrenceProjectionError,
  OccurrenceProjectionErrorCode,
  OccurrenceRow,
  StructureDraftState,
  StructureReadDefinition,
  StructureReadInput,
  StructureReadUsage,
  StructureRevisionFiles,
} from '@/features/_shared'
