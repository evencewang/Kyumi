import { useSearchParams } from 'react-router-dom'

import { AuthCard } from '@/features/auth'
import { EmailUnsubscribe } from '@/features/notifications'

/** Where an email's unsubscribe link lands: outside the guard and the shells, like sign in. */
export function EmailUnsubscribePage() {
  const [searchParams] = useSearchParams()
  return (
    <AuthCard title="Email settings">
      <EmailUnsubscribe token={searchParams.get('token')} />
    </AuthCard>
  )
}
