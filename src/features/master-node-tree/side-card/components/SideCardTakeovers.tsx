import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useQuery } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'
import { draftPair, type DraftDetail } from '@/features/drafts'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'

import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardViewModel,
} from '../types'
import type { MasterNodeTreeSideCardInteraction } from '../../snapshot-collaboration'
import { shortName } from '../lib/collaborators'
import { fileSizeLabel, masterNodeTreeFileRevisionLine } from '../lib/files'
import { relatedClassificationLabel } from '../lib/related'
import type { MasterNodeTreeSideCardDataInteraction } from '../use-master-node-tree-side-card-data'
import {
  masterNodeTreeEarlierRelease,
  masterNodeTreeLedgerLabel,
  masterNodeTreeRevisionLabel,
  masterNodeTreeRevisionMark,
  masterNodeTreeRevisionNumber,
  masterNodeTreeShortDate,
} from '../lib/presentation'
import {
  issueRefusalLine,
  taskRefusalNeedsOwner,
  type MasterNodeTreeIssueRefusalVerb,
} from '../lib/issue-refusals'
import { useIssueCommand } from '../lib/use-issue-command'
import {
  MASTER_NODE_TREE_TASK_FIELDS,
  taskDoneLine,
  taskMadeLine,
  taskStatusWord,
  taskTypeLabel,
  taskViewDue,
  type MasterNodeTreeTask,
} from '../lib/tasks'
import {
  TaskField,
  TaskOwnerPick,
  TaskStateMark,
  VerifyCompleteAsk,
  VerifyResultBlocks,
} from './SideCardTaskSurfaces'
import { TaskTypeGlyph } from './TaskFormParts'
import { fileGlyphName } from '../lib/file-glyph'
import { ImageGlyph } from './SideCardGlyphs'
import { FileTypeGlyph } from './SideCardRegions'
import { RemoveFileConfirm } from './SideCardSlotFiles'
import { useSlotFilePicker } from '../use-slot-file-picker'
import type { MentionPerson } from '../lib/mentions'

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The file detail's "Date added" (4G-a): "23 Aug 2026, 14:12". Months are
 * spelled from a fixed table so September reads "Sep", not the locale's "Sept".
 */
function dateTimeLabel(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCDate()} ${SHORT_MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`
}

/**
 * One head for every takeover: the back hit, the title on one truncating
 * line, and up to two verb hits at the right for the takeovers that carry
 * them. A takeover may seat a glyph before its title (`leading`, the thread
 * view's kind glyph); the heading then becomes the row and only the text
 * truncates. The `.k-mnt-takeover` recipe already draws the hairline and
 * the scrolling body; `side-card.css` only corrects the head's padding.
 */
/** The node's current revision number, from the History the card holds. */
function currentRevisionNumber(viewModel: MasterNodeTreeSideCardViewModel): number | null {
  return viewModel.history.entries.find((entry) => entry.kind === 'release' && entry.isCurrent)
    ?.revisionNumber ?? null
}

/**
 * Version History opens on a file with more than one version (R72, item 17):
 * the file's own count, from the read the Version History window uses, and
 * the shown version number until that read lands.
 */
function useHasVersionHistory(
  sideCardData: MasterNodeTreeSideCardDataInteraction | undefined,
  file: { fileId: string; versionNumber: number } | null,
): boolean {
  const read = sideCardData?.readFileVersions ?? null
  const fileId = file?.fileId ?? null
  const versions = useQuery({
    // The Version History window's own key, so the two share one read.
    queryKey: ['file-versions', fileId],
    enabled: Boolean(read && fileId),
    staleTime: 30_000,
    queryFn: () => read!(fileId!),
  })
  if (!file) return false
  return (versions.data?.length ?? file.versionNumber) > 1
}

/**
 * The detail's overflow with Version History (R72, the app's strings). The
 * trigger is the origin focus returns to: the menu item itself is gone once
 * the menu closes.
 */
function VersionHistoryMenu({
  file,
  onOpenFileHistory,
}: {
  file: { fileId: string; fileVersionId: string }
  onOpenFileHistory: (
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin,
  ) => void
}) {
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <KyumiMenu>
      <KyumiMenuTrigger
        aria-label="File actions"
        className="k-button k-button--ghost k-mnt-side-card__hit"
        ref={triggerRef}
        type="button"
      >
        <KyumiIcon name="more" />
      </KyumiMenuTrigger>
      <KyumiMntMenuContent align="end" aria-label="File actions">
        <KyumiMenuItem
          className="w-full text-left whitespace-nowrap"
          nativeButton
          onClick={() => onOpenFileHistory(file.fileId, file.fileVersionId, {
            element: triggerRef.current,
            focus: () => triggerRef.current?.focus(),
          })}
          render={<button type="button" />}
        >
          <span>Version History</span>
        </KyumiMenuItem>
      </KyumiMntMenuContent>
    </KyumiMenu>
  )
}

export function TakeoverHeader({
  actions,
  autoFocusBack,
  backLabel,
  leading,
  leadingLabel,
  onBack,
  title,
}: {
  actions?: ReactNode
  autoFocusBack: boolean
  backLabel: string
  leading?: ReactNode
  /**
   * What the `leading` glyph means (the issue's kind). The glyph is drawn
   * `aria-hidden`, so the head speaks its kind through the heading's label.
   */
  leadingLabel?: string
  onBack: () => void
  title: string
}) {
  return (
    <header className="k-mnt-takeover__head">
      <KyumiIconButton
        autoFocus={autoFocusBack}
        className="k-mnt-side-card__hit k-mnt-side-card__takeover-back"
        label={backLabel}
        onClick={onBack}
      >
        <KyumiIcon name="chevron" />
      </KyumiIconButton>
      {leading ? (
        <h3
          aria-label={leadingLabel ? `${leadingLabel} ${title}` : undefined}
          className="k-mnt-side-card__takeover-title--led"
        >
          <span aria-hidden="true" className="k-mnt-side-card__takeover-lead">{leading}</span>
          {/* The head truncates, so the full title reads on hover as well as
              on the post block below it (G4 fix 3). */}
          <span className="k-mnt-side-card__takeover-text" title={title}>{title}</span>
        </h3>
      ) : (
        <h3 title={title}>{title}</h3>
      )}
      {actions}
    </header>
  )
}

/**
 * A file of the shown draft (R263): one of its own rows, or the model or
 * drawing it keeps from the revision it started from. Nothing here writes to
 * the revision the draft started from. While the draft is open its model or
 * drawing can be replaced and its own rows removed; a replace goes back to
 * Files, where the upload shows.
 */
function DraftFileDetailTakeover({
  autoFocusBack,
  currentNumber,
  draft,
  layer,
  onBack,
  onOpenFileHistory,
  sideCardData,
}: {
  autoFocusBack: boolean
  /** The node's current revision, for a kept file's Rev line. */
  currentNumber: number | null
  draft: DraftDetail
  layer: Extract<MasterNodeTreeSideCardLayer, { kind: 'file-detail' }>
  onBack: () => void
  onOpenFileHistory: (
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin,
  ) => void
  sideCardData?: MasterNodeTreeSideCardDataInteraction
}) {
  const slots = sideCardData?.slots ?? null
  const picker = useSlotFilePicker(slots, onBack)
  const [removing, setRemoving] = useState(false)
  const matches = (file: { fileId: string; fileVersionId: string } | null) => (
    file !== null && file.fileId === layer.fileId && file.fileVersionId === layer.fileVersionId
  )
  const own = draft.files.find(matches) ?? null
  const keptSlot = own ? null
    : matches(draft.keptModel) ? 'model' as const
      : matches(draft.keptDrawing) ? 'drawing' as const
        : null
  const file = own ?? (keptSlot === 'model' ? draft.keptModel : keptSlot === 'drawing' ? draft.keptDrawing : null)
  const hasHistory = useHasVersionHistory(sideCardData, file)
  if (!file) {
    return (
      <section aria-label="File details" className="k-mnt-takeover">
        <TakeoverHeader autoFocusBack={autoFocusBack} backLabel="Back to Files" onBack={onBack} title="Files" />
        <div className="k-mnt-takeover__body k-mnt-empty" role="alert">
          <strong className="k-mnt-empty__title">File unavailable</strong>
          <span>This file is not on this draft.</span>
        </div>
      </section>
    )
  }
  const slot = own?.slot ?? keptSlot
  const typeDescription = slot === 'model' ? 'Model' : slot === 'drawing' ? 'Drawing' : 'Related'
  const authority = sideCardData?.related.authority
  const replaceSlot = slots && authority?.canUploadAndAssociate && (slot === 'model' || slot === 'drawing')
    ? slot
    : null
  const removable = Boolean(slots && own && authority?.canRemove)
  const download = sideCardData
    ? () => {
        void sideCardData.download.downloadFile({ fileVersionId: file.fileVersionId }).catch((cause) => {
          toast.error(cause instanceof Error ? cause.message : 'Could not download this file.')
        })
      }
    : null

  return (
    <section aria-label={`${file.fileName} details`} className="k-mnt-takeover">
      <TakeoverHeader
        actions={hasHistory
          ? <VersionHistoryMenu file={file} onOpenFileHistory={onOpenFileHistory} />
          : undefined}
        autoFocusBack={autoFocusBack}
        backLabel="Back to Files"
        onBack={onBack}
        title="Files"
      />
      <div className="k-mnt-takeover__body k-mnt-side-card__file-detail">
        <div className="k-mnt-side-card__file-head">
          <span aria-hidden="true" className="k-mnt-side-card__file-glyph">
            {file.fileType === 'image' ? <ImageGlyph /> : (
              <KyumiIcon name={file.fileType === 'cad' ? 'part' : 'drawing'} />
            )}
          </span>
          <h4 className="k-mnt-side-card__file-name">{file.fileName}</h4>
        </div>
        <dl className="k-mnt-side-card__file-meta">
          <div className="k-mnt-side-card__file-meta-row">
            <dt className="k-mnt-side-card__rail-label">Type</dt>
            <dd>{typeDescription}</dd>
          </div>
          {own ? (
            <div className="k-mnt-side-card__file-meta-row">
              <dt className="k-mnt-side-card__rail-label">Date added</dt>
              <dd><time dateTime={own.addedAt}>{dateTimeLabel(own.addedAt)}</time></dd>
            </div>
          ) : null}
          <div className="k-mnt-side-card__file-meta-row">
            <dt className="k-mnt-side-card__rail-label">Rev</dt>
            <dd>
              {own
                ? `Draft ${draftPair(draft)}`
                // A kept file is the revision the draft started from, which
                // the draft froze (R196).
                : masterNodeTreeFileRevisionLine({
                    revisionNumber: draft.fromRevision,
                    isCurrent: currentNumber === null || currentNumber === draft.fromRevision,
                    currentNumber,
                    editable: false,
                  })}
            </dd>
          </div>
        </dl>
      </div>
      {download || replaceSlot || removable ? (
        <footer className="k-mnt-side-card__takeover-foot">
          {download ? (
            <KyumiButton className="k-mnt-side-card__file-download" onClick={download} variant="primary">
              <KyumiIcon aria-hidden="true" name="import" />
              Download
            </KyumiButton>
          ) : null}
          {replaceSlot ? (
            <KyumiButton
              className="k-mnt-side-card__file-replace"
              onClick={() => picker.open(replaceSlot)}
              variant="ghost"
            >
              <KyumiIcon aria-hidden="true" name="import" />
              Replace
            </KyumiButton>
          ) : null}
          {removable ? (
            <KyumiButton className="k-mnt-side-card__file-delete" onClick={() => setRemoving(true)} variant="ghost">
              <KyumiIcon aria-hidden="true" name="trash" />
              Delete
            </KyumiButton>
          ) : null}
        </footer>
      ) : null}
      {picker.input}
      {removing && own && slots ? (
        <RemoveFileConfirm
          fileName={own.fileName}
          from="this draft"
          onCancel={() => setRemoving(false)}
          onConfirm={async () => {
            await slots.remove({ kind: 'draft-row', rowId: own.id })
            onBack()
          }}
        />
      ) : null}
    </section>
  )
}

function FileDetailTakeover({
  autoFocusBack,
  layer,
  onBack,
  onOpenFileHistory,
  sideCardData,
  viewModel,
}: {
  autoFocusBack: boolean
  layer: Extract<MasterNodeTreeSideCardLayer, { kind: 'file-detail' }>
  onBack: () => void
  onOpenFileHistory: (
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin,
  ) => void
  sideCardData?: MasterNodeTreeSideCardDataInteraction
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const nativeFile = viewModel.files.items.find(
    (item) => item.fileId === layer.fileId && item.fileVersionId === layer.fileVersionId,
  )
  const relatedFile = viewModel.files.related?.find(
    (item) => item.fileId === layer.fileId && item.fileVersionId === layer.fileVersionId,
  )
  const file = nativeFile ?? relatedFile
  const nativeHasHistory = useHasVersionHistory(sideCardData, nativeFile ?? null)
  const [confirmingRelatedRemove, setConfirmingRelatedRemove] = useState(false)
  const [removingNative, setRemovingNative] = useState(false)
  // A write only where one is allowed (the spec's file detail): an open
  // Revision 1 takes its model, drawing and related rows off; a released
  // revision's detail offers Download alone.
  const slots = sideCardData?.slots ?? null
  const revisionOneOpen = slots?.target === 'first-revision'

  if (!file) {
    return (
      <section aria-label="File details" className="k-mnt-takeover">
        <TakeoverHeader autoFocusBack={autoFocusBack} backLabel="Back to Files" onBack={onBack} title="Files" />
        <div className="k-mnt-takeover__body k-mnt-empty" role="alert">
          <strong className="k-mnt-empty__title">File unavailable</strong>
          <span>This file is not part of the selected revision.</span>
        </div>
      </section>
    )
  }
  // The Rev line names the revision the card shows (the spec's file
  // detail); a revision with no number keeps its history label.
  const revisionNumber = masterNodeTreeRevisionNumber(viewModel.revision)
  const revisionLine = revisionNumber === null
    ? masterNodeTreeRevisionLabel(viewModel.revision)
    : masterNodeTreeFileRevisionLine({
        revisionNumber,
        isCurrent: viewModel.revision.status !== 'unavailable' && viewModel.revision.isCurrent,
        currentNumber: currentRevisionNumber(viewModel),
        editable: viewModel.files.editable,
      })

  // Version History on a file with more than one version (R72).
  const historyMenu = nativeFile && nativeHasHistory ? (
    <VersionHistoryMenu file={nativeFile} onOpenFileHistory={onOpenFileHistory} />
  ) : undefined
  const addedAt = relatedFile?.associatedAt ?? nativeFile!.createdAt
  const uploaderName = file.uploaderName ?? null
  const canDownload = file.canDownload === true && Boolean(sideCardData)
  const canRemoveRelated = Boolean(relatedFile && revisionOneOpen && sideCardData?.related.authority.canRemove)
  const canRemoveNative = Boolean(nativeFile && revisionOneOpen && sideCardData?.related.authority.canRemove)
  const hasActions = canDownload || canRemoveRelated || canRemoveNative
  // A related file may be of any type (R334): its glyph is its family's.
  const relatedGlyph = relatedFile ? fileGlyphName(relatedFile) : null
  const typeDescription = relatedFile
    ? relatedClassificationLabel(relatedFile.classification)
    : nativeFile!.role === 'model'
      ? 'Model'
      : 'Drawing'

  return (
    <section aria-label={`${file.fileName} details`} className="k-mnt-takeover">
      <TakeoverHeader
        actions={historyMenu}
        autoFocusBack={autoFocusBack}
        backLabel="Back to Files"
        onBack={onBack}
        title="Files"
      />
      <div className="k-mnt-takeover__body k-mnt-side-card__file-detail">
        {/* Information only (4G-a): the type glyph beside the full filename,
            which wraps rather than truncates. */}
        <div className="k-mnt-side-card__file-head">
          <span aria-hidden="true" className="k-mnt-side-card__file-glyph">
            {nativeFile ? (
              <FileTypeGlyph file={nativeFile} />
            ) : relatedGlyph ? (
              <KyumiIcon name={relatedGlyph} />
            ) : (
              <ImageGlyph />
            )}
          </span>
          <h4 className="k-mnt-side-card__file-name">{file.fileName}</h4>
        </div>
        <dl className="k-mnt-side-card__file-meta">
          <div className="k-mnt-side-card__file-meta-row">
            <dt className="k-mnt-side-card__rail-label">Type</dt>
            <dd>{typeDescription}</dd>
          </div>
          {file.sizeBytes !== null && file.sizeBytes !== undefined ? (
            <div className="k-mnt-side-card__file-meta-row">
              <dt className="k-mnt-side-card__rail-label">Size</dt>
              <dd>{fileSizeLabel(file.sizeBytes)}</dd>
            </div>
          ) : null}
          {uploaderName ? (
            <div className="k-mnt-side-card__file-meta-row">
              <dt className="k-mnt-side-card__rail-label">Added by</dt>
              <dd>{uploaderName}</dd>
            </div>
          ) : null}
          <div className="k-mnt-side-card__file-meta-row">
            <dt className="k-mnt-side-card__rail-label">Date added</dt>
            <dd><time dateTime={addedAt}>{dateTimeLabel(addedAt)}</time></dd>
          </div>
          <div className="k-mnt-side-card__file-meta-row">
            <dt className="k-mnt-side-card__rail-label">Rev</dt>
            <dd>{revisionLine}</dd>
          </div>
        </dl>
      </div>
      {!hasActions ? (
        <footer className="k-mnt-side-card__takeover-foot k-mnt-side-card__takeover-foot--note">
          <span className="k-mnt-side-card__foot-note" title={viewModel.readOnlyReason}>
            View only. You can see this file&apos;s details, not download or change it.
          </span>
        </footer>
      ) : (
        <footer className="k-mnt-side-card__takeover-foot">
          {canDownload && sideCardData ? (
            <KyumiButton
              className="k-mnt-side-card__file-download"
              onClick={() => {
                void sideCardData.download.downloadFile({ fileVersionId: file.fileVersionId }).catch((cause) => {
                  toast.error(cause instanceof Error ? cause.message : 'Could not download this file.')
                })
              }}
              variant="primary"
            >
              <KyumiIcon aria-hidden="true" name="import" />
              Download
            </KyumiButton>
          ) : null}
          {relatedFile && canRemoveRelated ? (
            <KyumiButton
              className="k-mnt-side-card__file-delete"
              onClick={() => setConfirmingRelatedRemove(true)}
              variant="ghost"
            >
              <KyumiIcon aria-hidden="true" name="trash" />
              Delete
            </KyumiButton>
          ) : canRemoveNative ? (
            <KyumiButton className="k-mnt-side-card__file-delete" onClick={() => setRemovingNative(true)} variant="ghost">
              <KyumiIcon aria-hidden="true" name="trash" />
              Delete
            </KyumiButton>
          ) : null}
        </footer>
      )}
      {removingNative && nativeFile && slots ? (
        <RemoveFileConfirm
          fileName={nativeFile.fileName}
          from={revisionNumber === null ? 'this revision' : `Rev ${revisionNumber}`}
          onCancel={() => setRemovingNative(false)}
          onConfirm={async () => {
            await slots.remove({ kind: 'first-revision', fileId: nativeFile.fileId })
            setRemovingNative(false)
            onBack()
          }}
        />
      ) : null}
      {/* The region's one remove confirm (item 8): it holds, and retries in place. */}
      {confirmingRelatedRemove && relatedFile && sideCardData ? (
        <RemoveFileConfirm
          fileName={relatedFile.fileName}
          from="Related"
          onCancel={() => setConfirmingRelatedRemove(false)}
          onConfirm={async () => {
            await sideCardData.related.remove({
              associationId: relatedFile.associationId,
              fileVersionId: relatedFile.fileVersionId,
            })
            setConfirmingRelatedRemove(false)
            onBack()
          }}
        />
      ) : null}
    </section>
  )
}

function RevisionDetailTakeover({
  autoFocusBack,
  layer,
  onBack,
  viewModel,
}: {
  autoFocusBack: boolean
  layer: Extract<MasterNodeTreeSideCardLayer, { kind: 'revision-detail' }>
  onBack: () => void
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const { entries, attempts } = viewModel.history
  const entry = entries.find((item) => item.nodeId === layer.nodeId)
  const directAttempt = layer.checkinId
    ? attempts.find((item) => (
        item.nodeId === layer.nodeId && item.checkinId === layer.checkinId
      ))
    : null
  const selectedCheckin = layer.checkinId
    && viewModel.revision.status === 'ready'
    && viewModel.revision.node.id === layer.nodeId
    ? viewModel.revision.node.checkins.find((item) => item.id === layer.checkinId)
    : null
  // The title is the delta (3E-a): from the revision the draft came from
  // when the record names it ("What changed from Rev 2 to Rev 4", R144),
  // else from the release before this one; Rev 1 reads "What Rev 1 is"; an
  // attempt keeps its own name. While the revisions read is on its way the
  // "from" waits for it, and a failed read guesses none.
  const recordsStatus = directAttempt ? undefined : viewModel.history.recordsStatus
  const recordWaits = recordsStatus === 'pending'
  const label = entry ? masterNodeTreeLedgerLabel(entry) : null
  const earlier = entry && !directAttempt && (recordsStatus === undefined || recordsStatus === 'ready')
    ? masterNodeTreeEarlierRelease(entry, entries)
    : null
  const basis = !directAttempt ? entry?.record?.basisRevision ?? null : null
  const earlierLabel = basis !== null ? `Rev ${basis}` : earlier ? masterNodeTreeLedgerLabel(earlier) : null
  // The node's own first revision, whatever its number: a node may be born
  // past Rev 1 (R336). The revisions read says which one that is; until it
  // lands, 1 is what a node born before R336 started at.
  const firstRevisionNumber = viewModel.history.firstRevisionNumber ?? 1
  const firstRevision = !directAttempt && !earlierLabel && entry?.revisionNumber === firstRevisionNumber
  const title = directAttempt
    ? `Attempt ${directAttempt.seq}`
    : label && earlierLabel
      ? `What changed from ${earlierLabel} to ${label}`
      : firstRevision && label
        ? `What ${label} is`
        : label ?? 'Revision details'
  // The standing: the pair the delta spans, oldest on the left; the single
  // label for the oldest; the outcome for an attempt.
  const standing = directAttempt
    ? directAttempt.outcomeLabel
    : label && earlierLabel
      ? `${masterNodeTreeRevisionMark(earlierLabel)} ↔ ${masterNodeTreeRevisionMark(label)}`
      : label
  // The release's own note from the revisions read, else the attempt's (R82).
  const note = (directAttempt ? null : entry?.record?.note)
    || directAttempt?.note.trim()
    || selectedCheckin?.note.trim()
    || null
  const author = directAttempt?.authorName
    ?? entry?.authorName
    ?? selectedCheckin?.authorName
    ?? null
  const at = directAttempt?.checkedInAt ?? entry?.createdAt ?? selectedCheckin?.checkedInAt ?? null
  const when = [at ? masterNodeTreeShortDate(at) : null, author ? shortName(author) : null]
    .filter((part) => part !== null)
    .join(' · ')
  // The record line (R82): "Approved by …" or "Released by … · no approval".
  const recordLine = directAttempt ? null : entry?.record?.line ?? null
  const archived = directAttempt ? directAttempt.archived : entry?.archived ?? false
  const archiveReason = directAttempt ? null : entry?.archiveReason ?? null

  if (!directAttempt && !entry && !selectedCheckin) {
    return (
      <section aria-label="Revision details" className="k-mnt-takeover">
        <TakeoverHeader autoFocusBack={autoFocusBack} backLabel="Back to History" onBack={onBack} title="Revision details" />
        <div className="k-mnt-takeover__body k-mnt-empty" role="alert">
          <strong className="k-mnt-empty__title">Revision details unavailable</strong>
          <span>This saved history item is not available in the current projection.</span>
        </div>
      </section>
    )
  }

  return (
    <section aria-label={`${title} details`} className="k-mnt-takeover">
      <TakeoverHeader
        autoFocusBack={autoFocusBack}
        backLabel="Back to History"
        onBack={onBack}
        title={title}
      />
      <div className="k-mnt-takeover__body k-mnt-side-card__revision-detail">
        <div className="k-mnt-side-card__revision-line">
          {standing ? <span className="k-mnt-side-card__standing">{standing}</span> : null}
          {archived ? (
            <span className="k-mnt-side-card__tag" title={archiveReason ?? undefined}>Archived</span>
          ) : null}
          {when ? (
            <span className="k-mnt-side-card__row-sub k-mnt-side-card__revision-when">
              {at ? <time dateTime={at}>{masterNodeTreeShortDate(at)}</time> : null}
              {at && author ? ' · ' : null}
              {author ? shortName(author) : null}
            </span>
          ) : null}
        </div>
        {recordLine ? (
          <p className="k-mnt-side-card__row-sub k-mnt-side-card__revision-record">{recordLine}</p>
        ) : recordWaits ? (
          // Its line's room, kept so the note does not move when it lands.
          <p aria-hidden="true" className="k-mnt-side-card__row-sub k-mnt-side-card__revision-record">{'\u00a0'}</p>
        ) : null}
        {note ? (
          <p className="k-mnt-side-card__revision-note">{note}</p>
        ) : (
          <p className="k-mnt-side-card__revision-note k-mnt-side-card__revision-note--none">
            No revision note was recorded.
          </p>
        )}
      </div>
    </section>
  )
}

/** What the Verify ask answers with. */
type VerifyAnswer = Parameters<Parameters<typeof VerifyCompleteAsk>[0]['onComplete']>[0]

/**
 * One editable field of the task view, with its own command (code 17): the
 * blur sends it under the field's own identity. While it is out, keep the
 * latest blurred value and send it next. A refusal stops that queue until
 * another blur retries; newer local writing never yields to an older answer.
 */
function TaskFieldRow({
  editable,
  field,
  onLine,
  refusal,
  save,
  value,
}: {
  editable: boolean
  field: { key: string; label: string; placeholder: string }
  onLine: (line: string | null) => void
  refusal: (
    error: unknown,
    verb: MasterNodeTreeIssueRefusalVerb,
  ) => Promise<string>
  save: (key: string, value: string) => Promise<void>
  value: string
}) {
  const [text, setText] = useState(value)
  const [observed, setObserved] = useState(value)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const currentText = useRef(value)
  const active = useRef<{ key: string; next: string } | null>(null)
  const queued = useRef<{ key: string; next: string } | null>(null)
  if (value !== observed) {
    setObserved(value)
    if (!dirty) {
      setText(value)
      setSaved((previous) => previous !== null && previous.trim() === value ? value : null)
    }
  }
  useLayoutEffect(() => { currentText.current = text }, [text])
  const command = useIssueCommand('task', async (key: string, next: string) => {
    onLine(null)
    await save(key, next)
    return next
  }, { word: refusal })
  const drain = async () => {
    if (active.current) return
    while (queued.current) {
      const next = queued.current
      queued.current = null
      active.current = next
      const accepted = await command.run(next.key, next.next)
      active.current = null
      // Keep the latest local value on a refusal, including an answer lost.
      // The next blur uses the existing command identity/retry rules.
      if (accepted === undefined) break
      if (!queued.current && currentText.current === accepted) {
        setDirty(false)
        setSaved(accepted)
      }
    }
  }
  return (
    <TaskField
      editable={editable}
      field={field}
      status={command.line ?? (saved !== null && saved === text ? 'Saved' : null)}
      onChange={(next) => {
        setDirty(true)
        currentText.current = next
        setText(next)
        setSaved(null)
      }}
      onCommit={(key, next) => {
        if (!editable || (!dirty && !command.line)) return
        if (active.current?.next === next) {
          queued.current = null
          return
        }
        queued.current = { key, next }
        setSaved(null)
        void drain()
      }}
      value={editable ? text : value}
    />
  )
}

/**
 * The task view (§2.10): the type and where the task stands over its title,
 * the fields (editable in place while the task and its Issue are workable,
 * a blur saving them), a completed Verify's RESULT and CONDITIONS, the
 * made and done lines, and the verbs. `Complete` on an Investigate or a
 * Change sends at once and carries the Investigate's finding when it is
 * filled; on a Verify it opens the ask. `Scrap` sends at once with no
 * confirm. `Reopen` refused for an owner who left asks WHO and sends again.
 */
export type TaskDetailInteraction = Pick<MasterNodeTreeSideCardInteraction,
  'onUpdateTask' | 'onCompleteTask' | 'onScrapTask' | 'onReopenTask'>

export function TaskDetailTakeover({
  autoFocusBack,
  footNote,
  interaction,
  onBack,
  people,
  refusal,
  task,
  workable,
}: {
  autoFocusBack: boolean
  footNote: string
  interaction: TaskDetailInteraction
  onBack: () => void
  people: readonly MentionPerson[]
  refusal: (
    error: unknown,
    verb: Parameters<typeof issueRefusalLine>[1],
  ) => Promise<string>
  task: MasterNodeTreeTask
  workable: boolean
}) {
  const [askOpen, setAskOpen] = useState(false)
  // A reopen the server refused for an owner who has left: WHO opens here
  // and the same verb sends again with the person picked (R172).
  const [newOwnerId, setNewOwnerId] = useState<string | null>(null)
  const [askingOwner, setAskingOwner] = useState(false)
  // The view's validation line; individual field saves keep their own line.
  const [fieldLine, setFieldLine] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [observedState, setObservedState] = useState(task.state)
  if (observedState !== task.state) {
    setObservedState(task.state)
    setSuccess(null)
  }
  const editable = workable && task.state === 'open'
  const fields = MASTER_NODE_TREE_TASK_FIELDS[task.type]
  const held = task.fields as unknown as Record<string, string | null | undefined>
  const due = taskViewDue(task)

  // The three task verbs, each a command of its own with the view's one
  // pending flag and its one line (G5 fix 1). A press clears whatever line
  // is up, as the view's old shared `run` did.
  const completeTask = useIssueCommand('complete-task', async (finding: string | null) => {
    await interaction.onCompleteTask!({
      taskId: task.id,
      ...(finding ? { command: { finding } } : {}),
    })
  }, {
    blocked: () => !interaction.onCompleteTask,
    onDone: () => { setSuccess('Completed') },
    word: refusal,
  })
  const completeVerify = useIssueCommand('complete-task', async (answer: VerifyAnswer) => {
    await interaction.onCompleteTask!({
      taskId: task.id,
      command: {
        result: answer.result,
        value: answer.value,
        conditions: answer.conditions,
      },
    })
  }, {
    blocked: () => !interaction.onCompleteTask,
    onDone: () => { setAskOpen(false); setSuccess('Completed') },
    word: refusal,
  })
  const scrapTask = useIssueCommand('scrap-task', async () => {
    await interaction.onScrapTask!({ taskId: task.id })
  }, {
    blocked: () => !interaction.onScrapTask,
    onDone: () => { setSuccess('Scrapped') },
    word: refusal,
  })
  const reopenTask = useIssueCommand('reopen-task', async (ownerId: string | null) => {
    await interaction.onReopenTask!({
      taskId: task.id,
      ...(ownerId ? { ownerId } : {}),
    })
  }, {
    blocked: () => !interaction.onReopenTask,
    onDone: () => { setAskingOwner(false); setNewOwnerId(null); setSuccess('Reopened') },
    onRefused: (cause) => { if (taskRefusalNeedsOwner(cause)) setAskingOwner(true) },
    word: refusal,
  })
  const busy = completeTask.pending || completeVerify.pending
    || scrapTask.pending || reopenTask.pending
  const error = completeTask.line ?? completeVerify.line
    ?? scrapTask.line ?? reopenTask.line ?? fieldLine
  // One line at a time: the next press puts away whatever the last one left.
  const clearLines = () => {
    completeTask.clearLine()
    completeVerify.clearLine()
    scrapTask.clearLine()
    reopenTask.clearLine()
    setFieldLine(null)
    setSuccess(null)
  }
  const complete = () => {
    if (!interaction.onCompleteTask || busy) return
    clearLines()
    if (task.type === 'verify') {
      setAskOpen(true)
      return
    }
    // An Investigate carries the finding its field already holds; a Change
    // completes with nothing at all (contract §4.5).
    const finding = task.fields.type === 'investigate' ? task.fields.finding?.trim() : null
    void completeTask.run(finding ?? null)
  }

  return (
    <section aria-label={`${task.title} task`} className="k-mnt-takeover">
      <TakeoverHeader
        autoFocusBack={autoFocusBack}
        backLabel="Back to Tasks"
        leading={<TaskTypeGlyph type={task.type} />}
        leadingLabel={taskTypeLabel(task.type)}
        onBack={onBack}
        title={task.title}
      />
      <div className="k-mnt-takeover__body k-mnt-side-card__task-view">
        <div className="k-mnt-side-card__task-status">
          <span className="k-mnt-side-card__rail-label">{taskTypeLabel(task.type)}</span>
          <TaskStateMark state={task.state} />
          <span className="k-mnt-side-card__count" role="status">{success ?? taskStatusWord(task)}</span>
          {due ? (
            <span className="k-mnt-side-card__count k-mnt-side-card__task-due" data-overdue={due.endsWith('late') || undefined}>{due}</span>
          ) : null}
        </div>
        <div className="k-mnt-side-card__field">
          <span className="k-mnt-side-card__rail-label">Who</span>
          <span className="k-mnt-side-card__task-read">{task.owner_name?.trim() || 'Someone'}</span>
        </div>
        {fields.map((field) => (
          <TaskFieldRow
            editable={editable && Boolean(interaction.onUpdateTask)}
            field={field}
            key={field.key}
            onLine={setFieldLine}
            refusal={refusal}
            save={async (key, value) => {
              await interaction.onUpdateTask!({
                taskId: task.id,
                command: { fields: { [key]: value.trim() || null } },
              })
            }}
            value={held[field.key] ?? ''}
          />
        ))}
        {task.fields.type === 'investigate' && task.fields.previous_finding ? (
          <div className="k-mnt-side-card__field">
            <span className="k-mnt-side-card__rail-label">Previous finding</span>
            <span className="k-mnt-side-card__task-read">{task.fields.previous_finding}</span>
          </div>
        ) : null}
        <VerifyResultBlocks task={task} />
        {askingOwner ? (
          <div className="k-mnt-side-card__field">
            <span className="k-mnt-side-card__rail-label" id={`${task.id}-who`}>Who</span>
            <TaskOwnerPick
              labelledBy={`${task.id}-who`}
              onPick={setNewOwnerId}
              ownerId={newOwnerId}
              people={people}
            />
          </div>
        ) : null}
        <div className="k-mnt-side-card__task-trail">
          <span className="k-mnt-side-card__count">{taskMadeLine(task)}</span>
          {taskDoneLine(task) ? (
            <span className="k-mnt-side-card__count">{taskDoneLine(task)}</span>
          ) : null}
        </div>
        {!askOpen && error ? (
          <p className="k-mnt-side-card__row-refusal" role="alert">{error}</p>
        ) : null}
      </div>
      {askOpen && interaction.onCompleteTask ? (
        <VerifyCompleteAsk
          busy={busy}
          error={error}
          onCancel={() => { setAskOpen(false); clearLines() }}
          onComplete={(answer) => {
            clearLines()
            void completeVerify.run(answer)
          }}
        />
      ) : !workable ? (
        <footer className="k-mnt-side-card__thread-foot">
          <span className="k-mnt-side-card__foot-note">{footNote}</span>
        </footer>
      ) : task.state === 'open' ? (
        <footer className="k-mnt-side-card__task-verbs">
          <KyumiButton
            disabled={busy || !interaction.onCompleteTask}
            onClick={complete}
            variant="secondary"
          >
            Complete
          </KyumiButton>
          <KyumiButton
            disabled={busy || !interaction.onScrapTask}
            onClick={() => {
              if (!interaction.onScrapTask) return
              clearLines()
              void scrapTask.run()
            }}
            variant="secondary"
          >
            Scrap
          </KyumiButton>
        </footer>
      ) : (
        <footer className="k-mnt-side-card__task-verbs">
          <KyumiButton
            disabled={busy || !interaction.onReopenTask}
            onClick={() => {
              if (!interaction.onReopenTask) return
              clearLines()
              if (askingOwner && !newOwnerId) { setFieldLine('Pick who.'); return }
              void reopenTask.run(newOwnerId)
            }}
            variant="secondary"
          >
            Reopen
          </KyumiButton>
        </footer>
      )}
    </section>
  )
}

export function SideCardTakeover({
  autoFocusBack = true,
  layer,
  onBack,
  onOpenFileHistory,
  sideCardData,
  viewModel,
}: {
  autoFocusBack?: boolean
  layer: MasterNodeTreeSideCardLayer
  onBack: () => void
  onOpenFileHistory: (
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin,
  ) => void
  sideCardData?: MasterNodeTreeSideCardDataInteraction
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  if (layer.kind === 'file-detail' && viewModel.files.draft) {
    // A draft's file reads from the draft only: its related rows are not the
    // revision's associations, and nothing here writes to that revision.
    return viewModel.files.draft.draft ? (
      <DraftFileDetailTakeover
        autoFocusBack={autoFocusBack}
        currentNumber={currentRevisionNumber(viewModel)}
        draft={viewModel.files.draft.draft}
        layer={layer}
        onBack={onBack}
        onOpenFileHistory={onOpenFileHistory}
        sideCardData={sideCardData}
      />
    ) : (
      <section aria-label="File details" className="k-mnt-takeover">
        <TakeoverHeader autoFocusBack={autoFocusBack} backLabel="Back to Files" onBack={onBack} title="Files" />
        {viewModel.files.draft.status === 'unavailable' ? (
          <div className="k-mnt-takeover__body k-mnt-empty" role="alert">
            <strong className="k-mnt-empty__title">Could not load this draft&apos;s files.</strong>
          </div>
        ) : (
          <div className="k-mnt-takeover__body k-mnt-side-card__region-state" role="status">
            <span className="k-mnt-loading" />
            <span>Loading files…</span>
          </div>
        )}
      </section>
    )
  }
  if (layer.kind === 'file-detail') {
    return (
      <FileDetailTakeover
        autoFocusBack={autoFocusBack}
        layer={layer}
        onBack={onBack}
        onOpenFileHistory={onOpenFileHistory}
        sideCardData={sideCardData}
        viewModel={viewModel}
      />
    )
  }
  if (layer.kind === 'revision-detail') {
    return (
      <RevisionDetailTakeover
        autoFocusBack={autoFocusBack}
        layer={layer}
        onBack={onBack}
        viewModel={viewModel}
      />
    )
  }
  return null
}
