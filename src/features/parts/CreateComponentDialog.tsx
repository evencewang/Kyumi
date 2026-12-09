import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { ENTER_KEYCAP, KyumiFieldSlot, KyumiSuggestionChip } from '@/components/ui/kyumi-forms'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  carriesFiles,
  FileRowGlyph,
  FilesZone,
  FilesZoneRelated,
  fileTypeForUpload,
  initialProjectFileType,
  INITIAL_PROJECT_FILE_ACCEPT,
  INITIAL_PROJECT_FILE_EXTENSIONS,
  partTreeKey,
  projectPartsKey,
  projectTreeKey,
  relatedClassificationLabel,
  useArrivalGlow,
  type FilesZoneRelatedRow,
  type FilesZoneSeat,
  type WireFileType,
} from '@/features/_shared'
import {
  UprevFileRow,
  UprevWindowFrame,
  type UprevFootLine,
  type UprevWindowDropHandlers,
} from '@/features/uprev'
import { cn } from '@/lib/utils'

import type { StructureReadDefinition, StructureReadUsage } from './lib/occurrences'
import type { ManualReuseDestinationCandidate } from './lib/manual-reuse-destination-eligibility'
import { suggestFromFiles } from './lib/name-suggestion'
import { isPartNumberTakenInTree, normalizePartNumber } from './lib/part-number'
import { RELATED_CLASSIFICATIONS, type RelatedClassification } from './lib/related-files'
import { useRelatedFileStaging, type StagedRelatedFile } from './use-related-file-staging'
import { parentAssemblyLabel } from './lib/parent-assembly-rows'
import { ParentAssemblyPicker } from './ParentAssemblyPicker'
import {
  createNodeRuntime,
  isPartNumberTaken,
  NodeRuntimeError,
  type NodeFileSlot,
  type NodeKindInput,
} from './node-runtime-client'
import type { ManualPartReuseTool } from './use-manual-part-reuse'
import { usePartFileStaging, type StagedPartFile } from './use-part-file-staging'
import type { PartMembershipCandidate } from './types'

import './create-window.css'

/** Files first, then the name, then the read-back (Jimmy, 5 Oct 2026; was Identity · Model · Create, R333). */
const STEPS = ['Files', 'Identity', 'Create'] as const
const FILES_STEP = 0
const IDENTITY_STEP = 1
const CREATE_STEP = 2
/** The number a node is born at unless someone sets another (R334). */
const STARTING_REVISION = 1
/** The backend's ceiling, so every up-rev after the birth has room (R334). */
const HIGHEST_STARTING_REVISION = 9999
/**
 * The served words for the field, so the client and the route refuse a number
 * in one line wherever it is read (R334).
 */
const STARTING_REVISION_LINE = `Starting revision is a whole number, 1 to ${HIGHEST_STARTING_REVISION}.`
/** The Identity fields' own lines (G4A): an instruction when empty, a description when out of range. */
const NAME_EMPTY_LINE = 'Enter a name'
const REVISION_EMPTY_LINE = 'Enter a starting revision'
const REVISION_RANGE_LINE = `Starting revision is a whole number, 1 to ${HIGHEST_STARTING_REVISION}`
const PARENT_MISSING_LINE = 'Choose a parent assembly'
const numberTakenLine = (partNumber: string) => `${partNumber} is already used in this project`
/** The Identity fields in the order a press of Next reads them. */
const IDENTITY_FIELDS = ['name', 'number', 'revision', 'parent'] as const
type IdentityField = (typeof IDENTITY_FIELDS)[number]
const NO_MODEL_LINE = 'None yet, adding later'
/** The slot holds one of each kind (R338); the route refuses the rest in these words. */
const ONE_OF_EACH_LINE = 'One model and one drawing at most.'
/** The two slots, model first, wherever they are drawn or sent. */
const SLOTS: readonly NodeFileSlot[] = ['model', 'drawing']

function startingRevisionOf(typed: string): number | null {
  if (!/^\d+$/.test(typed)) return null
  const value = Number(typed)
  return value >= 1 && value <= HIGHEST_STARTING_REVISION ? value : null
}

function slotFor(fileType: PartMembershipCandidate['fileType']): NodeFileSlot {
  return fileType === 'cad' ? 'model' : 'drawing'
}

/**
 * The slot a chosen file would take, read the way the staging hook reads it: a
 * CAD file is the model, and anything else it accepts is the drawing, images
 * among them. A name the hook will not take at all answers null, so the hook
 * keeps its own selection line for it.
 */
function slotForFile(file: File): NodeFileSlot | null {
  const name = file.name.trim().toLocaleLowerCase()
  const listed = Object.values(INITIAL_PROJECT_FILE_EXTENSIONS)
    .flat()
    .some((extension) => name.endsWith(extension))
  const fileType = initialProjectFileType(file)
  return listed && fileType ? slotFor(fileType) : null
}

/** The file version a server refusal names (`details {file_version_id}`). */
function refusedFileVersion(details: unknown): string | null {
  if (!details || typeof details !== 'object') return null
  const named = details as { file_version_id?: unknown }
  return typeof named.file_version_id === 'string' ? named.file_version_id : null
}

/** The slot a server refusal names (`details {file_version_id, slot}`). */
function refusedSlot(details: unknown, sent: ReadonlyMap<string, NodeFileSlot>): NodeFileSlot | null {
  if (!details || typeof details !== 'object') return null
  const named = details as { slot?: unknown; file_version_id?: unknown }
  if (named.slot === 'model' || named.slot === 'drawing') return named.slot
  if (typeof named.file_version_id === 'string') return sent.get(named.file_version_id) ?? null
  return null
}

function message(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

/** One half of the slot, filled: the file the window was opened with, or a staged one. */
interface FileSeat {
  slot: NodeFileSlot
  name: string
  fileType: WireFileType
  staged: StagedPartFile | null
  versionId: string | null
}

/** A seat's identity for the glow: its staged entry, or the file it was opened with. */
function seatKey(seat: FileSeat): string {
  return seat.staged ? seat.staged.id : `opened:${seat.versionId ?? seat.name}`
}

/** The tag a seat wears, or what the upload is doing while it runs. */
function seatMeta(seat: FileSeat): string {
  if (seat.staged?.status !== 'uploading') return seat.slot
  const percent = seat.staged.progressPercent
  return percent == null ? 'Saving…' : `${percent}%`
}

/** A node the dialog created, for the caller to focus in the tree. */
export interface CreatedNode {
  partId: string
  usageId: string | null
  parentPartId: string
  /** The occurrence the dialog was opened from: the parent, or a part under it. */
  contextOccurrencePath: readonly string[] | null
  /** The side card region the new node opens on (R338): its files. */
  openRegion?: 'files'
}

export interface CreateComponentDialogProps {
  projectId: string
  tool: ManualPartReuseTool
  definitions: readonly StructureReadDefinition[]
  destinations: readonly ManualReuseDestinationCandidate[]
  files: readonly PartMembershipCandidate[]
  canCreate: boolean
  createDisabledReason?: string
  canPlace: boolean
  placeDisabledReason?: string
  canUploadFiles: boolean
  uploadDisabledReason?: string
  onCancelFlow?: () => void
  onNodeCreated?: (created: CreatedNode) => void
}

/**
 * New part and New sub-assembly (R331, R338; steps reordered 5 Oct 2026): the
 * canvas's window on the up-rev frame, three steps in the rail. Files takes up
 * to one model and one drawing, dropped anywhere on the window or browsed,
 * or skipped for later; Identity takes the name, an optional part number, the
 * revision the node is born at and the parent, with "Use" chips from the
 * file's name that fill nothing by themselves; Create reads it all back beside
 * the related files before the one command. Identity's Next is always live:
 * pressing it shows every problem and focuses the first (G5A). A field's own
 * line shows when it is left, or on Next, and clears the moment it is fixed
 * (G4A). A number another node of the project holds is refused there, and by
 * the server as the backstop (R200, R207). Every other refusal reads as one
 * line in the foot's row, the window open and the same button retrying
 * (principle 13).
 */
export function CreateComponentDialog({
  projectId, tool, definitions, destinations, usages = [], files, kind, rootPartId,
  canCreate, createDisabledReason, canUploadFiles, uploadDisabledReason,
  onCancelFlow, onNodeCreated,
}: CreateComponentDialogProps & {
  kind: 'part' | 'assembly'
  rootPartId?: string
  usages?: readonly StructureReadUsage[]
}) {
  const context = tool.addContext
  const queryClient = useQueryClient()
  // Prefilled from the node the window was opened from; empty when the rail's
  // stack opened it with nothing selected (R335, R338).
  const [initialParent] = useState(() => (
    context?.parentIsFallback ? '' : context?.defaultParentPartId ?? rootPartId ?? ''
  ))
  const [parentPartId, setParentPartId] = useState(initialParent)
  const parent = definitions.find((definition) => definition.partId === parentPartId)
  const nodeKind: NodeKindInput = kind === 'assembly' ? 'component' : 'part'
  // The kind's own word (R331): Sub-assembly or Part, in the head and the title.
  const kindLabel = nodeKind === 'component' ? 'Sub-assembly' : 'Part'
  const [initialFile] = useState(() => files.find((file) => (
    context?.initialFileIds?.[0] === file.id && file.currentVersionId
  )) ?? null)
  const [existingFile, setExistingFile] = useState(initialFile)
  const [step, setStep] = useState(FILES_STEP)
  const [name, setName] = useState('')
  const [partNumber, setPartNumber] = useState('')
  const [revisionText, setRevisionText] = useState(String(STARTING_REVISION))
  const [pickerOpen, setPickerOpen] = useState(false)
  const [refusedNumber, setRefusedNumber] = useState<string | null>(null)
  // The Identity lines on show (G4A): set when a field is left invalid or on
  // Next, dropped the moment the field is valid again.
  const [shown, setShown] = useState<ReadonlySet<IdentityField>>(() => new Set())
  const [line, setLine] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [guarding, setGuarding] = useState(false)
  // Files over the Files step's zone (or its waiting half): it tints. The
  // window itself takes the drop.
  const [zoneDragging, setZoneDragging] = useState(false)
  // A file past what the slot holds, refused where it was dropped.
  const [tooManyFiles, setTooManyFiles] = useState(false)
  // The half the server named in its refusal (details), marked until it changes.
  const [rejectedSlot, setRejectedSlot] = useState<NodeFileSlot | null>(null)
  // The related file version the server named in its refusal, marked until the
  // rows change.
  const [rejectedRelatedId, setRejectedRelatedId] = useState<string | null>(null)
  const windowRef = useRef<HTMLDivElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const numberRef = useRef<HTMLInputElement>(null)
  const revisionRef = useRef<HTMLInputElement>(null)
  const parentRef = useRef<HTMLButtonElement>(null)
  const keepEditing = useRef<HTMLButtonElement>(null)
  const operation = useRef<{ key: string; id: string } | null>(null)
  const sentSlots = useRef<ReadonlyMap<string, NodeFileSlot>>(new Map())
  const sentRelated = useRef<ReadonlySet<string>>(new Set())
  // The field Identity focuses when it opens, when not the Name.
  const focusOnIdentity = useRef<IdentityField | null>(null)
  // A chip just filled this field: select it once the value is in.
  const selectAfterFill = useRef<HTMLInputElement | null>(null)
  const staging = usePartFileStaging({ projectId, canUploadFiles, uploadDisabledReason })
  const related = useRelatedFileStaging({ projectId, canUploadFiles, uploadDisabledReason })
  const relatedRows = related.entries
  const stagedEntries = staging.entries
  // Files over the window on the Create step open the related tile into its
  // zone (01c). Enter and leave fire for every child crossed, so a count says
  // when the drag has really left the window.
  const [relatedOpen, setRelatedOpen] = useState(false)
  const dragDepth = useRef(0)

  const numberTaken = isPartNumberTakenInTree(definitions, partNumber)
    || (refusedNumber !== null && normalizePartNumber(refusedNumber) === normalizePartNumber(partNumber))
  const startingRevision = startingRevisionOf(revisionText)
  const lastRevision = useRef(STARTING_REVISION)
  if (startingRevision !== null) lastRevision.current = startingRevision
  const permissionReason = canCreate ? null : createDisabledReason ?? 'You cannot create parts in this project.'
  const busy = creating || staging.isUploading || related.isUploading
  // The zone, the related tile and their drops are off exactly when their buttons are.
  const filesLive = !busy && canUploadFiles
  const relatedLive = filesLive
  // One slot, up to one file of each kind (R338): the file the window was
  // opened with takes its own half, the staged ones fill what is left, model
  // first wherever the pair is drawn or sent.
  const seats = useMemo(() => {
    const taken = new Map<NodeFileSlot, FileSeat>()
    if (existingFile) {
      const slot = slotFor(existingFile.fileType)
      taken.set(slot, {
        slot,
        name: existingFile.name,
        fileType: existingFile.fileType,
        staged: null,
        versionId: existingFile.currentVersionId ?? null,
      })
    }
    for (const entry of stagedEntries) {
      const slot = slotFor(entry.fileType)
      if (taken.has(slot)) continue
      taken.set(slot, {
        slot,
        name: entry.file.name,
        fileType: entry.fileType,
        staged: entry,
        versionId: entry.uploadedFileVersionId ?? null,
      })
    }
    return SLOTS.flatMap((slot) => {
      const seat = taken.get(slot)
      return seat ? [seat] : []
    })
  }, [existingFile, stagedEntries])
  // Every new file row glows a moment, however it arrived.
  const glowingSeats = useArrivalGlow(seats.map(seatKey))
  const glowingRelated = useArrivalGlow(relatedRows.map((entry) => entry.id))

  // What the files offer (G3A): the model's name when a model is in, else the
  // drawing's. A chip shows while its field is empty; the number's also hides
  // when another node of the project holds it.
  const suggestion = useMemo(
    () => suggestFromFiles(seats.map((seat) => ({ slot: seat.slot, name: seat.name }))),
    [seats],
  )
  const nameChip = suggestion?.name && name.length === 0 ? suggestion.name : null
  const numberChip = suggestion?.number && partNumber.length === 0
    && !isPartNumberTakenInTree(definitions, suggestion.number)
    ? suggestion.number
    : null

  const problems: Partial<Record<IdentityField, string>> = {}
  if (!name.trim()) problems.name = NAME_EMPTY_LINE
  if (numberTaken) problems.number = numberTakenLine(partNumber.trim())
  if (revisionText === '') problems.revision = REVISION_EMPTY_LINE
  else if (startingRevision === null) problems.revision = REVISION_RANGE_LINE
  if (!parentPartId) problems.parent = PARENT_MISSING_LINE
  // A shown line goes the moment its field is valid; if it turns invalid again
  // while typed in, it waits until the field is left (G4A).
  const fixed = IDENTITY_FIELDS.filter((field) => shown.has(field) && !problems[field])
  if (fixed.length > 0) setShown(new Set([...shown].filter((field) => !fixed.includes(field))))
  const visibleLine = (field: IdentityField) => (shown.has(field) ? problems[field] ?? null : null)
  const showLines = (fields: readonly IdentityField[]) => {
    setShown((current) => new Set([...current, ...fields]))
  }

  const dirty = Boolean(
    name || partNumber || stagedEntries.length > 0 || existingFile !== initialFile
    || parentPartId !== initialParent
    || revisionText !== String(STARTING_REVISION)
    || relatedRows.length > 0,
  )
  const identityLive = IDENTITY_FIELDS.every((field) => !problems[field]) && !permissionReason && !busy
  const canSubmit = identityLive
  // An upload that failed says so where the press was, and Create retries it.
  // A related file is taken in the create command, so a related failure stops
  // the create the same way (principle 13).
  const uploadFailure = stagedEntries.find((entry) => entry.status === 'failed')?.error
    ?? relatedRows.find((entry) => entry.status === 'failed')?.error
    ?? null
  const refusal = permissionReason ?? line ?? uploadFailure
  // The Files step's one refusal line: a second of a kind, else the hook's
  // own (a wrong type or size).
  const fileLine = tooManyFiles ? ONE_OF_EACH_LINE : staging.selectionErrors[0] ?? null
  const footLine: UprevFootLine | null = refusal ? { tone: 'error', text: refusal } : null

  const identityLine = [name.trim(), partNumber.trim(), `Rev ${lastRevision.current}`].filter(Boolean).join(' · ')
  const parentReadback = parent ? parentAssemblyLabel({ name: parent.name, partNumber: parent.partNumber }) : ''

  const fieldElement = (field: IdentityField): HTMLElement | null => ({
    name: nameRef.current,
    number: numberRef.current,
    revision: revisionRef.current,
    parent: parentRef.current,
  })[field]

  // Each step opens with focus where it belongs: the window itself on Files
  // (never the zone, so its dashes are never drawn focused), the first field
  // or the field a refusal named on Identity, and the window on Create when
  // the control that moved it there has gone.
  useEffect(() => {
    if (step === IDENTITY_STEP) {
      const field = focusOnIdentity.current ?? 'name'
      focusOnIdentity.current = null
      fieldElement(field)?.focus()
      return
    }
    const box = windowRef.current
    if (!box) return
    if (step === FILES_STEP || !box.contains(document.activeElement)) box.focus()
    // Only a step change moves focus.
  }, [step])

  // A chip filled its field: the field takes focus with the value selected,
  // so typing replaces it.
  useEffect(() => {
    const filled = selectAfterFill.current
    if (!filled) return
    selectAfterFill.current = null
    filled.focus()
    filled.select()
  })

  const goTo = (next: number, focus: IdentityField | null = null) => {
    focusOnIdentity.current = focus
    dragDepth.current = 0
    setZoneDragging(false)
    setRelatedOpen(false)
    // A refused file's line belongs to the pick that drew it, not the step.
    setTooManyFiles(false)
    staging.clearSelectionErrors()
    setStep(next)
  }

  const close = () => {
    tool.closeAll()
    onCancelFlow?.()
  }

  // Cancel, Escape, the backdrop and the close: silent with nothing entered
  // (6B-a), else the guard the canvas words (R333, R338).
  const dismiss = () => {
    // Escape inside the parent menu closes that menu alone.
    if (busy || guarding || pickerOpen) return
    if (!dirty) {
      close()
      return
    }
    setGuarding(true)
  }

  /**
   * A drop or a choice is taken in order: each file that fits an empty half
   * seats, and anything past that (a second of a kind, or a third file) is
   * refused in place with one line, the seated ones untouched. Only the latest
   * pick's line shows: the last one goes first.
   */
  const chooseFiles = (list: FileList | readonly File[] | null) => {
    const chosen = list ? Array.from(list) : []
    if (chosen.length === 0) return
    setLine(null)
    setRejectedSlot(null)
    staging.clearSelectionErrors()
    const taken = new Set(seats.map((seat) => seat.slot))
    const pass: File[] = []
    let refused = false
    for (const file of chosen) {
      const slot = slotForFile(file)
      // A name the hook will not take goes to it, to keep its own line.
      if (!slot) {
        pass.push(file)
        continue
      }
      if (taken.has(slot)) {
        refused = true
        continue
      }
      taken.add(slot)
      pass.push(file)
    }
    setTooManyFiles(refused)
    if (pass.length > 0) staging.addFiles(pass)
  }

  const removeSeat = (seat: FileSeat) => {
    setTooManyFiles(false)
    staging.clearSelectionErrors()
    setRejectedSlot(null)
    if (seat.staged) staging.removeFile(seat.staged.id)
    else setExistingFile(null)
    // The row and its remove are gone: focus goes back to the window.
    windowRef.current?.focus()
  }

  const submit = async () => {
    if (!canSubmit) return
    setLine(null)
    setRejectedSlot(null)
    setRejectedRelatedId(null)
    // The staged files land first, then the node names what they became.
    const versions = new Map<string, string>()
    if (stagedEntries.length > 0) {
      const uploaded = await staging.uploadAll()
      // The foot says why the upload failed; Create tries it again.
      if (!uploaded.complete) return
      stagedEntries.forEach((entry, index) => {
        const versionId = uploaded.fileVersionIds[index]
        if (versionId) versions.set(entry.id, versionId)
      })
    }
    const sent: { slot: NodeFileSlot; fileVersionId: string }[] = []
    for (const seat of seats) {
      const versionId = seat.staged ? versions.get(seat.staged.id) ?? seat.versionId : seat.versionId
      if (!versionId) return
      sent.push({ slot: seat.slot, fileVersionId: versionId })
    }
    sentSlots.current = new Map(sent.map((file) => [file.fileVersionId, file.slot]))
    // The related files land in the same press, before the node is created:
    // the command names the versions they became (contract edit 1).
    let relatedSent: readonly { fileVersionId: string; classification: RelatedClassification }[] = []
    if (relatedRows.length > 0) {
      const uploaded = await related.uploadAll()
      // The foot says which file failed; Create tries it again.
      if (!uploaded.complete) return
      relatedSent = uploaded.rows
    }
    sentRelated.current = new Set(relatedSent.map((row) => row.fileVersionId))
    // The number is the route's default at 1, so only another number is named,
    // and only once the client speaks it (R334).
    const revision = startingRevision ?? STARTING_REVISION
    const input = {
      projectId,
      parentPartId,
      kind: nodeKind,
      name: name.trim(),
      partNumber: partNumber.trim() || null,
      ...(sent.length > 0 ? { files: sent } : {}),
      ...(revision !== STARTING_REVISION ? { startingRevision: revision } : {}),
      ...(relatedSent.length > 0 ? { related: relatedSent } : {}),
    }
    // The same request keeps its operation id, so a retry after an unknown
    // outcome cannot create the node twice.
    const key = JSON.stringify(input)
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() }
    setCreating(true)
    try {
      const node = await createNodeRuntime({ ...input, operationId: operation.current.id })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: projectTreeKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: projectPartsKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: partTreeKey(parentPartId) }),
        queryClient.invalidateQueries({ queryKey: ['project-view-catalog'] }),
        queryClient.invalidateQueries({ queryKey: ['project-view-details'] }),
      ])
      onNodeCreated?.({
        partId: node.id,
        usageId: node.usage_id ?? null,
        parentPartId,
        // The occurrence the window was opened on holds only while the parent
        // is still that node's; a changed parent is focused by its node.
        contextOccurrencePath: parentPartId === context?.defaultParentPartId
          ? context?.occurrenceContext ?? null
          : null,
        // The new node opens on its Files region (R338).
        openRegion: 'files',
      })
      tool.closeAll()
    } catch (cause) {
      const code = cause instanceof NodeRuntimeError ? cause.code : null
      if (isPartNumberTaken(cause) && input.partNumber) {
        // The field carries this one: the window goes back to it, its line on
        // show (R200).
        setRefusedNumber(input.partNumber)
        showLines(['number'])
        goTo(IDENTITY_STEP, 'number')
      } else if (code === 'PARENT_NOT_PLACEABLE') {
        // The parent is a field, so the window goes back to it.
        setLine('This node cannot take children.')
        goTo(IDENTITY_STEP, 'parent')
      }
      else if (code === 'FILESET_INCOMPLETE') {
        // The file moved on to a newer version: the step goes back to the zone.
        setExistingFile(null)
        setTooManyFiles(false)
        staging.reset()
        setLine('That file changed. Pick it again.')
        goTo(FILES_STEP)
      } else {
        const details = cause instanceof NodeRuntimeError ? cause.details : null
        const named = details ? refusedSlot(details, sentSlots.current) : null
        const namedRelated = details ? refusedFileVersion(details) : null
        setLine(message(cause, `The ${kindLabel.toLowerCase()} could not be created.`))
        // A refusal about one of the two files marks it and goes back to it.
        if (named) {
          setRejectedSlot(named)
          goTo(FILES_STEP)
        } else if (message(cause, '') === STARTING_REVISION_LINE) {
          // The field's own backstop: the server's line, on the step that holds
          // the field.
          goTo(IDENTITY_STEP, 'revision')
        } else if (message(cause, '') === ONE_OF_EACH_LINE) {
          // The slot's own rule, refused by the route: it names no file, so the
          // step goes back to the pair and neither tile is marked.
          goTo(FILES_STEP)
        } else if (namedRelated && sentRelated.current.has(namedRelated)) {
          // A refusal about a related file marks its row; the step stays.
          setRejectedRelatedId(namedRelated)
        }
      }
    } finally {
      setCreating(false)
    }
  }

  // Files: Next once a file is in (Add later beside it until then).
  // Identity: always live (G5A). Create: live once everything holds.
  const forwardLive = step === FILES_STEP
    ? seats.length > 0 && !busy
    : step === IDENTITY_STEP ? !busy : canSubmit

  const forward = () => {
    if (!forwardLive) return
    setLine(null)
    if (step === FILES_STEP) {
      goTo(IDENTITY_STEP)
      return
    }
    if (step === IDENTITY_STEP) {
      // Every problem on the step shows at once, and the first takes focus.
      const bad = IDENTITY_FIELDS.filter((field) => problems[field])
      if (bad.length > 0) {
        showLines(bad)
        fieldElement(bad[0]!)?.focus()
        return
      }
      goTo(CREATE_STEP)
      return
    }
    void submit()
  }

  const skip = () => {
    if (busy) return
    setLine(null)
    goTo(IDENTITY_STEP)
  }

  const back = () => {
    if (busy) return
    setLine(null)
    goTo(step - 1)
  }

  // Enter in a single-line field presses the step's primary button; Cmd or
  // Ctrl with Enter does from any control. Enter on a button keeps its own
  // action, and the parent menu's own keys (portalled inside this step) never
  // press it.
  const onStepKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (pickerOpen || event.key !== 'Enter' || event.nativeEvent.isComposing) return
    const chord = event.metaKey || event.ctrlKey
    const inField = event.target instanceof HTMLInputElement && event.target.type !== 'file'
    if (!chord && !inField) return
    event.preventDefault()
    forward()
  }

  // The head says "New part" / "New sub-assembly" until a name is typed; the
  // line under it then carries the kind (and the number), so the kind never
  // shows twice.
  const headTitle = name.trim() || `New ${kindLabel.toLowerCase()}`
  const headSubtitle = name.trim()
    ? [kindLabel, partNumber.trim()].filter(Boolean).join(' · ')
    : partNumber.trim() || null

  // A drop anywhere on the window (02a): on Files it seats the model or the
  // drawing by type, on Create it adds related files (the tile opens while
  // they are over the window), and Identity takes none.
  const accepting = step === FILES_STEP ? filesLive : step === CREATE_STEP ? relatedLive : false
  const windowDrop: UprevWindowDropHandlers = {
    onDragEnter: (event) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragDepth.current += 1
      if (step === CREATE_STEP && relatedLive) setRelatedOpen(true)
    },
    onDragOver: (event) => {
      if (!carriesFiles(event)) return
      // Taken here, so a file let go on the window never opens in the tab.
      event.preventDefault()
      event.dataTransfer.dropEffect = accepting ? 'copy' : 'none'
    },
    onDragLeave: (event) => {
      if (!carriesFiles(event)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current > 0) return
      setRelatedOpen(false)
      setZoneDragging(false)
    },
    onDrop: (event) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragDepth.current = 0
      setRelatedOpen(false)
      setZoneDragging(false)
      if (!accepting) return
      if (step === FILES_STEP) chooseFiles(event.dataTransfer.files)
      else if (step === CREATE_STEP) addRelated(event.dataTransfer.files)
    },
  }

  // A seated file reads as a short file row (5D-c) in the shared zone
  // (03c-1): the kind it took, or its percent while it uploads; a failed one
  // says so and tries again where it stands.
  const zoneSeats: FilesZoneSeat[] = seats.map((seat) => {
    const failed = seat.staged?.status === 'failed'
    const uploading = seat.staged?.status === 'uploading'
    return {
      key: seat.slot,
      slot: seat.slot,
      name: seat.name,
      fileType: seat.fileType,
      meta: seatMeta(seat),
      failure: failed
        ? { line: seat.staged?.error ?? null, retryLabel: 'Try again', onRetry: () => void staging.uploadAll() }
        : null,
      rejected: rejectedSlot === seat.slot,
      glowing: glowingSeats.has(seatKey(seat)),
      onRemove: uploading ? null : () => removeSeat(seat),
      removeDisabled: busy,
    }
  })

  // One row of the Related block (5E-b, 5E-c): the kind menu at the right,
  // its percent while it uploads, failed with Try again.
  const zoneRelatedRows: FilesZoneRelatedRow[] = relatedRows.map((entry: StagedRelatedFile) => {
    const uploading = entry.status === 'uploading'
    const failed = entry.status === 'failed'
    return {
      key: entry.id,
      name: entry.file.name,
      fileType: fileTypeForUpload(entry.file),
      meta: uploading ? (entry.progressPercent == null ? 'Saving…' : `${entry.progressPercent}%`) : null,
      kindMenu: uploading ? null : (
        <select
          aria-label={`Classification for ${entry.file.name}`}
          className="k-create-window__related-kind"
          disabled={busy}
          onChange={(event) => {
            related.setClassification(entry.id, event.target.value as RelatedClassification)
            setRejectedRelatedId(null)
            setLine(null)
          }}
          value={entry.classification}
        >
          {RELATED_CLASSIFICATIONS.map((classification) => (
            <option key={classification} value={classification}>
              {relatedClassificationLabel(classification)}
            </option>
          ))}
        </select>
      ),
      failure: failed
        ? { meta: 'failed', line: null, retryLabel: 'Try again', onRetry: () => void related.uploadAll() }
        : null,
      rejected: Boolean(entry.fileVersionId) && entry.fileVersionId === rejectedRelatedId,
      glowing: glowingRelated.has(entry.id),
      onRemove: uploading ? null : () => {
        related.removeFile(entry.id)
        setRejectedRelatedId(null)
        setLine(null)
      },
      removeDisabled: busy,
    }
  })

  function addRelated(list: FileList | readonly File[] | null) {
    setLine(null)
    setRejectedRelatedId(null)
    related.addFiles(list)
  }

  const relatedBlock = (
    <FilesZoneRelated
      disabled={busy || !canUploadFiles}
      disabledReason={canUploadFiles ? undefined : uploadDisabledReason}
      errors={related.selectionErrors}
      onChoose={addRelated}
      open={relatedOpen}
      rows={zoneRelatedRows}
    />
  )

  // A chip fills its field and selects it (G3A).
  const fillFromChip = (field: 'name' | 'number', value: string) => {
    if (field === 'name') {
      setName(value)
      selectAfterFill.current = nameRef.current
    } else {
      setPartNumber(value)
      selectAfterFill.current = numberRef.current
    }
    setLine(null)
  }

  const nameLine = visibleLine('name')
  const numberLine = visibleLine('number')
  const revisionLine = visibleLine('revision')
  const parentFieldLine = visibleLine('parent')
  // Leaving a field shows its new line; an empty Name waits for Next (G4A).
  const showOnLeave = (field: Exclude<IdentityField, 'name'>) => () => {
    if (problems[field] && !shown.has(field)) showLines([field])
  }

  return (
    <UprevWindowFrame
      className="k-create-window"
      closeLabel="Close"
      current={step}
      foot={(
        <>
          <KyumiButton disabled={busy} onClick={dismiss} variant="ghost">Cancel</KyumiButton>
          <div className="k-mnt-uprev-dialog__footer-actions">
            {step > FILES_STEP ? (
              <KyumiButton disabled={busy} key="back" onClick={back} variant="ghost">Back</KyumiButton>
            ) : null}
            {step === FILES_STEP && seats.length === 0 ? (
              <KyumiButton disabled={busy} key="skip" onClick={skip} variant="ghost">Add later</KyumiButton>
            ) : null}
            {/* One element for Next and Create: a refusal leaves focus where
                it was. It ends with the Enter key (EKB). */}
            <KyumiButton
              aria-busy={busy || undefined}
              aria-keyshortcuts="Enter"
              disabled={!forwardLive}
              key="primary"
              onClick={forward}
              variant="primary"
            >
              <span>{step < CREATE_STEP ? 'Next' : busy ? 'Creating…' : 'Create'}</span>
              <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span>
            </KyumiButton>
          </div>
        </>
      )}
      footLine={footLine}
      fromRevision={null}
      glyph="plus"
      // Identity grows past 360 when its lines and chips need it, and Create
      // when the related rows do, as the up-rev Send step does; the foot stays
      // where it is.
      grow={step === IDENTITY_STEP || (step === CREATE_STEP && (relatedRows.length > 0 || relatedOpen))}
      dropHandlers={windowDrop}
      movable
      onDismiss={dismiss}
      overlays={guarding ? (
        <Dialog open onOpenChange={(open) => { if (!open) setGuarding(false) }}>
          <KyumiMntDialogContent
            className="k-mnt-compact-dialog k-uprev-guard"
            initialFocus={keepEditing}
            showCloseButton={false}
          >
            <DialogHeader className="k-mnt-compact-dialog__header">
              <DialogTitle className="k-mnt-compact-dialog__title">
                Discard this new {kindLabel.toLowerCase()}?
              </DialogTitle>
            </DialogHeader>
            <footer className="k-mnt-compact-dialog__footer">
              <KyumiButton onClick={close} variant="ghost">Discard</KyumiButton>
              <KyumiButton onClick={() => setGuarding(false)} ref={keepEditing} variant="primary">
                Keep editing
              </KyumiButton>
            </footer>
          </KyumiMntDialogContent>
        </Dialog>
      ) : null}
      passedWithoutCheck={seats.length > 0 ? [] : [FILES_STEP]}
      revision={lastRevision.current}
      steps={STEPS}
      subtitle={headSubtitle}
      title={headTitle}
      toRevision={null}
      windowRef={windowRef}
    >
      <div
        className={cn('k-create-window__step', step === FILES_STEP && 'k-create-window__files')}
        onKeyDown={onStepKeyDown}
      >
        {step === FILES_STEP ? (
          <>
            <FilesZone
              accept={INITIAL_PROJECT_FILE_ACCEPT}
              disabled={busy || !canUploadFiles}
              disabledReason={canUploadFiles ? undefined : uploadDisabledReason}
              dragging={zoneDragging}
              line={fileLine}
              onChoose={chooseFiles}
              onDraggingChange={setZoneDragging}
              seats={zoneSeats}
              title="Drop a STEP model or drawing"
            />
          </>
        ) : null}

        {step === IDENTITY_STEP ? (
          <>
            <div className="k-mnt-uprev-dialog__field">
              <label className="k-mnt-uprev-dialog__label" htmlFor="new-node-name">Name</label>
              <input
                aria-describedby={nameLine ? 'new-node-name-line' : undefined}
                aria-invalid={nameLine ? true : undefined}
                aria-required="true"
                autoComplete="off"
                className="k-mnt-uprev-dialog__input"
                disabled={busy}
                id="new-node-name"
                maxLength={255}
                onChange={(event) => {
                  setName(event.target.value)
                  setLine(null)
                }}
                ref={nameRef}
                value={name}
              />
              <KyumiFieldSlot error={nameLine} id="new-node-name-line" />
              {nameChip ? (
                <KyumiSuggestionChip
                  accessibleName={`Use ${nameChip} as the name, from ${suggestion?.from}`}
                  onUse={() => fillFromChip('name', nameChip)}
                  title={`From ${suggestion?.from}`}
                  value={nameChip}
                />
              ) : null}
            </div>
            <div className="k-create-window__number-row">
              <div className="k-mnt-uprev-dialog__field k-create-window__number">
                <label className="k-mnt-uprev-dialog__label" htmlFor="new-node-number">Part number (optional)</label>
                <input
                  aria-describedby={numberLine ? 'new-node-number-line' : undefined}
                  aria-invalid={numberLine ? true : undefined}
                  autoComplete="off"
                  className="k-mnt-uprev-dialog__input"
                  disabled={busy}
                  id="new-node-number"
                  maxLength={100}
                  onBlur={showOnLeave('number')}
                  onChange={(event) => {
                    setPartNumber(event.target.value)
                    setLine(null)
                  }}
                  ref={numberRef}
                  value={partNumber}
                />
                <KyumiFieldSlot error={numberLine} id="new-node-number-line" />
                {numberChip ? (
                  <KyumiSuggestionChip
                    accessibleName={`Use ${numberChip} as the part number, from ${suggestion?.from}`}
                    onUse={() => fillFromChip('number', numberChip)}
                    title={`From ${suggestion?.from}`}
                    value={numberChip}
                  />
                ) : null}
              </div>
              <div className="k-mnt-uprev-dialog__field k-create-window__revision">
                <label className="k-mnt-uprev-dialog__label" htmlFor="new-node-revision">Starting revision</label>
                <input
                  aria-describedby={revisionLine ? 'new-node-revision-line' : undefined}
                  aria-invalid={revisionLine ? true : undefined}
                  autoComplete="off"
                  className="k-mnt-uprev-dialog__input"
                  disabled={busy}
                  id="new-node-revision"
                  inputMode="numeric"
                  maxLength={5}
                  onBlur={showOnLeave('revision')}
                  onChange={(event) => {
                    // Digits only, as typed.
                    setRevisionText(event.target.value.replace(/\D/g, ''))
                    setLine(null)
                  }}
                  ref={revisionRef}
                  value={revisionText}
                />
                <KyumiFieldSlot error={revisionLine} id="new-node-revision-line" />
              </div>
            </div>
            <ParentAssemblyPicker
              candidates={destinations}
              definitions={definitions}
              disabled={busy}
              error={parentFieldLine}
              onChange={(partId) => {
                setParentPartId(partId)
                setLine(null)
              }}
              onOpenChange={setPickerOpen}
              rootPartId={rootPartId}
              triggerRef={parentRef}
              usages={usages}
              value={parentPartId}
            />
          </>
        ) : null}

        {step === CREATE_STEP ? (
          <>
            <dl className="k-create-window__readback">
              <div className="k-create-window__readback-item">
                <dt className="k-mnt-uprev-dialog__label">Identity</dt>
                <dd className="k-uprev-window__text" title={identityLine}>{identityLine}</dd>
              </div>
              <div className="k-create-window__readback-item">
                <dt className="k-mnt-uprev-dialog__label">Parent</dt>
                <dd className="k-uprev-window__text" title={parentReadback}>{parentReadback}</dd>
              </div>
            </dl>
            <div className="k-mnt-uprev-dialog__field">
              <span className="k-mnt-uprev-dialog__label">Model</span>
              {seats.length > 0 ? (
                <div className="k-uprev-window__rows">
                  {seats.map((seat) => (
                    <UprevFileRow
                      glyph={<FileRowGlyph fileName={seat.name} fileType={seat.fileType} />}
                      key={seat.slot}
                      meta={seatMeta(seat)}
                      name={seat.name}
                    />
                  ))}
                </div>
              ) : (
                <p className="k-create-window__readback-none">{NO_MODEL_LINE}</p>
              )}
            </div>
            {relatedBlock}
          </>
        ) : null}
      </div>
    </UprevWindowFrame>
  )
}
