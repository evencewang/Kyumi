import { useQuery } from '@tanstack/react-query'

import { assertAuthIdentityUnchanged, captureAuthIdentity } from '@/lib/auth-identity'
import { ActivityRuntimeError, fetchActivityRuntime } from './activity-runtime-client'
import type { ActivityRow } from './types'

export function useProjectActivity(projectId: string | undefined) {
  return useQuery({
    queryKey: ['activity', 'project', projectId],
    queryFn: async ({ signal }): Promise<ActivityRow[]> => {
      const identity = captureAuthIdentity()
      try {
        const rows = await fetchActivityRuntime({ projectId, signal })
        assertAuthIdentityUnchanged(identity)
        return rows
      } catch (error) {
        assertAuthIdentityUnchanged(identity)
        // The legacy RLS read became an empty list when project visibility was
        // revoked. Preserve that behavior and replace any previously cached
        // rows instead of leaving authorized audit data visible behind a 404.
        if (error instanceof ActivityRuntimeError
          && (error.status === 403 || error.status === 404)) return []
        throw error
      }
    },
    enabled: !!projectId,
  })
}

export function useAllActivity() {
  return useQuery({
    queryKey: ['activity', 'all'],
    queryFn: async ({ signal }): Promise<ActivityRow[]> => {
      const identity = captureAuthIdentity()
      const rows = await fetchActivityRuntime({ signal })
      assertAuthIdentityUnchanged(identity)
      return rows
    },
  })
}
