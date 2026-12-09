/**
 * The project draft's `extracted` record, read back as stored; nothing writes
 * it any more, and the sanitizer keeps an older draft's retired keys out.
 */

export interface ExtractedPartDetails {
  partName?: string
  revision?: string
  material?: string
  process?: string
  surfaceFinish?: string
  environmentalConditions?: string
  tolerances?: string
  purpose?: string
  notes?: string
  rawText?: string
  metadataExtraction?: {
    status?: 'pending' | 'succeeded' | 'partial' | 'failed'
    sourceDraftFileId?: string
    sourceFileName?: string
    partNameStatus?: 'pending' | 'extracted' | 'missing' | 'failed'
    partNameReason?: string
    errorMessage?: string
    modelName?: string
    promptVersion?: string
  }
}

export function sanitizeExtractedPartDetails(raw: unknown): ExtractedPartDetails {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}

  const sanitized = { ...(raw as Record<string, unknown>) }
  delete sanitized.partNumber
  delete sanitized.part_number
  if (
    sanitized.metadataExtraction
    && typeof sanitized.metadataExtraction === 'object'
    && !Array.isArray(sanitized.metadataExtraction)
  ) {
    const metadataExtraction = {
      ...(sanitized.metadataExtraction as Record<string, unknown>),
    }
    delete metadataExtraction.partNumberStatus
    delete metadataExtraction.partNumberReason
    sanitized.metadataExtraction = metadataExtraction
  }
  return sanitized as ExtractedPartDetails
}
