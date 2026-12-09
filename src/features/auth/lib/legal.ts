/**
 * What sign-up asks consent to. The version is stored with the account as the
 * record of which document text was accepted; the server stamps the time. The
 * documents themselves live in `legal-documents.ts`.
 */
export const LEGAL_VERSION = '2026-10-15'

export interface SignupConsent {
  /** Terms of Service, Privacy Policy and Mutual NDA. Required. */
  agreedToLegal: boolean
  /** Product emails. Optional. */
  marketingEmailOptIn: boolean
}

export const NO_CONSENT: SignupConsent = {
  agreedToLegal: false,
  marketingEmailOptIn: false,
}

export const CONSENT_ERRORS = {
  agreedToLegal: 'Accept the terms to continue.',
} as const

export function consentComplete(consent: SignupConsent): boolean {
  return consent.agreedToLegal
}

/** What sign-up stores on the new account; no client-side timestamp. */
export function signupConsentMetadata(consent: SignupConsent) {
  return {
    terms_version: LEGAL_VERSION,
    privacy_version: LEGAL_VERSION,
    mutual_nda_version: LEGAL_VERSION,
    marketing_email_opt_in: consent.marketingEmailOptIn,
  }
}
