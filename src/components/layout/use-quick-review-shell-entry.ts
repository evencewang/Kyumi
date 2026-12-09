import { useAuth } from '@/hooks/use-auth'
import { useOptionalOrganization } from '@/features/org-context'
import { useQuickReviewEntry } from '@/features/quick-review'

export function useQuickReviewShellEntry() {
  const { user } = useAuth()
  const organization = useOptionalOrganization()
  const organizationId = organization?.activeOrganization?.id
  return useQuickReviewEntry(user && organizationId ? { userId: user.id, organizationId } : null)
}
