export { AuthCard } from './AuthCard'
export { ConsentCheckboxes, LegalFooter } from './ConsentCheckboxes'
export { useLegalDialog } from './LegalDialog'
export { EmailLinkRequest } from './EmailLinkRequest'
export { NewPasswordFields } from './NewPasswordFields'
export { PasswordField } from './PasswordField'
export { saveMyNameRuntime } from './profile-runtime-client'
export { useEmailVerification } from './use-email-verification'
export { useFieldLines } from '@/hooks/use-field-lines'
export {
  ACCOUNT_SETUP_COMPLETE,
  ACCOUNT_SETUP_PENDING,
  isAccountSetupPending,
  newPasswordProblem,
  newPasswordProblems,
} from './lib/account-setup'
export { emailProblem, signInFailureLine } from './lib/sign-in-lines'
export {
  DEFAULT_NEXT_PATH,
  afterEmailVerification,
  emailLinkRedirect,
  readEmailLinkType,
  safeNextPath,
  type EmailLinkType,
} from './lib/auth-redirect'
export {
  LEGAL_VERSION,
  NO_CONSENT,
  consentComplete,
  signupConsentMetadata,
  type SignupConsent,
} from './lib/legal'

export { createEmailVerificationFlow, type EmailVerificationFlow } from './lib/email-verification-flow'
