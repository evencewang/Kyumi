import { useRef, useState, type FormEvent } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { FieldAlertGlyph, KyumiField } from '@/components/ui/kyumi-forms'
import {
  AuthCard,
  NewPasswordFields,
  isAccountSetupPending,
  newPasswordProblems,
  safeNextPath,
  saveMyNameRuntime,
  useFieldLines,
} from '@/features/auth'
import { useAuth } from '@/hooks/use-auth'

// The profile command's bound on the name (`max_length=200`), in characters.
const NAME_LIMIT = 200

function message(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'Your account could not be saved.'
}

/**
 * The step an emailed sign-up link leads to: the person's name and first
 * password, then `next` (the organisation step for an account with none).
 */
export function AccountSetup() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))
  const { user, isLoading, updatePassword, signOut } = useAuth()
  const [fullName, setFullName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  // Supabase's refusal of a password, until that password is changed.
  const [refused, setRefused] = useState<{ password: string; message: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [phase, setPhase] = useState<'idle' | 'saving' | 'signing-out'>('idle')
  const running = useRef(false)
  const busy = phase !== 'idle'
  const name = fullName.trim()
  const passwords = newPasswordProblems(password, confirmation)
  const lines = useFieldLines(
    {
      name: !name
        ? 'Enter your name.'
        : [...name].length > NAME_LIMIT ? `Use ${NAME_LIMIT} characters or fewer.` : null,
      password: passwords.password ?? (refused?.password === password ? refused.message : null),
      confirmation: passwords.confirmation,
    },
    { name: !name, password: !password, confirmation: !confirmation },
  )

  if (isLoading) return null
  if (!user) return <Navigate replace state={{ redirectTo: next }} to="/login" />
  // An account already set up has nothing to do here; a save in flight
  // navigates itself.
  if (!isAccountSetupPending(user) && phase === 'idle') return <Navigate replace to={next} />

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (running.current) return
    if (lines.showAll(event.currentTarget)) return

    running.current = true
    setError(null)
    setPhase('saving')
    try {
      // The name first: a refused password leaves the account pending, and
      // the next press saves the same name again.
      await saveMyNameRuntime(name)
      await queryClient.invalidateQueries({ queryKey: ['profile'] })
      const { error: refusal } = await updatePassword(password, { completeSetup: true })
      if (refusal) {
        setRefused({ password, message: refusal.message })
        lines.show('password')
        setPhase('idle')
        running.current = false
        return
      }
      navigate(next, { replace: true })
    } catch (cause) {
      setError(message(cause))
      setPhase('idle')
      running.current = false
    }
  }

  const leave = async () => {
    if (running.current) return
    running.current = true
    setPhase('signing-out')
    try {
      await signOut()
      navigate('/login', { replace: true })
    } catch (cause) {
      setError(message(cause))
      setPhase('idle')
      running.current = false
    }
  }

  return (
    <AuthCard subtitle={user.email} title="Finish setting up your account">
      <form className="k-mnt-compact-dialog__body" noValidate onSubmit={save}>
        <KyumiField
          autoComplete="name"
          disabled={busy}
          error={lines.line('name') ?? undefined}
          id="fullName"
          label="Full name"
          onBlur={lines.leave('name')}
          onChange={(event) => setFullName(event.target.value)}
          value={fullName}
        />
        <NewPasswordFields
          confirmation={confirmation}
          confirmationError={lines.line('confirmation')}
          disabled={busy}
          onConfirmationBlur={lines.leave('confirmation')}
          onConfirmationChange={setConfirmation}
          onPasswordBlur={lines.leave('password')}
          onPasswordChange={setPassword}
          passwordError={lines.line('password')}
          password={password}
        />
        {error ? (
          <p className="k-field__message k-field__message--error" role="alert">
            <FieldAlertGlyph />
            <span>{error}</span>
          </p>
        ) : null}
        <KyumiButton disabled={busy} type="submit" variant="primary">
          {phase === 'saving' ? 'Saving…' : 'Save and continue'}
        </KyumiButton>
        <KyumiButton disabled={busy} onClick={() => void leave()} type="button" variant="ghost">
          {phase === 'signing-out' ? 'Signing out…' : 'Sign out'}
        </KyumiButton>
      </form>
    </AuthCard>
  )
}
