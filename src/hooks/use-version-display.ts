// Project-scoped display map for the version-identity contract: which version-tree node
// identifies each file save. One RPC call, cached per project, invalidated with every version
// graph mutation and by realtime events on the version tables (see use-realtime.ts).
import { useQuery, type QueryClient } from '@tanstack/react-query'
import type { VersionDisplayMap, VersionNodeIdentity } from '@/features/_shared'
import { fetchProjectVersionDisplay } from '@/features/version-tree'

export const versionDisplayKey = (projectId: string) => ['version-display', projectId] as const

export function useVersionDisplayMap(projectId: string | undefined) {
  return useQuery({
    queryKey: versionDisplayKey(projectId ?? ''),
    enabled: !!projectId,
    queryFn: async (): Promise<VersionDisplayMap> => {
      const data = await fetchProjectVersionDisplay(projectId!)
      const map = new Map<string, VersionNodeIdentity>()
      for (const row of data ?? []) {
        map.set(row.file_version_id, {
          nodeId: row.node_id,
          label: row.label,
          nodeType: row.node_type,
          nodeStatus: row.node_status,
        })
      }
      return map
    },
  })
}

export function invalidateVersionDisplay(queryClient: QueryClient, projectId?: string) {
  queryClient.invalidateQueries({
    queryKey: projectId ? versionDisplayKey(projectId) : ['version-display'],
  })
}
