import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'

import { useFiles } from '@/hooks/use-files'
import { modelStructureQueryOptions } from './use-model-structure'
import type { ModelStructureExtractionStatus, CadVersionEntry } from './types'

/** The project's 3D (CAD) file versions for the assembly dropdown, oldest first —
 * the default selection is the first uploaded. Derived from the existing files
 * hook; deliberately a LIST so a future compare-two-versions selector is a second
 * selection over the same source, not a restructure. */
export function useProjectCadVersions(projectId: string | undefined) {
  const { data: files = [], isLoading } = useFiles(projectId)

  const versions = useMemo<CadVersionEntry[]>(() => {
    const entries: CadVersionEntry[] = []
    for (const file of files) {
      if (file.file_type !== 'cad') continue
      for (const version of file.versions ?? []) {
        entries.push({
          fileId: file.id,
          fileName: file.name,
          versionId: version.id,
          versionNumber: version.version_number,
          createdAt: version.created_at,
          changeSummary: version.change_summary ?? null,
        })
      }
    }
    entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    return entries
  }, [files])

  return { versions, isLoading }
}

/** Per-version extraction status for dropdown rows ('none' = never extracted).
 * Shares the exact ['model-structure', id] query (same key, same fetch) with useModelStructure,
 * so the selected version costs nothing extra and list rows never add polling. */
export function useCadVersionModelStructureStatuses(
  versions: CadVersionEntry[],
): Map<string, ModelStructureExtractionStatus | 'none'> {
  const queries = useQueries({
    queries: versions.map((entry) => modelStructureQueryOptions(entry.versionId)),
  })

  return useMemo(() => {
    const statuses = new Map<string, ModelStructureExtractionStatus | 'none'>()
    versions.forEach((entry, index) => {
      const data = queries[index]?.data
      statuses.set(entry.versionId, data ? data.status : 'none')
    })
    return statuses
  }, [versions, queries])
}
