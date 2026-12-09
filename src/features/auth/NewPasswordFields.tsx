import { useId } from 'react'

import { FieldAlertGlyph, KyumiFieldSlot } from '@/components/ui/kyumi-forms'

import { PasswordField } from './PasswordField'
import { PASSWORD_MIN_LENGTH } from './lib/account-setup'

interface NewPasswordFieldsProps {
  password: string
  confirmation: string
  onPasswordChange: (value: string) => void
  onConfirmationChange: (value: string) => void
  /** Password's line: too weak, or Supabase's refusal. It takes the hint's slot. */
  passwordError?: string | null
  /** Confirm's line: a mismatch. */
  confirmationError?: string | null
  onPasswordBlur?: () => void
  onConfirmationBlur?: () => void
  disabled?: boolean
}

/** A new password and its confirmation, for account setup and reset. */
export function NewPasswordFields({
  password,
  confirmation,
  onPasswordChange,
  onConfirmationChange,
  passwordError,
  confirmationError,
  onPasswordBlur,
  onConfirmationBlur,
  disabled = false,
}: NewPasswordFieldsProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const passwordErrorId = `${id}-password-error`
  const confirmationErrorId = `${id}-confirmation-error`

  return (
    <>
      <div className="k-field">
        <label className="k-field__label" htmlFor={`${id}-password`}>Password</label>
        <PasswordField
          aria-describedby={passwordError ? passwordErrorId : hintId}
          aria-invalid={passwordError ? true : undefined}
          autoComplete="new-password"
          disabled={disabled}
          id={`${id}-password`}
          name="password"
          onBlur={onPasswordBlur}
          onChange={(event) => onPasswordChange(event.target.value)}
          required
          value={password}
        />
        <div className="k-field__slot is-open">
          <div aria-live="polite">
            {passwordError ? (
              <p className="k-field__message k-field__message--error" id={passwordErrorId}>
                <FieldAlertGlyph />
                <span>{passwordError}</span>
              </p>
            ) : null}
            <p className="k-field__message" hidden={Boolean(passwordError)} id={hintId}>
              At least {PASSWORD_MIN_LENGTH} characters, with letters and digits.
            </p>
          </div>
        </div>
      </div>
      <div className="k-field">
        <label className="k-field__label" htmlFor={`${id}-confirmation`}>Confirm password</label>
        <PasswordField
          aria-describedby={confirmationError ? confirmationErrorId : undefined}
          aria-invalid={confirmationError ? true : undefined}
          autoComplete="new-password"
          disabled={disabled}
          id={`${id}-confirmation`}
          name="password-confirmation"
          onBlur={onConfirmationBlur}
          onChange={(event) => onConfirmationChange(event.target.value)}
          required
          value={confirmation}
          visibilityLabel="confirm password"
        />
        <KyumiFieldSlot error={confirmationError} id={confirmationErrorId} />
      </div>
    </>
  )
}
