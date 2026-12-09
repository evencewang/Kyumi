import { useRef, useState, type FormEvent } from 'react'
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  AuthCard,
  NewPasswordFields,
  newPasswordProblems,
  safeNextPath,
  useFieldLines,
} from '@/features/auth'
import { useAuth } from '@/hooks/use-auth'

/** Where a verified reset link leads: signed in, choosing a new password. */
export function ResetPassword() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))
  const { user, isLoading, updatePassword } = useAuth()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  // Supabase's refusal of a password, until that password is changed.
  const [refused, setRefused] = useState<{ password: string; message: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const running = useRef(false)
  const local = newPasswordProblems(password, confirmation)
  const lines = useFieldLines(
    {
      password: local.password ?? (refused?.password === password ? refused.message : null),
      confirmation: local.confirmation,
    },
    { password: !password, confirmation: !confirmation },
  )

  if (isLoading) return null
  if (!user) return <Navigate replace state={{ redirectTo: next }} to="/login" />

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (running.current) return
    if (lines.showAll(event.currentTarget)) return

    running.current = true
    setSaving(true)
    const { error: refusal } = await updatePassword(password)
    if (refusal) {
      setRefused({ password, message: refusal.message })
      lines.show('password')
      setSaving(false)
      running.current = false
      return
    }
    toast.success('Password updated.')
    navigate(next, { replace: true })
  }

  return (
    <AuthCard subtitle={user.email} title="Set a new password">
      <form className="k-mnt-compact-dialog__body" noValidate onSubmit={save}>
        <NewPasswordFields
          confirmation={confirmation}
          confirmationError={lines.line('confirmation')}
          disabled={saving}
          onConfirmationBlur={lines.leave('confirmation')}
          onConfirmationChange={setConfirmation}
          onPasswordBlur={lines.leave('password')}
          onPasswordChange={setPassword}
          passwordError={lines.line('password')}
          password={password}
        />
        <KyumiButton disabled={saving} type="submit" variant="primary">
          {saving ? 'Saving…' : 'Save password'}
        </KyumiButton>
      </form>
    </AuthCard>
  )
}
