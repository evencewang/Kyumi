import { useRef, useState } from 'react'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { ENTER_KEYCAP, FieldAlertGlyph, KyumiFieldSlot, pressPrimaryOnEnter } from '@/components/ui/kyumi-forms'
import { KyumiDialog, KyumiDialogContent, KyumiDialogDescription, KyumiDialogTitle } from '@/components/ui/kyumi-overlays'
import { useFieldLines } from '@/hooks/use-field-lines'
import { useUpdateProject } from '@/hooks/use-projects'

import type { ProjectCatalogItemWire } from './project-catalog-runtime-client'
import type { ProjectViewProject } from './project-view-model'
import { ProjectViewProjectGlyph } from './project-view-row'

function normalized(value: string) {
  return value.trim().toLocaleLowerCase()
}

function hasCode(error: { code?: string }, code: string) {
  return typeof error.code === 'string' && error.code.toLocaleUpperCase() === code
}

export function ProjectPropertiesDialog({
  allProjects,
  onClose,
  onReadLatest,
  onSaved,
  project,
}: {
  allProjects: readonly ProjectViewProject[]
  onClose: () => void
  onReadLatest: () => Promise<Pick<ProjectCatalogItemWire, 'updated_at'>>
  onSaved: (result: { name: string; updatedAt: string }) => void
  project: ProjectCatalogItemWire
}) {
  const [name, setName] = useState(project.name ?? '')
  const [number, setNumber] = useState(project.project_number ?? '')
  const [description, setDescription] = useState(project.description ?? '')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(project.updated_at)
  const savePendingRef = useRef(false)
  const update = useUpdateProject()
  const editable = project.current_user_permissions?.includes('project.update') ?? false
  const pending = saving || update.isPending
  // [17 stand-in] refuse name collisions against the full active and archived browser catalog · replace with server PROJECT_NAME_CONFLICT on project PATCH
  const conflictingNameProject = allProjects.find((candidate) => (
    candidate.id !== project.id && normalized(candidate.name) === normalized(name)
  ))
  const conflictingNumberProject = allProjects.find((candidate) => (
    candidate.id !== project.id && normalized(candidate.number ?? '') === normalized(number)
  ))
  const nameConflict = name.trim().length > 0 && Boolean(conflictingNameProject)
  const numberConflict = number.trim().length > 0 && Boolean(conflictingNumberProject)
  // The lines show as the field family's G4A: a taken name on leaving the
  // field or on Save, an empty name only on Save; each goes the moment its
  // field is valid. A number another project holds is an amber warning on
  // leaving the field (or on Save) that never blocks.
  const lines = useFieldLines(
    {
      name: !name.trim()
        ? 'A name is needed.'
        : nameConflict
          ? `A project called “${name.trim()}” already exists.`
          : null,
    },
    { name: !name.trim() },
  )
  const warnings = useFieldLines({
    number: numberConflict ? `${number.trim()} is already the number of ${conflictingNumberProject?.name}.` : null,
  })
  const nameLine = lines.line('name')
  const numberLine = warnings.line('number')

  const save = async (form: HTMLFormElement) => {
    if (savePendingRef.current) return
    if (numberConflict) warnings.show('number')
    // Save shows every problem and focuses the first.
    if (lines.showAll(form)) {
      setError(null)
      return
    }
    savePendingRef.current = true
    setSaving(true)
    setError(null)
    const nextName = name.trim()

    const nameChanged = nextName !== (project.name ?? '').trim()
    const numberChanged = number.trim() !== (project.project_number ?? '').trim()
    const descriptionChanged = description.trim() !== (project.description ?? '').trim()
    const changed = nameChanged || numberChanged || descriptionChanged
    try {
      let savedUpdatedAt = expectedUpdatedAt
      if (changed) {
        const result = await update.mutateAsync({
          projectId: project.id,
          name: nextName,
          projectNumber: number.trim() || null,
          description: description.trim() || null,
          expectedUpdatedAt,
        })
        savedUpdatedAt = result.updated_at
        setExpectedUpdatedAt(result.updated_at)
      }
      onSaved({ name: nextName, updatedAt: savedUpdatedAt })
      onClose()
    } catch (cause) {
      const detail = cause instanceof Error && cause.message ? cause.message : 'The request failed.'
      const runtimeError = cause as { code?: string; status?: number }
      const nameTaken = hasCode(runtimeError, 'PROJECT_NAME_CONFLICT')
      const stale = hasCode(runtimeError, 'PROJECT_VERSION_CONFLICT')
      if (nameTaken) {
        setError(detail)
      } else if (stale || runtimeError.status === 409) {
        try {
          const latest = await onReadLatest()
          setExpectedUpdatedAt(latest.updated_at)
          setError('This project changed while Properties was open. Your draft is preserved; review it and choose Save again.')
        } catch (readError) {
          setError(readError instanceof Error && readError.message ? readError.message : 'The latest project version could not be read.')
        }
      } else {
        setError(detail)
      }
    } finally {
      savePendingRef.current = false
      setSaving(false)
    }
  }

  // Enter in a single-line field presses Save; Cmd or Ctrl with Enter does
  // from any control, the description included (EKB).
  const onFormKeyDown = pressPrimaryOnEnter<HTMLFormElement>((event) => {
    if (editable && !pending) void save(event.currentTarget)
  })

  return (
    <KyumiDialog open onOpenChange={(open) => { if (!open && !pending) onClose() }}>
      <KyumiDialogContent className="k-mnt-v1-9 k-project-properties-dialog" forceBackdrop initialFocus={false} overlayClassName="k-project-sheet-overlay">
        <header className="k-project-dialog-heading">
          <ProjectViewProjectGlyph />
          <KyumiDialogTitle>Project properties</KyumiDialogTitle>
        </header>
        <KyumiDialogDescription className="sr-only">Edit project identity.</KyumiDialogDescription>
        <form
          className="k-project-sheet-form"
          onKeyDown={onFormKeyDown}
          onSubmit={(event) => { event.preventDefault(); void save(event.currentTarget) }}
        >
          <div className="k-field">
            <label className="k-field__label" htmlFor="project-properties-name">Name</label>
            <input
              aria-describedby={nameLine ? 'project-properties-name-line' : undefined}
              aria-invalid={nameLine ? true : undefined}
              aria-required="true"
              autoComplete="off"
              className="k-input"
              disabled={!editable || pending}
              id="project-properties-name"
              maxLength={200}
              onBlur={lines.leave('name')}
              onChange={(event) => { setName(event.target.value); setError(null) }}
              value={name}
            />
            <KyumiFieldSlot error={nameLine} id="project-properties-name-line" />
          </div>
          <div className="k-field">
            <label className="k-field__label" htmlFor="project-properties-number">Project number</label>
            <input
              aria-describedby={numberLine ? 'project-properties-number-line' : undefined}
              autoComplete="off"
              className="k-input"
              data-warn={numberLine ? '' : undefined}
              disabled={!editable || pending}
              id="project-properties-number"
              maxLength={100}
              onBlur={warnings.leave('number')}
              onChange={(event) => setNumber(event.target.value)}
              value={number}
            />
            <KyumiFieldSlot error={numberLine} id="project-properties-number-line" tone="warning" />
          </div>
          <div className="k-field">
            <label className="k-field__label" htmlFor="project-properties-description">
              Description <span className="k-field__optional">(optional)</span>
            </label>
            <textarea
              className="k-input"
              disabled={!editable || pending}
              id="project-properties-description"
              maxLength={2_000}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="What this project is for"
              rows={3}
              value={description}
            />
          </div>
          {error ? (
            <p className="k-field__message k-field__message--error" role="alert">
              <FieldAlertGlyph />
              <span>{error}</span>
            </p>
          ) : null}
          <footer className="k-project-sheet-actions">
            <KyumiButton disabled={pending} onClick={onClose} type="button" variant="ghost">Cancel</KyumiButton>
            {editable ? (
              // Save ends with the Enter key (EKB).
              <KyumiButton aria-keyshortcuts="Enter" disabled={pending} type="submit" variant="primary">
                <span>Save</span>
                <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
              </KyumiButton>
            ) : null}
          </footer>
        </form>
      </KyumiDialogContent>
    </KyumiDialog>
  )
}
