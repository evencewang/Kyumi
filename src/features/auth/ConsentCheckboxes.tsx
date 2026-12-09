import { useState } from 'react'

import { FieldAlertGlyph, KyumiCheckbox } from '@/components/ui/kyumi-forms'

import { LegalLink } from './LegalLink'
import { CONSENT_ERRORS, type SignupConsent } from './lib/legal'
import { FOOTER_DOCUMENTS, LEGAL_DOCUMENTS, type LegalDocumentKey } from './lib/legal-documents'
import './auth-card.css'

/**
 * The sign-up consents: agreeing to the terms is required (the caller holds
 * Create account until it is), product emails are not. Both start unchecked.
 * The agreements open in a dialog, never leaving the page.
 */
export function ConsentCheckboxes({
  consent,
  onChange,
  onOpenDocument,
  disabled = false,
}: {
  consent: SignupConsent
  onChange: (next: SignupConsent) => void
  onOpenDocument: (document: LegalDocumentKey) => void
  disabled?: boolean
}) {
  // A ticked-then-cleared required box says what it is for.
  const [touched, setTouched] = useState(false)

  return (
    <fieldset className="k-auth-consent" disabled={disabled}>
      <legend className="k-auth-consent__legend">Consent</legend>
      <KyumiCheckbox
        checked={consent.agreedToLegal}
        required
        label={(
          <>
            I agree to the <LegalLink document="terms" onOpen={onOpenDocument}>Terms</LegalLink>,{' '}
            <LegalLink document="privacy" onOpen={onOpenDocument} /> and{' '}
            <LegalLink document="nda" onOpen={onOpenDocument} />
            <span aria-hidden="true" className="k-auth-consent__required">*</span>
          </>
        )}
        onCheckedChange={(checked) => {
          setTouched(true)
          onChange({ ...consent, agreedToLegal: checked })
        }}
      />
      <KyumiCheckbox
        checked={consent.marketingEmailOptIn}
        label="Send me product updates"
        onCheckedChange={(checked) => onChange({ ...consent, marketingEmailOptIn: checked })}
      />
      {touched && !consent.agreedToLegal ? (
        <p className="k-field__message k-field__message--error" role="alert">
          <FieldAlertGlyph />
          <span>{CONSENT_ERRORS.agreedToLegal}</span>
        </p>
      ) : null}
    </fieldset>
  )
}

/** The agreements, under the sign-up card. */
export function LegalFooter({ onOpenDocument }: { onOpenDocument: (document: LegalDocumentKey) => void }) {
  return (
    <nav aria-label="Legal" className="k-auth-legal">
      {FOOTER_DOCUMENTS.map((key) => (
        <LegalLink document={key} key={key} onOpen={onOpenDocument}>
          {LEGAL_DOCUMENTS[key].short}
        </LegalLink>
      ))}
    </nav>
  )
}
