import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { FieldAlertGlyph, KyumiField } from '@/components/ui/kyumi-forms'
import { AuthCard, useFieldLines } from '@/features/auth'
import {
  cleanOrganizationName,
  organizationNameProblem,
  organizationNameRefusal,
  useOrganization,
} from '@/features/org-context'
import { useAuth } from '@/hooks/use-auth'

function message(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The organization could not be created.'
}

/**
 * The organisation step (R299): a signed-in account with no organisation
 * names one before any app page. No Skip; Sign out is the only other way.
 */
export function OrganizationSetup() {
  const navigate = useNavigate()
  const { signOut } = useAuth()
  const { bootstrapOrganization, rereadAccount } = useOrganization()
  const [name, setName] = useState('')
  const [refused, setRefused] = useState<{ name: string; message: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [phase, setPhase] = useState<'idle' | 'creating' | 'signing-out'>('idle')
  // A retry of the same name is the same command, so a create whose answer
  // was lost is replayed rather than made twice.
  const operation = useRef<{ name: string; id: string } | null>(null)
  // Each press claims the card before anything awaits, so a second press in
  // the same task finds it taken; the phase draws the held buttons.
  const running = useRef(false)
  const busy = phase !== 'idle'
  const field = useRef<HTMLInputElement>(null)

  const cleaned = cleanOrganizationName(name)
  const localProblem = organizationNameProblem(cleaned)
  const nameProblem = localProblem ?? (refused?.name === name ? refused.message : null)
  const lines = useFieldLines(
    {
      name: nameProblem,
    },
    { name: !cleaned },
  )

  // A refused name sends the person back to the field, which the create held
  // disabled (and so unfocused) while it ran.
  useEffect(() => {
    if (refused && !busy) field.current?.focus()
  }, [busy, refused])

  const create = async (form: HTMLFormElement) => {
    if (running.current) return
    if (lines.showAll(form)) return
    running.current = true
    if (operation.current?.name !== cleaned) operation.current = { name: cleaned, id: crypto.randomUUID() }
    setError(null)
    setPhase('creating')
    try {
      await bootstrapOrganization({ name: cleaned, operationId: operation.current.id })
      navigate('/projects', { replace: true })
    } catch (cause) {
      // A refused or lost create may have made the organisation after all
      // (another tab, an answer lost on the way): the account says so before
      // any line shows. If it has one, the guard carries the person on to
      // /projects and the card stays held until then.
      const organisations = await rereadAccount()
      if (organisations && organisations.length > 0) return
      const refusal = organizationNameRefusal(cause)
      if (refusal) {
        setRefused({ name, message: refusal })
        lines.show('name')
      } else {
        setError(message(cause))
      }
      setPhase('idle')
      running.current = false
    }
  }

  const leave = async () => {
    if (running.current) return
    running.current = true
    setError(null)
    setPhase('signing-out')
    try {
      await signOut()
    } catch {
      setError('Could not sign out. Try again.')
      setPhase('idle')
      running.current = false
    }
  }

  return (
    <AuthCard title="Name your organization">
      <form
        className="k-mnt-compact-dialog__body"
        id="organization-setup-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void create(event.currentTarget)
        }}
      >
        <KyumiField
          autoFocus
          disabled={busy}
          error={lines.line('name') ?? undefined}
          label="Organization name"
          onBlur={lines.leave('name')}
          onChange={(event) => {
            setName(event.target.value)
            setRefused(null)
            setError(null)
          }}
          ref={field}
          value={name}
        />
        {error ? (
          <p className="k-field__message k-field__message--error" role="alert">
            <FieldAlertGlyph />
            <span>{error}</span>
          </p>
        ) : null}
      </form>
      <footer className="k-mnt-compact-dialog__footer">
        <KyumiButton disabled={busy} onClick={() => void leave()} type="button" variant="ghost">
          {phase === 'signing-out' ? 'Signing out…' : 'Sign out'}
        </KyumiButton>
        <KyumiButton disabled={busy} form="organization-setup-form" type="submit" variant="primary">
          {phase === 'creating' ? 'Creating…' : 'Create organization'}
        </KyumiButton>
      </footer>
    </AuthCard>
  )
}
