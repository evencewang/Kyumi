import { useSearchParams } from 'react-router-dom'

import { ApiSessionApproval } from '@/features/api-keys'
import { useOrganization } from '@/features/org-context'

/**
 * `/api-sessions/approve?org=…&code=…`: a program's API key asks its issuer to
 * approve one run (kyumi-app#128). `RouteGuard` brings a signed-out issuer back
 * here after the usual sign-in.
 */
export function ApiSessionApprovePage() {
  const [searchParams] = useSearchParams()
  const { memberships, activeOrganizationId, setActiveOrganizationId } = useOrganization()
  const organizationId = searchParams.get('org')
  const membership = memberships.find((item) => item.id === organizationId) ?? null

  return (
    <div className="min-h-screen bg-background font-sans">
      <main className="overflow-auto p-4 sm:p-6 lg:p-8">
        <div className="mx-auto max-w-xl">
          <ApiSessionApproval
            organizationId={organizationId}
            organizationName={membership?.name ?? null}
            userCode={searchParams.get('code')}
            isMember={membership !== null}
            activeOrganizationId={activeOrganizationId}
            onActivateOrganization={setActiveOrganizationId}
          />
        </div>
      </main>
    </div>
  )
}
