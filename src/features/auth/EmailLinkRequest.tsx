import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { FieldAlertGlyph, KyumiField } from '@/components/ui/kyumi-forms'

import { useFieldLines } from '@/hooks/use-field-lines'
import { emailProblem } from './lib/sign-in-lines'
import './auth-card.css'

// Supabase refuses a second email to the same address inside this window
// (`auth.email.max_frequency`), so the button waits it out.
const RESEND_AFTER_SECONDS = 60
const CODE_LENGTH = 6

interface EmailLinkRequestProps {
  submitLabel: string
  /** Sends the link; an error is shown under the form. */
  send: (email: string) => Promise<{ error: Error | null }>
  /** Verifies the code from the same email, for mail opened on another device. */
  verifyCode?: (email: string, code: string) => Promise<{ error: Error | null }>
  /** Sign-in and reset mail only an existing account, and say so. */
  accountsOnly?: boolean
  initialEmail?: string
  disabled?: boolean
  /** Drawn between the email field and the button (sign-up's consents). */
  beforeSubmit?: ReactNode
  /** Holds the button without a line of its own; the caller says why in `beforeSubmit`. */
  submitHeld?: boolean
}

/**
 * Email in, then "check your inbox": the one form behind sign-up, sign-in by
 * link, forgot password and an expired link. Sent reads the same whether or
 * not the address has an account.
 */
export function EmailLinkRequest({
  submitLabel,
  send,
  verifyCode,
  accountsOnly = false,
  initialEmail = '',
  disabled = false,
  beforeSubmit,
  submitHeld = false,
}: EmailLinkRequestProps) {
  const [email, setEmail] = useState(initialEmail)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [code, setCode] = useState('')
  // A refused send: under Email on the form, under the buttons once sent.
  const [error, setError] = useState<string | null>(null)
  const [codeError, setCodeError] = useState<string | null>(null)
  const [phase, setPhase] = useState<'idle' | 'sending' | 'verifying'>('idle')
  const [resendIn, setResendIn] = useState(0)
  // Each press claims the form before anything awaits, so a second press in
  // the same task finds it taken; the phase draws the held buttons.
  const running = useRef(false)
  const busy = disabled || phase !== 'idle'
  // A previous send failure must not make a valid address fail validation on retry.
  const lines = useFieldLines(
    { email: emailProblem(email) },
    { email: !email.trim() },
  )

  useEffect(() => {
    if (resendIn <= 0) return
    const timer = window.setTimeout(() => setResendIn((seconds) => seconds - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [resendIn])

  const requestLink = async (address: string) => {
    if (running.current) return
    running.current = true
    setError(null)
    setPhase('sending')
    try {
      const { error: sendError } = await send(address)
      if (sendError) {
        setError(sendError.message || 'Could not send the email. Please try again.')
        return
      }
      setSentTo(address)
      setCode('')
      setResendIn(RESEND_AFTER_SECONDS)
    } catch (sendError) {
      setError(sendError instanceof Error && sendError.message
        ? sendError.message
        : 'Could not send the email. Please try again.')
    } finally {
      running.current = false
      setPhase('idle')
    }
  }

  const submitEmail = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (lines.showAll(event.currentTarget)) return
    void requestLink(email.trim())
  }

  const submitCode = async (event: FormEvent) => {
    event.preventDefault()
    if (!sentTo || !verifyCode || running.current) return
    running.current = true
    setError(null)
    setCodeError(null)
    setPhase('verifying')
    const { error: verifyError } = await verifyCode(sentTo, code)
    // A verified code navigates away; only a refusal hands the form back.
    if (verifyError) {
      setCodeError('That code is wrong or has expired.')
      running.current = false
      setPhase('idle')
    }
  }

  if (sentTo === null) {
    return (
      // noValidate: the field family's lines speak, not the browser's bubbles.
      <form className="k-mnt-compact-dialog__body" noValidate onSubmit={submitEmail}>
        <KyumiField
          autoComplete="email"
          disabled={busy}
          error={lines.line('email') ?? error ?? undefined}
          id="email"
          label="Email"
          onBlur={lines.leave('email')}
          onChange={(event) => {
            setEmail(event.target.value)
            setError(null)
          }}
          type="email"
          value={email}
        />
        {beforeSubmit}
        <KyumiButton disabled={busy || submitHeld} type="submit" variant="primary">
          {phase === 'sending' ? 'Sending…' : submitLabel}
        </KyumiButton>
      </form>
    )
  }

  return (
    <div className="k-mnt-compact-dialog__body">
      <p className="k-auth-status" role="status">
        {accountsOnly
          ? <>Check your inbox. If <strong>{sentTo}</strong> has an account, we sent it a link.</>
          : <>Check your inbox. We sent a link to <strong>{sentTo}</strong>.</>}
        {' '}It works once and expires in 15 minutes.
      </p>
      {verifyCode ? (
        <form className="k-auth-code" onSubmit={submitCode}>
          <KyumiField
            autoComplete="one-time-code"
            disabled={busy}
            error={codeError ?? undefined}
            id="email-code"
            inputMode="numeric"
            label="Or enter the 6-digit code"
            maxLength={CODE_LENGTH}
            onChange={(event) => {
              setCode(event.target.value.replace(/\D/g, ''))
              setCodeError(null)
            }}
            value={code}
          />
          <KyumiButton disabled={busy || code.length !== CODE_LENGTH} type="submit" variant="primary">
            {phase === 'verifying' ? 'Checking…' : 'Continue'}
          </KyumiButton>
        </form>
      ) : null}
      {error ? (
        <p className="k-field__message k-field__message--error" role="alert">
          <FieldAlertGlyph />
          <span>{error}</span>
        </p>
      ) : null}
      <KyumiButton disabled={busy || resendIn > 0} onClick={() => void requestLink(sentTo)} type="button">
        {resendIn > 0 ? `Send another link in ${resendIn} s` : 'Send another link'}
      </KyumiButton>
      <KyumiButton
        disabled={busy}
        onClick={() => {
          setSentTo(null)
          setError(null)
          setCodeError(null)
        }}
        type="button"
        variant="ghost"
      >
        Use a different email
      </KyumiButton>
    </div>
  )
}
