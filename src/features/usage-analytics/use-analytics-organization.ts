import { useEffect } from 'react'

import { setAnalyticsOrganization } from '@/lib/analytics'

/** The tab's active organization for analytics: its events carry it and the group gets its name.
 * The page passes the values in, so this slice imports no other feature. */
export function useAnalyticsOrganization(id: string | null, name: string | null | undefined): void {
  useEffect(() => {
    setAnalyticsOrganization(id, name)
  }, [id, name])
}
