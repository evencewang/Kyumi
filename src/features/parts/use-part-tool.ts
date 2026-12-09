import { useQuery } from '@tanstack/react-query'
import {
  partTreeKey,
  projectPartsKey,
} from '@/features/_shared'

import {
  fetchPartRuntime,
  fetchProjectPartsRuntime,
} from './part-runtime-client'
import type {
  Part,
  PartSummary,
} from './types'

export function useProjectParts(
  projectId: string | undefined,
  active = true,
) {
  return useQuery({
    queryKey: projectPartsKey(projectId ?? ''),
    enabled: active && !!projectId,
    queryFn: ({ signal }): Promise<PartSummary[]> => (
      fetchProjectPartsRuntime(projectId!, signal)
    ),
  })
}

export function usePartTool(
  partId: string | undefined,
  options?: { active?: boolean },
) {
  const active = options?.active ?? true
  const partQuery = useQuery({
    queryKey: partTreeKey(partId ?? ''),
    enabled: active && !!partId,
    queryFn: ({ signal }): Promise<Part> => fetchPartRuntime(partId!, signal),
  })

  return {
    part: partQuery.data ?? null,
    status: partQuery.status,
    error: partQuery.error,
    refetch: partQuery.refetch,
  }
}

export type PartTool = ReturnType<typeof usePartTool>
