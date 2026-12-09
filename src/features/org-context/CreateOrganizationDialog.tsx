import { useEffect, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiField } from '@/components/ui/kyumi-forms'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import { cleanOrganizationName, organizationNameProblem, organizationNameRefusal } from './lib/organization-name'
import type { OrganizationMembership } from './types'
import { useOrganization } from './use-organization'

function message(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The organization could not be created.'
}

/**
 * Create organization, from the account menu: a person who already belongs to
 * an organisation names another one and becomes its owner. The new
 * organisation is the active one by the time `onCreated` runs.
 */
export function CreateOrganizationDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void
  onCreated: (organization: OrganizationMembership) => void
}) {
  const { bootstrapOrganization } = useOrganization()
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  // A retry of the same name is the same command: the server answers the
  // organisation the first attempt made rather than making a second.
  const operation = useRef<{ name: string; id: string } | null>(null)
  // Each press claims the dialog before anything awaits, so a second press in
  // the same task finds it taken.
  const running = useRef(false)
  const field = useRef<HTMLInputElement>(null)

  // A refused name sends the person back to the field, which the create held
  // disabled (and so unfocused) while it ran.
  useEffect(() => {
    if (nameError && !creating) field.current?.focus()
  }, [creating, nameError])

  const create = async () => {
    if (running.current) return
    const cleaned = cleanOrganizationName(name)
    const problem = organizationNameProblem(cleaned)
    if (problem) {
      setNameError(problem)
      return
    }
    running.current = true
    if (operation.current?.name !== cleaned) operation.current = { name: cleaned, id: crypto.randomUUID() }
    setError(null)
    setCreating(true)
    try {
      onCreated(await bootstrapOrganization({ name: cleaned, operationId: operation.current.id }))
    } catch (cause) {
      // A name another organization has, or one the server refuses, belongs
      // on the field; anything else is the line under it.
      const refusal = organizationNameRefusal(cause)
      if (refusal) setNameError(refusal)
      else setError(message(cause))
      setCreating(false)
      running.current = false
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !running.current) onClose() }}>
      <KyumiMntDialogContent className="k-mnt-compact-dialog" showCloseButton={false}>
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">Create organization</DialogTitle>
          <DialogDescription className="sr-only">
            You become the owner of the new organization and switch to it.
          </DialogDescription>
        </DialogHeader>
        <form
          className="k-mnt-compact-dialog__body"
          id="create-organization-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void create()
          }}
        >
          <KyumiField
            autoFocus
            disabled={creating}
            error={nameError ?? undefined}
            label="Organization name"
            onChange={(event) => {
              setName(event.target.value)
              setNameError(null)
              setError(null)
            }}
            ref={field}
            value={name}
          />
          {error ? (
            <p className="k-mnt-compact-dialog__error" role="alert">
              <AlertTriangle aria-hidden="true" />
              {error}
            </p>
          ) : null}
        </form>
        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton disabled={creating} onClick={onClose} type="button" variant="ghost">
            Cancel
          </KyumiButton>
          <KyumiButton disabled={creating} form="create-organization-form" type="submit" variant="primary">
            {creating ? 'Creating…' : 'Create organization'}
          </KyumiButton>
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}
