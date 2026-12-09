import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  AuthCard,
  ConsentCheckboxes,
  EmailLinkRequest,
  LegalFooter,
  NO_CONSENT,
  consentComplete,
  emailLinkRedirect,
  signupConsentMetadata,
  useLegalDialog,
  useEmailVerification,
} from '@/features/auth'
import { useAuth } from '@/hooks/use-auth'
import { selfHostedAnonKey } from '@/lib/self-hosted-runtime'

/**
 * Sign-up asks for an email and the legal consents, and sends a one-time
 * link; the name and password come on the setup step the link leads to.
 * Sign-in asks for no consent.
 */
export function SignUp() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, isLoading, sendEmailLink } = useAuth()
  const redirectTo = (location.state as { redirectTo?: string } | null)?.redirectTo ?? '/projects'
  const [consent, setConsent] = useState(NO_CONSENT)
  const legal = useLegalDialog()
  const { verifying, verifyCode } = useEmailVerification(redirectTo)
  const hostedTerms = !selfHostedAnonKey

  // A visitor already signed in goes on; held while an emailed code signs in.
  useEffect(() => {
    if (user && !verifying) navigate(redirectTo, { replace: true })
  }, [navigate, redirectTo, user, verifying])

  return (
    <AuthCard after={hostedTerms ? <LegalFooter onOpenDocument={legal.open} /> : undefined} title="Create account">
      <EmailLinkRequest
        beforeSubmit={hostedTerms ? <ConsentCheckboxes
          consent={consent}
          disabled={isLoading || verifying}
          onChange={setConsent}
          onOpenDocument={legal.open}
        /> : undefined}
        disabled={isLoading || verifying}
        send={(address) => sendEmailLink(address, {
          createUser: true,
          redirectTo: emailLinkRedirect(redirectTo),
          metadata: hostedTerms ? signupConsentMetadata(consent) : undefined,
        })}
        submitHeld={hostedTerms && !consentComplete(consent)}
        submitLabel="Email me a sign-up link"
        verifyCode={verifyCode('email')}
      />
      <p className="k-auth-card__switch">
        Have an account?
        <KyumiButton
          onClick={() => navigate('/login', { state: { redirectTo } })}
          type="button"
          variant="ghost"
        >
          Sign in
        </KyumiButton>
      </p>
      {hostedTerms && legal.dialog}
    </AuthCard>
  )
}
