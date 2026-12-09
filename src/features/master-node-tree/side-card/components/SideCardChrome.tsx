import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import { preloadLabViewer } from '@/components/workspace/lab-viewer/lab-viewer-code'
import { KyumiIcon } from '@/design-system'
import { useCadBundleThumbnail } from '@/features/cad-bundle-thumbnail'
import { useDrawingThumbnail } from '@/features/drawing-thumbnail'

import type { MasterNodeTreeCardRevisionOptions } from '../../browse/components/MasterNodeTreeCard'
import {
  MasterNodeTreeRevisionHopper,
  type MasterNodeTreeRevisionHopperEntry,
} from '../../browse/components/MasterNodeTreeRevisionHopper'

import {
  initials,
  relativeTime,
  shortName,
  sideCardCollaborators,
  sideCardLastEdit,
} from '../lib/collaborators'
import { masterNodeTreeRevisionNumber } from '../lib/presentation'
import { severityChipLabel, severityCountsLabel, shownSeverities } from '../lib/severity'
import type {
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardViewModel,
  MasterNodeTreeRevisionRoute,
} from '../types'
import type { MasterNodeTreeSideCardInteraction } from '../../snapshot-collaboration'
import type { MasterNodeTreeSideCardRuntime } from '../../MasterNodeTreeBrowseSurface.types'
import type { MasterNodeTreeRevisionSummary } from '../../lib/revision-summary-query'
import { masterNodeTreeDraftSlotCount, masterNodeTreeDraftSlots } from '../lib/draft-files'
import type { MasterNodeTreeSideCardDataInteraction } from '../use-master-node-tree-side-card-data'
import { useSlotFilePicker } from '../use-slot-file-picker'


interface SideCardHeaderProps {
  onClose: () => void
  /**
   * Renames the node in place (01a), offered exactly where Edit node is: the
   * name and the pencil open the field. Absent, the name is read only.
   */
  onRename?: (name: string) => Promise<void>
  onLayerDismiss: () => void
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
  /** A release picked in the head's drop-down: the node is viewed at it where it is. */
  onRevisionChange: (revision: MasterNodeTreeRevisionRoute) => void
  revisionTriggerRef: RefObject<HTMLButtonElement | null>
  revisionSelectionLocked?: boolean
  /** The draft the node shows, in the tag's full form; no revision is current then. */
  draftTag?: string | null
  /**
   * The stage card's drop-down rows (10-drafts F3): the node's drafts above
   * its revisions from the revisions read. The head's own history stands in
   * where the host gives none.
   */
  revisionOptions?: MasterNodeTreeCardRevisionOptions | null
  viewModel: MasterNodeTreeSideCardViewModel
}

/** The head's own history as drop-down rows, newest first. */
function historyHopperEntries(
  entries: MasterNodeTreeSideCardViewModel['history']['entries'],
): MasterNodeTreeRevisionHopperEntry[] {
  return entries
    .flatMap((entry): MasterNodeTreeRevisionHopperEntry[] => (
      entry.kind === 'release' && entry.revisionNumber !== null
        ? [{
            nodeId: entry.nodeId,
            revisionNumber: entry.revisionNumber,
            date: entry.createdAt,
            note: entry.record?.note ?? null,
            isCurrent: entry.isCurrent,
            route: entry.isCurrent ? { kind: 'current' } : { kind: 'node', nodeId: entry.nodeId },
          }]
        : []
    ))
    .sort((left, right) => right.revisionNumber - left.revisionNumber)
}

function renameErrorLine(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'The changes could not be saved.'
}

/** A name is one line: pasted line breaks (any CR/LF run) become a single space. */
const singleLineName = (value: string) => value.replace(/[\r\n]+/g, ' ')

/**
 * The head's name with the part number on its own line under it (01a), and
 * the pencil beside the Rev button when the node can be renamed. Clicking the
 * name or the pencil edits the name in place: Enter or leaving the field saves
 * a changed name, Esc or an empty field cancels; the number edits only in
 * Edit node.
 */
export function SideCardIdentity({
  name,
  partNumber,
  onRename,
}: {
  name: string
  partNumber: string | null | undefined
  onRename?: (name: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(name)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const savingRef = useRef(false)
  const editingRef = useRef(false)
  const hintId = useId()

  // Rename can stop being offered while the field is open: the name shows again.
  const open = editing && Boolean(onRename)

  // Opening shows the full name selected.
  useLayoutEffect(() => {
    if (!open) return
    fieldRef.current?.focus()
    fieldRef.current?.select()
  }, [open])
  // The field grows with the full name; field-sizing covers browsers that have it.
  useLayoutEffect(() => {
    const field = fieldRef.current
    if (!open || !field) return
    field.style.height = 'auto'
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`
  }, [open, value])

  const start = () => {
    if (!onRename || open) return
    editingRef.current = true
    setValue(name)
    setError(null)
    setEditing(true)
  }
  const close = () => {
    editingRef.current = false
    setEditing(false)
    setError(null)
  }
  const save = async () => {
    if (!editingRef.current || savingRef.current) return
    const next = singleLineName(value).trim()
    if (!onRename || !next || next === name.trim()) {
      close()
      return
    }
    savingRef.current = true
    setSaving(true)
    setError(null)
    try {
      await onRename(next)
      close()
    } catch (cause) {
      setError(renameErrorLine(cause))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <>
      <div className="k-mnt-side-card__identity" data-editing={open ? 'true' : undefined}>
        <h2
          data-renamable={onRename ? 'true' : undefined}
          hidden={open}
          id="k-mnt-side-card-title"
          onClick={onRename ? start : undefined}
        >
          {name}
        </h2>
        {open ? (
          <>
            <textarea
              aria-describedby={hintId}
              aria-label="Name"
              className="k-mnt-side-card__name-field"
              onBlur={() => { void save() }}
              maxLength={300}
              onChange={(event) => setValue(singleLineName(event.target.value))}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void save()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  event.stopPropagation()
                  if (!savingRef.current) close()
                }
              }}
              readOnly={saving}
              ref={fieldRef}
              rows={1}
              value={value}
            />
            {error ? (
              <div className="k-mnt-side-card__name-error" id={hintId} role="alert">{error}</div>
            ) : (
              <div className="k-mnt-side-card__name-hint" id={hintId}>Enter saves · Esc cancels</div>
            )}
          </>
        ) : partNumber ? (
          <div className="k-mnt-side-card__spec k-mnt-side-card__number">{partNumber}</div>
        ) : null}
      </div>
      {onRename ? (
        <button
          aria-label="Rename"
          className="k-mnt-side-card__rename"
          // Keeps the open field's focus, so a press here never saves it.
          onMouseDown={(event) => { if (open) event.preventDefault() }}
          onClick={start}
          title="Rename"
          type="button"
        >
          <KyumiIcon aria-hidden="true" name="markup" />
        </button>
      ) : null}
    </>
  )
}

export function SideCardHeader({
  onClose,
  onRename,
  onLayerDismiss,
  onLayerOpen,
  onRevisionChange,
  revisionTriggerRef,
  revisionSelectionLocked,
  draftTag = null,
  revisionOptions = null,
  viewModel,
}: SideCardHeaderProps) {
  // The control names the revision by its integer, never "Latest"; a revision
  // that carries no number says nothing rather than inventing one. On a draft
  // it reads the tag's full form, "Draft 2 › 3 · lighter gusset" (R39).
  const revisionNumber = masterNodeTreeRevisionNumber(viewModel.revision)
  const label = draftTag ?? (revisionNumber === null ? null : `Rev ${revisionNumber}`)
  const selectedRevision = viewModel.revision.status !== 'unavailable'
    ? viewModel.revision
    : null
  // One helper feeds both pickers (prototype `revRowsFor`): the head opens the
  // stage card's drop-down, drafts above revisions, and every pick keeps the
  // place; no pick opens a saved structure (principle 7).
  const hopperId = useId()
  const pickerRef = useRef<HTMLDivElement>(null)
  const open = viewModel.topLayer?.kind === 'revision-menu'
  const [closing, setClosing] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    setClosing(!open)
  }
  const entries = revisionOptions?.entries ?? historyHopperEntries(viewModel.history.entries)

  // A press anywhere but the picker closes it without a pick.
  useEffect(() => {
    if (!open) return undefined
    const handlePointerDown = (event: Event) => {
      if (event.target instanceof Node && pickerRef.current?.contains(event.target)) return
      onLayerDismiss()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => document.removeEventListener('pointerdown', handlePointerDown, true)
  }, [onLayerDismiss, open])

  return (
    <header className="k-mnt-side-card__header">
      <SideCardIdentity
        key={viewModel.part?.id ?? 'none'}
        name={viewModel.part?.name ?? 'Revision details'}
        onRename={viewModel.part ? onRename : undefined}
        partNumber={viewModel.part?.partNumber}
      />

      {selectedRevision ? (
        <div className="k-mnt-side-card__revision-picker" ref={pickerRef}>
          <button
            aria-controls={open ? hopperId : undefined}
            aria-expanded={open}
            aria-haspopup="listbox"
            aria-label={label ? `Choose revision, currently ${label}` : 'Choose revision'}
            disabled={revisionSelectionLocked}
            title={revisionSelectionLocked ? 'Browsing a saved Assembly structure. Use View part history to browse this part separately.' : undefined}
            className="k-button k-button--secondary k-mnt-side-card__revision"
            onClick={() => {
              if (open) {
                onLayerDismiss()
                return
              }
              onLayerOpen({
                kind: 'revision-menu',
                focusOrigin: {
                  element: revisionTriggerRef.current,
                  focus: () => revisionTriggerRef.current?.focus(),
                },
              })
            }}
            ref={revisionTriggerRef}
            type="button"
          >
            {label ? <span>{label}</span> : null}
            <KyumiIcon aria-hidden="true" name="chevron" />
          </button>
          {open || closing ? (
            <MasterNodeTreeRevisionHopper
              currentRevisionNumber={draftTag ? null : revisionNumber}
              drafts={revisionOptions?.drafts}
              entries={entries}
              id={hopperId}
              loading={revisionOptions?.loading}
              onClose={() => {
                onLayerDismiss()
                revisionTriggerRef.current?.focus()
              }}
              onCommit={(entry) => onRevisionChange(entry.route)}
              onCommitDraft={(draftId) => {
                onLayerDismiss()
                revisionOptions?.selectDraft?.(draftId)
              }}
              onExited={() => setClosing(false)}
              onPreview={() => undefined}
              shownDraftId={revisionOptions?.shownDraftId}
              state={open ? 'open' : 'closing'}
            />
          ) : null}
        </div>
      ) : (
        <span className="k-mnt-side-card__revision-unavailable">Unavailable</span>
      )}

      <KyumiIconButton
        className="k-mnt-side-card__hit"
        label={`Close ${viewModel.part?.name ?? 'revision'} details`}
        onClick={onClose}
      >
        <KyumiIcon name="close" />
      </KyumiIconButton>
    </header>
  )
}

export function SideCardRevisionNavigation({
  navigation,
}: {
  navigation: MasterNodeTreeSideCardRuntime['revisionNavigation']
}) {
  if (!navigation) return null

  return (
    <nav aria-label="Assembly revision navigation" className="k-mnt-side-card__snapshot-actions">
      {navigation.label ? (
        <p className="k-mnt-side-card__action-reason">
          Assembly revision: <span>{navigation.label}</span>
        </p>
      ) : null}
      {navigation.onViewPartHistory ? (
        <KyumiButton onClick={navigation.onViewPartHistory} variant="ghost">
          View part history
        </KyumiButton>
      ) : null}
      {navigation.onReturnToParent && navigation.parentLabel ? (
        <KyumiButton onClick={navigation.onReturnToParent} variant="ghost">
          Back to {navigation.parentLabel}
        </KyumiButton>
      ) : null}
    </nav>
  )
}

/** The view the preview shows, its picture's button words, glyph and the side card action it opens (49.7). */
const PREVIEW_VIEWS = {
  '3d': { action: 'view3d', icon: 'assembly', open: 'Open 3D Model', missing: 'No 3D Model' },
  '2d': { action: 'view2d', icon: 'drawing', open: 'Open 2D Drawing', missing: 'No 2D Drawing' },
} as const

export type SideCardPreviewView = keyof typeof PREVIEW_VIEWS
type PreviewView = SideCardPreviewView

/**
 * The view a person picked with the switcher on a preview that has both a model and a drawing (5.19, 71.7 B). The side
 * card holds it so it lasts while the card is open on one part, through a takeover inside the card; without a holder
 * the preview keeps its own. The default is 3D.
 */
export interface SideCardPreviewChoice {
  view: SideCardPreviewView
  onChange: (view: SideCardPreviewView) => void
}

type PreviewPicture = { status: 'loading' | 'shown' | 'none'; url: string | null; onImageError: () => void }

/**
 * The picture on the preview's ground and the button that opens its view (cards 4.11, 4.14, 4.14b).
 *
 * Card 4.11 (R3-5A): the picture is read once without queuing any work (CC48). With no picture yet the ground stays as
 * it is, with nothing that suggests progress (CC79).
 *
 * Card 4.14 (49.7, round 49 final picks): one button over the whole picture opens the view the preview shows. It sits
 * just before the switcher so the switcher, the expand hit and the pin count stay their own controls above it.
 * Disabled it says what is missing ("No 3D Model", kept by Jimmy; "No 2D Drawing", the board's title case) with the
 * side card's reason as its title.
 *
 * 62.26 B: while the picture loads, or when there is none, the file still exists, so the same button shows its pill
 * on the preview's plain ground (nothing to blur). 62.27: that ground is the node card picture's solid ground, set by
 * the preview's `data-ground` below.
 */
function SideCardPreviewPicture({
  fileName,
  interaction,
  picture,
  shown,
  view,
}: {
  fileName: string
  interaction?: MasterNodeTreeSideCardInteraction
  picture: PreviewPicture
  /** 5.19: the other view's picture stays loaded but hidden, without its button, so a switch back is instant. */
  shown: boolean
  view: PreviewView
}) {
  const { action, icon, open, missing } = PREVIEW_VIEWS[view]
  const target = interaction?.actions[action]
  const disabled = !target?.enabled
  const words = disabled ? missing : open
  return (
    <>
      {picture.status === 'shown' && picture.url ? (
        <img
          alt={fileName}
          className="k-mnt-side-card__preview-image"
          draggable={false}
          hidden={!shown}
          onError={picture.onImageError}
          src={picture.url}
        />
      ) : null}
      {/* A preview with no interaction (read only) keeps the plain picture of 4.11: it opens nothing. */}
      {interaction && shown ? (
        <button
          aria-disabled={disabled || undefined}
          className="k-mnt-side-card__preview-open"
          data-mnt-focus-key="preview:picture"
          onClick={() => {
            if (!disabled) interaction.onOpenViewer(action)
          }}
          title={disabled ? target?.reason ?? undefined : undefined}
          type="button"
        >
          <span className="k-mnt-side-card__preview-open-label">
            <KyumiIcon aria-hidden="true" name={icon} />
            {words}
          </span>
        </button>
      ) : null}
    </>
  )
}

/** The model's picture: the lab bundle's `thumbnail.png` (4.11). */
function SideCardModelThumbnail({
  fileVersionId,
  fileName,
  interaction,
  shown,
}: {
  fileVersionId: string
  fileName: string
  interaction?: MasterNodeTreeSideCardInteraction
  shown: boolean
}) {
  const thumbnail = useCadBundleThumbnail(fileVersionId)
  // A CAD model the person can open from here: the viewer's code loads while the browser is idle, so the open does not
  // wait for the chunk (open-importing-projects D6). Invisible: nothing renders differently.
  const canOpen = Boolean(interaction)
  useEffect(() => {
    if (canOpen) preloadLabViewer()
  }, [canOpen])
  return (
    <SideCardPreviewPicture fileName={fileName} interaction={interaction} picture={thumbnail} shown={shown} view="3d" />
  )
}

/**
 * The drawing's page picture (4.14b, 58.15 A; backend 3.8d): its first page fitted into the same 512 px square,
 * white paper on a transparent ground, on the same solid ground as the model's (62.27). A new upload or a Retry queues
 * the drawing's processing and the picture follows in seconds: the side card's status poll turning the drawing ready
 * is the cue to read again (no poll of its own).
 */
function SideCardDrawingThumbnail({
  fileVersionId,
  fileName,
  interaction,
  processingStatus,
  shown,
}: {
  fileVersionId: string
  fileName: string
  interaction?: MasterNodeTreeSideCardInteraction
  processingStatus: string | null
  shown: boolean
}) {
  const thumbnail = useDrawingThumbnail(fileVersionId, { processingStatus })
  return (
    <SideCardPreviewPicture fileName={fileName} interaction={interaction} picture={thumbnail} shown={shown} view="2d" />
  )
}

export function SideCardPreview({
  choice,
  interaction,
  revisionSummary,
  sideCardData,
  viewModel,
}: {
  choice?: SideCardPreviewChoice
  interaction?: MasterNodeTreeSideCardInteraction
  revisionSummary?: MasterNodeTreeRevisionSummary
  sideCardData?: MasterNodeTreeSideCardDataInteraction
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const files = viewModel.files.items
  // On a draft the slots are the draft's (R263): its own file, else the one
  // it keeps; the preview is empty only when both are (R248).
  const shownDraft = viewModel.files.draft?.draft ?? null
  const draftSlots = shownDraft ? masterNodeTreeDraftSlots(shownDraft) : null
  const hasModel = draftSlots
    ? masterNodeTreeDraftSlotCount(draftSlots.model) > 0
    : files.some((file) => file.role === 'model')
  const hasDrawing = draftSlots
    ? masterNodeTreeDraftSlotCount(draftSlots.drawing) > 0
    : files.some((file) => file.role === 'drawing')
  // The empty's escape is the Files region's own 2D/3D upload: the same
  // slots and the same file authority.
  const slotFiles = sideCardData?.slots ?? null
  const picker = useSlotFilePicker(slotFiles)
  const authority = sideCardData?.related.authority
  // The pins by severity from the revision's summary, each hidden at zero
  // (21 F10): the same counts the stage card draws.
  const counts = revisionSummary?.priorityCounts
  const severities = shownSeverities(revisionSummary)
  // The model file whose bundle holds the thumbnail: on a draft its own new model, else the one it keeps (R263); on a
  // revision its model row. `viewModel.files.items` are the revision's rows, never the draft's.
  const modelFile = draftSlots
    ? (draftSlots.model.own[0] ?? draftSlots.model.kept ?? null)
    : files.find((file) => file.role === 'model') ?? null
  // The drawing whose page picture the 2D preview shows (4.14b), picked the same way.
  const drawingFile = draftSlots
    ? (draftSlots.drawing.own[0] ?? draftSlots.drawing.kept ?? null)
    : files.find((file) => file.role === 'drawing') ?? null
  // The preview shows the model when there is one, else the drawing: the switcher's pressed tab says which. With both,
  // the switcher picks (5.19, 71.7 B; 4.14b call 1 changed): the other tab shows its picture, the pressed tab opens its
  // view as before. The default stays 3D.
  const [ownChoice, setOwnChoice] = useState<PreviewView>('3d')
  const chosen = choice ? choice.view : ownChoice
  const choose = choice ? choice.onChange : setOwnChoice
  const both = hasModel && hasDrawing
  const view: PreviewView | null = hasModel ? (both && chosen === '2d' ? '2d' : '3d') : hasDrawing ? '2d' : null
  const pictureFile = view === '3d' ? modelFile : view === '2d' ? drawingFile : null
  // The drawing's picture is read on the first 2D press only (none while 3D shows), then kept for that drawing version
  // while 3D shows again, so each switch back is instant and reads nothing. Another drawing waits for its own press.
  const drawingVersion = drawingFile?.fileVersionId ?? null
  const [keptDrawing, setKeptDrawing] = useState<string | null>(null)
  if (view === '2d' && drawingVersion && keptDrawing !== drawingVersion) setKeptDrawing(drawingVersion)
  const drawingMounted = Boolean(drawingVersion) && (view === '2d' || keptDrawing === drawingVersion)
  const pressTab = (tab: PreviewView) => {
    if (both && view !== tab) choose(tab)
    else interaction?.onOpenViewer(PREVIEW_VIEWS[tab].action)
  }

  return (
    <section
      aria-label="Revision preview"
      className="k-mnt-side-card__preview"
      data-ground={pictureFile ? 'picture' : undefined}
    >
      {hasModel || hasDrawing ? (
        <>
          {hasModel && modelFile ? (
            <SideCardModelThumbnail
              fileName={modelFile.fileName}
              fileVersionId={modelFile.fileVersionId}
              interaction={interaction}
              key={modelFile.fileVersionId}
              shown={view === '3d'}
            />
          ) : null}
          {drawingMounted && drawingFile ? (
            <SideCardDrawingThumbnail
              fileName={drawingFile.fileName}
              fileVersionId={drawingFile.fileVersionId}
              interaction={interaction}
              key={drawingFile.fileVersionId}
              processingStatus={viewModel.files.processing?.statuses.get(drawingFile.fileVersionId) ?? null}
              shown={view === '2d'}
            />
          ) : null}
          <div aria-label="Preview type" className="k-mnt-side-card__preview-switcher">
            <KyumiButton
              data-mnt-focus-key="preview:view3d"
              aria-label={interaction ? 'View 3D' : '3D preview'}
              aria-pressed={view === '3d'}
              className="k-mnt-side-card__preview-tab"
              disabled={!interaction || !interaction.actions.view3d.enabled}
              onClick={() => pressTab('3d')}
              title={interaction?.actions.view3d.reason ?? undefined}
              variant="ghost"
            >
              3D
            </KyumiButton>
            <KyumiButton
              data-mnt-focus-key="preview:view2d"
              aria-label={interaction ? 'View 2D' : '2D preview'}
              aria-pressed={view === '2d'}
              className="k-mnt-side-card__preview-tab"
              disabled={!interaction || !interaction.actions.view2d.enabled}
              onClick={() => pressTab('2d')}
              title={interaction?.actions.view2d.reason ?? undefined}
              variant="ghost"
            >
              2D
            </KyumiButton>
          </div>
          <KyumiIconButton
            data-mnt-focus-key="preview:open"
            className="k-mnt-side-card__hit k-mnt-side-card__preview-expand"
            disabled={!interaction || !interaction.actions.open.enabled}
            label={interaction ? 'Open full preview' : 'Open full preview (not available yet)'}
            onClick={() => interaction?.onOpenViewer('open')}
            title={interaction?.actions.open.reason ?? undefined}
          >
            <KyumiIcon name="view-3d" />
          </KyumiIconButton>
          {counts && severities.length > 0 ? (
            <span
              aria-label={severityCountsLabel(counts)}
              className="k-mnt-side-card__preview-pill"
              role="img"
            >
              {severities.map((severity) => (
                <span className="k-mnt-side-card__severity" key={severity} title={severityChipLabel(counts, severity)}>
                  <span
                    aria-hidden="true"
                    className={
                      'k-mnt-side-card__severity-mark '
                      + `k-mnt-side-card__severity-mark--${severity}`
                    }
                  />
                  <span className="k-mnt-side-card__count">{counts[severity]}</span>
                </span>
              ))}
            </span>
          ) : null}
        </>
      ) : (
        <div className="k-mnt-empty k-mnt-side-card__preview-empty">
          <strong className="k-mnt-empty__title">No 2D/3D yet</strong>
          <span className="k-mnt-side-card__empty-reason">
            {shownDraft
              ? 'This draft has no model, so there is nothing to render.'
              : 'This rev has no model, so there is nothing to render.'}
          </span>
          {/* Only where the files can change (an open draft, an open first revision),
              as the Files region's Upload File (wave 1 walk fix 17). */}
          {slotFiles?.target && authority && (authority.canUploadAndAssociate || authority.canRemove) ? (
            <span className="k-mnt-side-card__empty-escape">
              {picker.input}
              <KyumiButton
                disabled={!authority.canUploadAndAssociate}
                onClick={() => picker.open()}
                title={authority.uploadDisabledReason ?? undefined}
                variant="secondary"
              >
                <KyumiIcon aria-hidden="true" name="plus" />
                Add 2D/3D files
              </KyumiButton>
            </span>
          ) : null}
        </div>
      )}
    </section>
  )
}

export function SideCardCollaborators({
  revisionSummary,
  viewModel,
}: {
  revisionSummary?: MasterNodeTreeRevisionSummary
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const collaborators = sideCardCollaborators(viewModel)
  const edited = sideCardLastEdit(revisionSummary)
  const elapsed = edited ? relativeTime(edited.at) : null

  return (
    <div aria-label="Revision collaborators" className="k-mnt-side-card__collaborators">
      <div className="k-mnt-side-card__avatars">
        {collaborators.map((collaborator) => (
          <span
            aria-label={collaborator.name}
            className="k-mnt-side-card__avatar k-mnt-side-card__avatar-stack"
            key={collaborator.id}
            role="img"
          >
            {initials(collaborator.name)}
          </span>
        ))}
      </div>
      {edited ? (
        <span
          aria-label={`Edited by ${edited.by}, ${edited.at}`}
          className="k-mnt-side-card__count k-mnt-side-card__edited"
          title={edited.by ?? undefined}
        >
          {elapsed
            ? <time dateTime={edited.at}>Edited {elapsed}</time>
            : 'Edited'}
          {edited.by ? ` · ${shortName(edited.by)}` : null}
        </span>
      ) : null}
    </div>
  )
}
