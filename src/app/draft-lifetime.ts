import { useEffect } from 'react'

import { applyDfmDraftIdentity } from '@/features/dfm'
import { activateViewerIssueDraftIdentity } from '@/features/master-node-tree'
import { applyMarkupDraftIdentity } from '@/features/markup'
import type { AuthIdentityTransition } from '@/lib/auth-identity'

/**
 * Application composition only: fan a primitive identity fact into feature-
 * owned lifetime ports. No draft content or store escapes its feature.
 */
export function applyFeatureDraftIdentity(transition: AuthIdentityTransition): void {
  const { previousUserId, nextUserId } = transition
  applyDfmDraftIdentity(nextUserId)
  applyMarkupDraftIdentity(nextUserId)
  if (previousUserId && nextUserId === null) {
    activateViewerIssueDraftIdentity('', '')
  }
}

/** Keep viewer drafts scoped even while no project Workspace is mounted. */
export function useViewerIssueDraftIdentityLifetime(
  userId: string | null | undefined,
  organizationId: string | null | undefined,
): void {
  useEffect(() => {
    // AuthProvider owns the explicit signed-in -> signed-out transition above.
    // A nullish render here can also be initial or unresolved auth loading and
    // must not retire an established app-session draft map.
    if (userId) activateViewerIssueDraftIdentity(userId, organizationId ?? '')
  }, [organizationId, userId])
}
