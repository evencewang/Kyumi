import { useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  KyumiDialog,
  KyumiDialogContent,
  KyumiDialogTitle,
} from '@/components/ui/kyumi-overlays'
import { ENTER_KEYCAP, KyumiFieldSlot } from '@/components/ui/kyumi-forms'
import { KyumiIcon } from '@/design-system'
import {
  carriesFiles,
  FileRowGlyph,
  FilesZone,
  FilesZoneRelated,
  fileTypeForUpload,
  initialProjectFileType,
  INITIAL_PROJECT_FILE_ACCEPT,
  isProjectAssemblyFile,
  PROJECT_ASSEMBLY_FILE_ACCEPT,
  PROJECT_FILE_UPLOAD_TOO_LARGE_MESSAGE,
  useArrivalGlow,
  type FilesZoneRelatedRow,
  type FilesZoneSeat,
} from '@/features/_shared'
import {
  isProjectNameConflict,
  ProjectImportRuntimeError,
  projectCreationErrorCode,
  useProjectCreation,
} from '@/features/project-draft'
import {
  useClearDraft,
  usePrepareFreshProjectDraft,
  useRemoveDraftFile,
  useUploadDraftFile,
  type ProjectDraftFile,
} from '@/hooks/use-project-draft'

import type { ProjectCatalogIdentity } from './project-catalog-runtime-client'
import { ProjectViewProjectGlyph } from './project-view-row'
import type { ProjectViewGroup, ProjectViewProject } from './project-view-model'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

export interface ProjectCreationDialogProps {
  identity: ProjectCatalogIdentity
  projects: readonly ProjectViewProject[]
  /**
   * Reads the projects again. The list the wizard opened with predates a
   * create whose answer was lost, so the conflict that follows reads afresh.
   */
  readProjects?: () => Promise<readonly ProjectViewProject[]>
  group?: ProjectViewGroup
  /**
   * A new project left Importing, or was made with no model. `rootPartId` is
   * the master part of an imported model, so the page can open the model
   * itself; null when no model was imported (Add later, a drawing alone) and
   * for a project found after a create whose answer was lost.
   */
  onProjectReady: (project: { id: string; name: string; rootPartId: string | null }) => void | Promise<void>
  onClose: () => void
}

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

/** Identity, then the files, then the read-back (03h: "Model" renamed "Files", 7 Oct 2026). */
const STEPS = ['Identity', 'Files', 'Create'] as const

// The Identity step's lines (G4A). An empty name, assembly name or starting
// revision shows on Next only; a taken name or a revision that is not a whole
// number shows on leaving the field; a project number another project holds
// is a warning that never blocks.
type IdentityField = 'name' | 'number' | 'assembly' | 'revision'
const IDENTITY_FIELDS: readonly IdentityField[] = ['name', 'number', 'assembly', 'revision']
const NAME_EMPTY_LINE = 'Enter a project name'
const ASSEMBLY_EMPTY_LINE = 'Enter an assembly name'
/** 03h `picked.js` LINES (8 Oct, one line each). */
const REVISION_EMPTY_LINE = 'Enter a revision'
const REVISION_NOT_NUMBER_LINE = 'Use a whole number'
const nameTakenLine = (projectName: string) => `A project called “${projectName}” already exists`
const numberHeldLine = (projectNumber: string, projectName: string) => `${projectNumber} is already the number of ${projectName}`

/** The number a project's master is born at unless someone sets another (R334, as New part). */
const STARTING_REVISION = 1

/** 03h `picked.js` revOk: a whole number from 1 to 9999, else null. */
function startingRevisionOf(typed: string): number | null {
  const value = typed.trim()
  if (!/^\d{1,4}$/.test(value)) return null
  const number = Number(value)
  return number >= 1 ? number : null
}

/** The Create read-back with no file (03h `picked.js` NO_FILES). */
const NO_FILES_LINE = 'No files yet, added later'
/** The server refuses related files alone (03g spec 2.9); the Files step says so (8 Oct 1A). */
const RELATED_ALONE_LINE = 'Add a model or drawing to go with related files.'
/** The zone holds one of each kind, in New part's words (R338). */
const ONE_OF_EACH_LINE = 'One model and one drawing at most.'
const UPLOAD_FAILED_LINE = 'Upload failed. Nothing was created.'
const DRAFT_CHANGED_LINE = 'The current draft changed. Review it before starting a new project.'
/** A pick the zone does not take, in New part's words. */
const zoneTypeLine = (fileName: string) => `${fileName}: use PDF, PNG, JPG, STEP, or STP.`
const notStepLine = (fileName: string) => `${fileName} is not a STEP file.`

type FileKind = 'model' | 'drawing' | 'related'

/** One file the Files step holds: it goes up into the project draft at once. */
interface ProjectFileRow {
  key: string
  kind: FileKind
  file: File
  status: 'queued' | 'uploading' | 'accepted' | 'failed'
  progress: number | null
  draftFile: ProjectDraftFile | null
  error: string | null
}

/** The half of the zone a file takes by its type: a STEP is the model, a PDF or an image the drawing. */
function zoneKindFor(file: File): Exclude<FileKind, 'related'> | null {
  if (isProjectAssemblyFile(file)) return 'model'
  const type = initialProjectFileType(file)
  return type === 'pdf' || type === 'image' ? 'drawing' : null
}

/** The tag a row wears, or what its upload is doing while it runs (as New part). */
function rowMeta(row: ProjectFileRow): string {
  if (row.status === 'queued') return 'Saving…'
  if (row.status === 'uploading') return row.progress === null ? 'Saving…' : `${row.progress}%`
  return row.kind
}

function sameChosenFile(left: File, right: File) {
  return left.name === right.name && left.size === right.size && left.lastModified === right.lastModified
}

/**
 * New project (R66, R137 to R140, R265, R286, R292; 03h): Identity with the
 * starting revision beside the assembly name, Files with the model, the
 * drawing and related files on the create windows' shared zone (03c-1), and
 * Create, which waits for the import. The window stays fixed in place.
 */
export function ProjectCreationDialog({
  group,
  identity,
  onClose,
  onProjectReady,
  projects,
  readProjects,
}: ProjectCreationDialogProps) {
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [number, setNumber] = useState('')
  // The master's name: the project name until typed over (R138, R265).
  const [typedAssemblyName, setTypedAssemblyName] = useState<string | null>(null)
  const [revisionText, setRevisionText] = useState(String(STARTING_REVISION))
  const [addLater, setAddLater] = useState(false)
  const [importFileName, setImportFileName] = useState<string | null>(null)
  const [replacing, setReplacing] = useState(false)
  // What a send after a failed import is doing, for the busy line (R83).
  const [sending, setSending] = useState<'replace' | 'add-later' | null>(null)
  const [discarding, setDiscarding] = useState(false)
  // A create whose answer never came may have made the project (principle 13).
  const uncertainCreate = useRef(false)
  // The model went with the create (or a replacement): the page may open it.
  const modelSent = useRef(false)
  const [rows, setRows] = useState<readonly ProjectFileRow[]>([])
  // Rows taken off before their upload ran or finished.
  const removedRows = useRef(new Set<string>())
  // One upload at a time into the one project draft, as before.
  const uploadQueue = useRef<Promise<void>>(Promise.resolve())
  const rowSeq = useRef(0)
  // The latest zone pick's refusal: a type it does not take, or a second of a kind.
  const [zoneLine, setZoneLine] = useState<string | null>(null)
  // Files over the zone (or its waiting row), or over the related tile.
  const [zoneDragging, setZoneDragging] = useState(false)
  const [relatedOpen, setRelatedOpen] = useState(false)
  const dragDepth = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [nameConflict, setNameConflict] = useState<string | null>(null)
  const [discardOpen, setDiscardOpen] = useState(false)
  // The Identity lines on show (G4A): set when a field is left invalid or on
  // Next, dropped the moment the field is valid again.
  const [shown, setShown] = useState<ReadonlySet<IdentityField>>(() => new Set())
  const nameRef = useRef<HTMLInputElement>(null)
  const numberRef = useRef<HTMLInputElement>(null)
  const assemblyRef = useRef<HTMLInputElement>(null)
  const revisionRef = useRef<HTMLInputElement>(null)
  const freshDraftReady = useRef(false)
  const replaceInputRef = useRef<HTMLInputElement>(null)

  const prepareFreshDraft = usePrepareFreshProjectDraft()
  const uploadDraftFile = useUploadDraftFile()
  const removeDraftFile = useRemoveDraftFile()
  const clearDraft = useClearDraft()
  const projectCreation = useProjectCreation({
    onReady: (project) => {
      // Leaving deletes nothing from here on, so a discard question that was
      // open has nothing left to ask.
      setDiscardOpen(false)
      void onProjectReady({
        id: project.id,
        name: name.trim(),
        // No model imported (Add later, a drawing alone): the page opens the project itself.
        rootPartId: modelSent.current ? project.rootPartId : null,
      })
    },
  })
  const projectPhase = projectCreation.phase.kind
  const assemblyName = typedAssemblyName ?? name
  const startingRevision = startingRevisionOf(revisionText)
  // The head's REV follows the field, the last good value while it is not one.
  const lastRevision = useRef(STARTING_REVISION)
  if (startingRevision !== null) lastRevision.current = startingRevision
  const duplicateNumber = Boolean(number.trim()) && projects.find((project) => (
    project.number?.trim().toLocaleLowerCase() === number.trim().toLocaleLowerCase()
  ))
  const dirty = Boolean(
    name || number || typedAssemblyName || rows.length > 0 || addLater
    || revisionText !== String(STARTING_REVISION),
  )
  // Once Create is pressed the wizard waits for the import (R140), and stays
  // busy until the page has opened the project.
  const creationBusy = projectPhase === 'creating' || projectPhase === 'importing'
    || projectPhase === 'sending' || projectPhase === 'ready' || replacing
  // Cancel stays live wherever a project exists and is not yet open (R83).
  const cancellable = projectPhase === 'importing' || projectPhase === 'sending' || replacing
  const uploading = rows.some((row) => row.status === 'queued' || row.status === 'uploading')
  const busy = creationBusy || uploading
  const identityReady = Boolean(name.trim()) && !nameConflict && Boolean(assemblyName.trim())
    && startingRevision !== null
  // Files: a model or a drawing in, every row up; or no file and Add later.
  const hasPrimary = rows.some((row) => row.kind !== 'related' && row.status === 'accepted')
  const relatedAlone = rows.length > 0 && rows.every((row) => row.kind === 'related')
  const filesReady = rows.length === 0
    ? addLater
    : hasPrimary && rows.every((row) => row.status === 'accepted')

  // A name another project holds, read from the list the wizard has; the
  // server still judges it on Create.
  const nameKey = name.trim().toLocaleLowerCase()
  const nameHolder = nameKey
    ? projects.find((project) => project.name.trim().toLocaleLowerCase() === nameKey)
    : undefined
  const problems: Partial<Record<IdentityField, string>> = {}
  if (!name.trim()) problems.name = NAME_EMPTY_LINE
  else if (nameConflict) problems.name = nameTakenLine(nameConflict)
  else if (nameHolder) problems.name = nameTakenLine(nameHolder.name.trim())
  if (duplicateNumber) problems.number = numberHeldLine(number.trim(), duplicateNumber.name)
  if (!assemblyName.trim()) problems.assembly = ASSEMBLY_EMPTY_LINE
  if (!revisionText.trim()) problems.revision = REVISION_EMPTY_LINE
  else if (startingRevision === null) problems.revision = REVISION_NOT_NUMBER_LINE
  // A shown line goes the moment its field is valid; if it turns invalid again
  // while typed in, it waits until the field is left (G4A).
  const fixed = IDENTITY_FIELDS.filter((field) => shown.has(field) && !problems[field])
  if (fixed.length > 0) setShown(new Set([...shown].filter((field) => !fixed.includes(field))))
  const visibleLine = (field: IdentityField) => (shown.has(field) ? problems[field] ?? null : null)
  const showLines = (fields: readonly IdentityField[]) => {
    setShown((current) => new Set([...current, ...fields]))
  }
  // Leaving a field shows its new line; an empty name or revision waits for
  // Next, and the assembly name, which follows the name, is judged on Next only.
  const showOnLeave = (field: Exclude<IdentityField, 'assembly'>) => () => {
    if (!problems[field] || shown.has(field)) return
    if (field === 'name' && !name.trim()) return
    if (field === 'revision' && !revisionText.trim()) return
    showLines([field])
  }
  const fieldElement = (field: IdentityField) => ({
    name: nameRef.current,
    number: numberRef.current,
    assembly: assemblyRef.current,
    revision: revisionRef.current,
  })[field]

  const closeOrConfirm = () => {
    // A created project waits in the wizard for its import (R140); leaving
    // is Cancel, which deletes the importing project (R292).
    if (projectPhase !== 'idle') {
      if (cancellable || projectPhase === 'failed') setDiscardOpen(true)
      return
    }
    if (busy) return
    if (dirty) setDiscardOpen(true)
    // A server draft exists as soon as a file was chosen, so closing without
    // a dirty confirm still discards it (R23-24).
    else void discard()
  }

  const discard = async () => {
    setError(null)
    if (projectPhase !== 'idle') {
      setDiscarding(true)
      const deleted = await projectCreation.cancel()
      setDiscarding(false)
      setDiscardOpen(false)
      if (deleted) onClose()
      return
    }
    try {
      if (freshDraftReady.current) await clearDraft.mutateAsync()
      onClose()
    } catch (cause) {
      setError(message(cause, 'The draft could not be discarded.'))
      setDiscardOpen(false)
    }
  }

  /**
   * One file into the caller's project draft. The first one starts a fresh
   * draft: an existing server draft is an abandoned unsubmitted form, not a
   * saved one (R23-24), so it is discarded and the chosen file goes on.
   */
  const uploadToDraft = async (
    file: File,
    options: { anyType?: boolean; onProgress?: (percent: number | null) => void } = {},
  ): Promise<ProjectDraftFile> => {
    if (!freshDraftReady.current) {
      const preparation = await prepareFreshDraft.mutateAsync(undefined)
      const existing = preparation.existingDraft
      if (existing) {
        const discarded = await prepareFreshDraft.mutateAsync({
          discardExistingDraftId: existing.id,
        })
        if (discarded.existingDraft) throw new Error(DRAFT_CHANGED_LINE)
      }
      freshDraftReady.current = true
    }
    return uploadDraftFile.mutateAsync({
      file,
      onUploadProgress: ({ loadedBytes, totalBytes }) => {
        options.onProgress?.(totalBytes && totalBytes > 0
          ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
          : null)
      },
      ...(options.anyType ? { anyType: true } : {}),
    })
  }

  const updateRow = (key: string, patch: Partial<ProjectFileRow>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  const uploadLine = (cause: unknown, row: Pick<ProjectFileRow, 'file' | 'kind'>) => {
    const text = message(cause, UPLOAD_FAILED_LINE)
    if (text.includes('Unsupported file type')) {
      return row.kind === 'model' ? notStepLine(row.file.name) : zoneTypeLine(row.file.name)
    }
    return text === DRAFT_CHANGED_LINE || text === PROJECT_FILE_UPLOAD_TOO_LARGE_MESSAGE ? text : UPLOAD_FAILED_LINE
  }

  /** Each row goes up in turn; a row taken off before its turn never goes. */
  const queueUpload = (row: Pick<ProjectFileRow, 'key' | 'file' | 'kind'>) => {
    uploadQueue.current = uploadQueue.current.then(async () => {
      if (removedRows.current.has(row.key)) return
      updateRow(row.key, { status: 'uploading', progress: null, error: null })
      try {
        const draftFile = await uploadToDraft(row.file, {
          anyType: row.kind === 'related',
          onProgress: (progress) => updateRow(row.key, { progress }),
        })
        if (removedRows.current.has(row.key)) {
          void removeDraftFile.mutateAsync(draftFile).catch(() => undefined)
          return
        }
        updateRow(row.key, { status: 'accepted', progress: null, draftFile })
      } catch (cause) {
        updateRow(row.key, { status: 'failed', progress: null, error: uploadLine(cause, row) })
      }
    })
  }

  const addRows = (picked: readonly { file: File; kind: FileKind }[]) => {
    if (picked.length === 0) return
    const added = picked.map(({ file, kind }): ProjectFileRow => {
      rowSeq.current += 1
      return { key: `file-${rowSeq.current}`, kind, file, status: 'queued', progress: null, draftFile: null, error: null }
    })
    setAddLater(false)
    setError(null)
    setRows((current) => [...current, ...added])
    for (const row of added) queueUpload(row)
  }

  /**
   * A drop or a choice on the zone is taken in order (as New part): each file
   * that fits an empty half seats, and anything else (a second of a kind, a
   * type the zone does not take) is refused with one line, the seated ones
   * untouched. Only the latest pick's line shows.
   */
  const chooseFiles = (list: FileList | readonly File[] | null) => {
    const chosen = list ? Array.from(list) : []
    if (chosen.length === 0) return
    const taken = new Set<FileKind>(rows.filter((row) => row.kind !== 'related').map((row) => row.kind))
    const accepted: { file: File; kind: FileKind }[] = []
    let line: string | null = null
    for (const file of chosen) {
      const kind = zoneKindFor(file)
      if (!kind) {
        line = zoneTypeLine(file.name)
        continue
      }
      if (taken.has(kind)) {
        line = ONE_OF_EACH_LINE
        continue
      }
      taken.add(kind)
      accepted.push({ file, kind })
    }
    setZoneLine(line)
    addRows(accepted)
  }

  /** Related files take any type (R336); the same file chosen twice is ignored. */
  const addRelated = (list: FileList | readonly File[] | null) => {
    const chosen = list ? Array.from(list) : []
    const fresh = chosen.filter((file, index) => (
      !rows.some((row) => row.kind === 'related' && sameChosenFile(row.file, file))
      && chosen.findIndex((other) => sameChosenFile(other, file)) === index
    ))
    addRows(fresh.map((file) => ({ file, kind: 'related' as const })))
  }

  const removeRow = async (row: ProjectFileRow) => {
    setZoneLine(null)
    setError(null)
    if (row.status === 'accepted' && row.draftFile) {
      try {
        await removeDraftFile.mutateAsync(row.draftFile)
      } catch (cause) {
        setError(message(cause, 'The file could not be removed.'))
        return
      }
    }
    removedRows.current.add(row.key)
    setRows((current) => current.filter((entry) => entry.key !== row.key))
  }

  const retryRow = (row: ProjectFileRow) => {
    updateRow(row.key, { status: 'queued', error: null })
    queueUpload(row)
  }

  // The second door (R66, R137): no file now. It shows only while no file is
  // in (8 Oct 6A), so nothing kept is dropped.
  const chooseAddLater = () => {
    setZoneLine(null)
    setError(null)
    setAddLater(true)
    setStep(2)
  }

  /**
   * One create command (R286; 03g spec 2.9): the project exists at once with
   * its starting revision, the model, the drawing and the related files; with
   * a model it reads Importing until the STEP is processed and the wizard
   * waits for it.
   */
  const submitProject = async () => {
    const sent = addLater ? [] : rows.filter((row) => row.status === 'accepted' && row.draftFile)
    const wire = (row: ProjectFileRow) => ({ draftId: row.draftFile!.draft_id, draftFileId: row.draftFile!.id })
    const model = sent.find((row) => row.kind === 'model')
    const drawing = sent.find((row) => row.kind === 'drawing')
    const related = sent.filter((row) => row.kind === 'related')
    if (!addLater && !model && !drawing) return
    if (!identity.organizationId) {
      setError('Choose your organization before creating a project.')
      return
    }
    const revision = startingRevision ?? STARTING_REVISION
    setError(null)
    setNameConflict(null)
    setImportFileName(model ? model.file.name : null)
    modelSent.current = Boolean(model)
    try {
      await projectCreation.create({
        organizationId: identity.organizationId,
        name: name.trim(),
        projectNumber: number.trim() || null,
        assemblyName: assemblyName.trim(),
        initialFile: model ? wire(model) : null,
        // Each 03h key goes only when it says something, as the client sends it.
        ...(revision !== STARTING_REVISION ? { startingRevision: revision } : {}),
        ...(drawing ? { drawingFile: wire(drawing) } : {}),
        // A related file's kind is the server's default (03g spec 2.9).
        ...(related.length > 0
          ? { relatedFiles: related.map((row) => ({ ...wire(row), classification: 'others' as const })) }
          : {}),
      })
    } catch (cause) {
      if (isProjectNameConflict(cause)) {
        // After a create whose answer never came, the project holding the
        // name is most likely this one, already importing: open it.
        const key = name.trim().toLocaleLowerCase()
        const fresh = uncertainCreate.current && readProjects
          ? await readProjects().catch(() => projects)
          : projects
        const importing = uncertainCreate.current
          ? fresh.find((project) => project.status === 'creating' && project.name.trim().toLocaleLowerCase() === key)
          : undefined
        if (importing) {
          void onProjectReady({ id: importing.id, name: importing.name, rootPartId: null })
          return
        }
        setNameConflict(name.trim())
        showLines(['name'])
        setStep(0)
        return
      }
      if (cause instanceof ProjectImportRuntimeError && cause.certainty === 'uncertain') uncertainCreate.current = true
      // The server judges the model too (R139, contract §6); with the model
      // alone the refusal is the model's.
      if (projectCreationErrorCode(cause) === 'VALIDATION_ERROR' && model && !drawing && related.length === 0) {
        setError(notStepLine(model.file.name))
        return
      }
      setError(message(cause, 'The project could not be created.'))
    }
  }

  /** Replace file after a failed import: a fresh draft carries the new STEP. */
  const replaceImportFile = async (file: File) => {
    setReplacing(true)
    setSending('replace')
    setImportFileName(file.name)
    setError(null)
    // The create took the earlier draft file.
    freshDraftReady.current = false
    try {
      if (!isProjectAssemblyFile(file)) {
        setError(notStepLine(file.name))
        return
      }
      let uploaded: ProjectDraftFile
      try {
        uploaded = await uploadToDraft(file)
      } catch (cause) {
        const line = uploadLine(cause, { file, kind: 'model' })
        setError(line === UPLOAD_FAILED_LINE ? 'Upload failed.' : line)
        return
      }
      modelSent.current = true
      await projectCreation.importFile({ draftId: uploaded.draft_id, draftFileId: uploaded.id })
    } finally {
      setReplacing(false)
      setSending(null)
    }
  }

  /** Add later after a failed import: the project goes on with no model. */
  const addLaterAfterFailure = async () => {
    const failedFile = importFileName
    modelSent.current = false
    setSending('add-later')
    setImportFileName(null)
    const accepted = await projectCreation.importFile(null)
    if (!accepted) setImportFileName(failedFile)
    setSending(null)
  }

  const creationError = projectCreation.errorCode === 'VALIDATION_ERROR' && importFileName
    ? notStepLine(importFileName)
    : projectCreation.error
  const shownError = error ?? creationError

  // Identity: always live (G5A). Files: live once a model or a drawing is in,
  // or Add later is chosen. Create: live once everything holds.
  const forwardLive = !busy && (step === 0 || (step === 1 ? filesReady : identityReady && filesReady))

  const goTo = (next: number) => {
    dragDepth.current = 0
    setZoneDragging(false)
    setRelatedOpen(false)
    // A refused pick's line belongs to the pick that drew it, not the step.
    setZoneLine(null)
    setStep(next)
  }

  const forward = () => {
    if (!forwardLive || projectPhase === 'failed') return
    if (step === 0) {
      // Every problem on the step shows at once, and the first takes focus.
      // The number's warning never blocks.
      const bad = IDENTITY_FIELDS.filter((field) => field !== 'number' && problems[field])
      if (bad.length > 0) {
        showLines(bad)
        fieldElement(bad[0]!)?.focus()
        return
      }
      goTo(1)
      return
    }
    if (step === 1) {
      goTo(2)
      return
    }
    void submitProject()
  }

  // Enter in a single-line field presses the step's primary button; Cmd or
  // Ctrl with Enter does from any control. Enter on a button keeps its own
  // action.
  const onStepKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    const chord = event.metaKey || event.ctrlKey
    const inField = event.target instanceof HTMLInputElement && event.target.type !== 'file'
    if (!chord && !inField) return
    event.preventDefault()
    forward()
  }

  // A drop anywhere on the window (02a, 03f): on Files, over the related tile
  // it adds related files, anywhere else it seats the model or the drawing by
  // type; the other steps take none, and nothing opens in the tab. A drop
  // takes files while one uploads, as the zone's and the tile's buttons do:
  // rows go up one at a time in the upload queue, and a queued row already
  // holds its half, so a second of a kind is refused either way.
  const filesLive = step === 1 && !creationBusy && projectPhase === 'idle'
  const overTile = (event: DragEvent<HTMLElement>) => (
    event.target instanceof Element && Boolean(event.target.closest('.k-create-window__related-tile'))
  )
  const windowDrop = {
    onDragEnter: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragDepth.current += 1
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = filesLive ? 'copy' : 'none'
      if (!filesLive) return
      const tile = overTile(event)
      setRelatedOpen(tile)
      setZoneDragging(!tile)
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current > 0) return
      setRelatedOpen(false)
      setZoneDragging(false)
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragDepth.current = 0
      setRelatedOpen(false)
      setZoneDragging(false)
      if (!filesLive) return
      if (overTile(event)) addRelated(event.dataTransfer.files)
      else chooseFiles(event.dataTransfer.files)
    },
  }

  // Model first, then the drawing, on the shared zone (03c-1); every new row
  // glows a moment however it arrived.
  const seatRows = (['model', 'drawing'] as const).flatMap((kind) => rows.filter((row) => row.kind === kind))
  const relatedRows = rows.filter((row) => row.kind === 'related')
  const glowingSeats = useArrivalGlow(seatRows.map((row) => row.key))
  const glowingRelated = useArrivalGlow(relatedRows.map((row) => row.key))
  const rowBusy = (row: ProjectFileRow) => row.status === 'queued' || row.status === 'uploading'
  const zoneSeats: FilesZoneSeat[] = seatRows.map((row) => ({
    key: row.key,
    slot: row.kind === 'model' ? 'model' : 'drawing',
    name: row.file.name,
    fileType: fileTypeForUpload(row.file),
    meta: rowMeta(row),
    failure: row.status === 'failed'
      ? { line: row.error, retryLabel: 'Try again', onRetry: () => retryRow(row) }
      : null,
    glowing: glowingSeats.has(row.key),
    onRemove: rowBusy(row) ? null : () => { void removeRow(row) },
    removeDisabled: creationBusy,
  }))
  const zoneRelatedRows: FilesZoneRelatedRow[] = relatedRows.map((row) => ({
    key: row.key,
    name: row.file.name,
    fileType: fileTypeForUpload(row.file),
    meta: row.status === 'failed' ? null : rowMeta(row),
    failure: row.status === 'failed'
      ? { meta: 'failed', line: row.error, retryLabel: 'Try again', onRetry: () => retryRow(row) }
      : null,
    glowing: glowingRelated.has(row.key),
    onRemove: rowBusy(row) ? null : () => { void removeRow(row) },
    removeDisabled: creationBusy,
  }))
  const readBackRows = addLater ? [] : rows.filter((row) => row.status === 'accepted')

  const nameLine = visibleLine('name')
  const numberLine = visibleLine('number')
  const assemblyLine = visibleLine('assembly')
  const revisionLine = visibleLine('revision')

  return (
    <KyumiDialog open onOpenChange={(open) => { if (!open) closeOrConfirm() }}>
      {/* Fixed in place: no drag handle (8 Oct close-out 2). */}
      <KyumiDialogContent
        // The head says what this is; the sentence under it went (R341), and
        // nothing else describes the window.
        aria-describedby={undefined}
        className="k-mnt-v1-9 k-project-creation-dialog"
        forceBackdrop
        initialFocus={false}
        onKeyDownCapture={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          if (discardOpen) setDiscardOpen(false)
          else closeOrConfirm()
        }}
        overlayClassName="k-project-creation-overlay"
        showCloseButton={false}
        {...windowDrop}
      >
        <header className="k-project-creation-heading">
          <span aria-hidden="true" className="k-project-creation-mark"><ProjectViewProjectGlyph /></span>
          <span className="k-project-creation-heading-copy"><KyumiDialogTitle>{name.trim() || 'New project'}</KyumiDialogTitle><span>{name.trim() ? number.trim() || 'Project number to come' : 'Enter project details'}</span></span>
          <span className="k-project-creation-revision">REV {lastRevision.current}</span>
        </header>

        <div className="k-project-creation-layout">
          <nav aria-label="Creation steps" className="k-project-creation-steps">
            {STEPS.map((label, index) => (
              <div aria-current={step === index ? 'step' : undefined} className={index < step ? 'is-done' : undefined} key={label}>
                <span>{index < step ? <KyumiIcon name="check" /> : null}</span>{label}
              </div>
            ))}
          </nav>

          <main className="k-project-creation-main" onKeyDown={onStepKeyDown}>
            {step === 0 ? <div className="k-project-creation-fields is-project">
              <div className="k-field">
                <label className="k-field__label" htmlFor="project-creation-name">Name</label>
                <input
                  aria-describedby={nameLine ? 'project-creation-name-line' : undefined}
                  aria-invalid={nameLine ? true : undefined}
                  aria-required="true"
                  autoComplete="off"
                  autoFocus
                  className="k-input"
                  id="project-creation-name"
                  maxLength={200}
                  onBlur={showOnLeave('name')}
                  onChange={(event) => { setName(event.target.value); setError(null); setNameConflict(null) }}
                  ref={nameRef}
                  value={name}
                />
                <KyumiFieldSlot error={nameLine} id="project-creation-name-line" />
              </div>
              <div className="k-field">
                <label className="k-field__label" htmlFor="project-creation-number">Project number</label>
                <input
                  aria-describedby={numberLine ? 'project-creation-number-line' : undefined}
                  autoComplete="off"
                  className="k-input"
                  data-warn={numberLine ? '' : undefined}
                  id="project-creation-number"
                  maxLength={100}
                  onBlur={showOnLeave('number')}
                  onChange={(event) => setNumber(event.target.value)}
                  ref={numberRef}
                  value={number}
                />
                <KyumiFieldSlot error={numberLine} id="project-creation-number-line" tone="warning" />
              </div>
              {/* Assembly name and Starting revision side by side, like Part
                  number and Starting revision in New part (03h `pair`). */}
              <div className="k-project-creation-pair">
                <div className="k-field k-project-creation-pair__assembly">
                  <label className="k-field__label" htmlFor="project-creation-assembly">Assembly name</label>
                  <input
                    aria-describedby={assemblyLine ? 'project-creation-assembly-line' : undefined}
                    aria-invalid={assemblyLine ? true : undefined}
                    aria-required="true"
                    autoComplete="off"
                    className="k-input"
                    id="project-creation-assembly"
                    maxLength={255}
                    onChange={(event) => setTypedAssemblyName(event.target.value)}
                    ref={assemblyRef}
                    value={assemblyName}
                  />
                  <KyumiFieldSlot error={assemblyLine} id="project-creation-assembly-line" />
                </div>
                <div className="k-field k-project-creation-pair__revision">
                  <label className="k-field__label" htmlFor="project-creation-revision">Starting revision</label>
                  <input
                    aria-describedby={revisionLine ? 'project-creation-revision-line' : undefined}
                    aria-invalid={revisionLine ? true : undefined}
                    aria-required="true"
                    autoComplete="off"
                    className="k-input"
                    id="project-creation-revision"
                    inputMode="numeric"
                    maxLength={4}
                    onBlur={showOnLeave('revision')}
                    onChange={(event) => setRevisionText(event.target.value)}
                    ref={revisionRef}
                    value={revisionText}
                  />
                  <KyumiFieldSlot error={revisionLine} id="project-creation-revision-line" />
                </div>
              </div>
            </div> : null}

            {step === 1 ? (
              // New part's Files step inside the wizard (03h README): its
              // wrapper carries the create window's rules and 03h's overrides.
              <div className="k-mnt-v1-9 k-create-window">
                <div className="k-create-window__step k-create-window__files">
                  <FilesZone
                    accept={INITIAL_PROJECT_FILE_ACCEPT}
                    disabled={creationBusy}
                    dragging={zoneDragging}
                    line={zoneLine}
                    onChoose={chooseFiles}
                    onDraggingChange={setZoneDragging}
                    seats={zoneSeats}
                    title="Drop a STEP model or drawing"
                  />
                  {/* Why Next is off, heard as it shows and read with Next. */}
                  {relatedAlone ? <p className="k-project-creation-status" id="project-creation-related-alone" role="status">{RELATED_ALONE_LINE}</p> : null}
                  <FilesZoneRelated
                    disabled={creationBusy}
                    onChoose={addRelated}
                    open={relatedOpen}
                    rows={zoneRelatedRows}
                  />
                </div>
              </div>
            ) : null}

            {step === 2 ? <div className="k-project-creation-summary">
              <div className="k-project-summary-top">
                <div className="k-project-summary-field"><span>Identity</span><p>{name.trim()} · {number.trim() || EMPTY_DISPLAY} · Rev {lastRevision.current}</p></div>
                <div className="k-project-summary-field"><span>Assembly</span><p>{assemblyName.trim()}</p></div>
                {group ? <div className="k-project-summary-field"><span>Group</span><p>In {group.name}</p></div> : null}
              </div>
              <div className="k-project-summary-field"><span>Files</span>{readBackRows.length > 0 ? <div className="k-project-summary-files">
                {readBackRows.map((row) => (
                  <div className="k-project-summary-model" key={row.key}>
                    <FileRowGlyph fileName={row.file.name} fileType={fileTypeForUpload(row.file)} />
                    <span>{row.file.name}</span>
                    <small>{row.kind}</small>
                  </div>
                ))}
              </div> : <p>{NO_FILES_LINE}</p>}</div>
              {projectPhase === 'failed' && !replacing ? <div className="k-project-model-alert" role="alert"><span>{importFileName} could not be imported.</span><button onClick={() => replaceInputRef.current?.click()} type="button">Replace file</button><button onClick={() => { void addLaterAfterFailure() }} type="button">Add later</button></div> : null}
              <input accept={PROJECT_ASSEMBLY_FILE_ACCEPT} aria-label="Choose a replacement file" hidden onChange={(event) => { const file = event.target.files?.[0]; event.currentTarget.value = ''; if (file) void replaceImportFile(file) }} ref={replaceInputRef} type="file" />
            </div> : null}
            {shownError ? <p className="k-project-creation-error" role="alert">{shownError}</p> : null}
          </main>
        </div>

        {creationBusy ? <footer className="k-project-creation-busy"><span className="k-project-creation-spinner" /><span>{sending === 'replace' && importFileName ? `Replacing ${importFileName}` : importFileName ? `Importing ${importFileName}` : `Creating ${name.trim()}`}</span><span className="k-project-creation-busy-progress" /><KyumiButton disabled={!cancellable} onClick={closeOrConfirm} variant="ghost">Cancel</KyumiButton></footer> : <footer className="k-project-creation-actions">
          <KyumiButton disabled={busy} onClick={closeOrConfirm} variant="ghost">Cancel</KyumiButton>
          {projectPhase === 'failed' ? null : <>
            {step > 0 ? <KyumiButton disabled={busy} onClick={() => goTo(step - 1)} variant="ghost">Back</KyumiButton> : null}
            {/* Add later only while no file is in (8 Oct 6A). */}
            {step === 1 && rows.length === 0 ? <KyumiButton disabled={busy} onClick={chooseAddLater} variant="ghost">Add later</KyumiButton> : null}
            {/* One element for Next and Create project, ending with the
                Enter key (EKB). */}
            <KyumiButton
              aria-busy={busy || undefined}
              aria-describedby={step === 1 && relatedAlone ? 'project-creation-related-alone' : undefined}
              aria-keyshortcuts="Enter"
              disabled={!forwardLive}
              key="primary"
              onClick={forward}
              variant="primary"
            >
              <span>{step < 2 ? 'Next' : busy ? 'Creating…' : 'Create project'}</span>
              <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
            </KyumiButton>
          </>}
        </footer>}

        {discardOpen ? <div className="k-project-discard-overlay"><div aria-label="Discard this new project?" aria-modal="true" className="k-project-discard-confirm" role="dialog">
          <strong>Discard this new project?</strong>
          <p>{projectPhase === 'idle' ? 'Nothing has been created.' : 'The importing project is deleted.'}</p>
          <div><KyumiButton disabled={discarding} onClick={() => setDiscardOpen(false)} variant="ghost">Cancel</KyumiButton><KyumiButton disabled={clearDraft.isPending || discarding} onClick={() => { void discard() }} variant="danger">Discard</KyumiButton></div>
        </div></div> : null}
      </KyumiDialogContent>
    </KyumiDialog>
  )
}
