import type { FileRecord, FileVersion } from '@/types'

export interface TracingSurface {
  file: FileRecord
  version: FileVersion
}

export interface TracingSurfaces {
  /** The 3D model surface (file_type `cad`), or null when the project has none. */
  model: TracingSurface | null
  /** The 2D drawing surface (file_type `pdf` / `image`), or null when none. */
  drawing: TracingSurface | null
}

const DRAWING_TYPES: ReadonlyArray<FileRecord['file_type']> = ['pdf', 'image']

/** The latest version of a file (highest `version_number`), or null when it has none. */
export function latestVersionOf(file: FileRecord): FileVersion | null {
  const versions = file.versions ?? []
  if (versions.length === 0) return null
  return versions.reduce((latest, candidate) =>
    candidate.version_number > latest.version_number ? candidate : latest,
  )
}

/**
 * Resolve which file + version the EDT preview shows for each surface.
 *
 * Always the LATEST version (highest `version_number`), independent of any report
 * snapshot - the preview reflects the part's current state, not the version that was
 * captured when the report was generated (which was effectively always v1). Each
 * surface is the most recently created file of its type that has at least one
 * version. We sort by `created_at` explicitly so the result does not depend on the
 * caller's input ordering.
 */
export function resolveTracingSurfaces(files: readonly FileRecord[]): TracingSurfaces {
  const newestFirst = [...files].sort((a, b) => {
    const aTime = createdAtMs(a)
    const bTime = createdAtMs(b)
    if (bTime !== aTime) return bTime - aTime
    // Stable, deterministic tiebreak when timestamps are equal (or unparseable).
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return {
    model: pickSurface(newestFirst, (file) => file.file_type === 'cad'),
    drawing: pickSurface(newestFirst, (file) => DRAWING_TYPES.includes(file.file_type)),
  }
}

function createdAtMs(file: FileRecord): number {
  const parsed = Date.parse(file.created_at)
  return Number.isNaN(parsed) ? 0 : parsed
}

function pickSurface(
  newestFirst: readonly FileRecord[],
  match: (file: FileRecord) => boolean,
): TracingSurface | null {
  for (const file of newestFirst) {
    if (!match(file)) continue
    const version = latestVersionOf(file)
    if (version) return { file, version }
  }
  return null
}
