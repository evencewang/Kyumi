import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  AuthCard,
  EmailLinkRequest,
  emailLinkRedirect,
  readEmailLinkType,
  safeNextPath,
  useEmailVerification,
} from '@/features/auth'
import { useAuth } from '@/hooks/use-auth'

/**
 * Where every emailed link lands. The one-time token is spent only on
 * Continue: mail scanners that open links ahead of the person must not use
 * it up.
 */
export function AuthConfirm() {
  const [params] = useSearchParams()
  const tokenHash = params.get('token_hash')
  const type = readEmailLinkType(params.get('type'))
  const next = safeNextPath(params.get('next'))
  const { sendEmailLink, sendPasswordReset } = useAuth()
  const { verifying, verifyLink, verifyCode } = useEmailVerification(next)
  const [expired, setExpired] = useState(!tokenHash || !type)
  const running = useRef(false)
  const recovery = type === 'recovery'

  const confirm = async () => {
    if (!tokenHash || !type || running.current) return
    running.current = true
    const { error } = await verifyLink(tokenHash, type)
    if (error) {
      setExpired(true)
      running.current = false
    }
  }

  if (expired) {
    return (
      <AuthCard
        subtitle="This link has expired or was already used. Request a new one."
        title="Link expired"
      >
        <EmailLinkRequest
          accountsOnly={recovery}
          send={(address) => (recovery
            ? sendPasswordReset(address, emailLinkRedirect(next))
            : sendEmailLink(address, { createUser: true, redirectTo: emailLinkRedirect(next) }))}
          submitLabel={recovery ? 'Email me a new reset link' : 'Email me a new link'}
          verifyCode={verifyCode(recovery ? 'recovery' : 'email')}
        />
      </AuthCard>
    )
  }

  return (
    <AuthCard
      subtitle={recovery ? 'Continue to choose a new password.' : 'Continue to finish signing in.'}
      title={recovery ? 'Reset your password' : 'Sign in to Kyumi'}
    >
      <div className="k-mnt-compact-dialog__body">
        <KyumiButton disabled={verifying} onClick={() => void confirm()} type="button" variant="primary">
          {verifying ? 'Signing in…' : 'Continue'}
        </KyumiButton>
      </div>
    </AuthCard>
  )
}
