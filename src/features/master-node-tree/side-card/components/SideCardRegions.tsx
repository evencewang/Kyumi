import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiButton, KyumiIconButton, KyumiRow } from '@/components/ui/kyumi-actions'
import { KyumiSkeleton } from '@/components/ui/kyumi-content'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs'
import { KyumiIcon, type KyumiGlyphName } from '@/design-system'
import { fileTypeForUpload, type WireFileType } from '@/features/_shared'
import { draftPair, type DraftFile } from '@/features/drafts'
import {
  MasterNodeTreeStructureActionItems,
  masterNodeTreeShownActions,
  type MasterNodeTreeStructureActionSet,
} from '../../structure-actions'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'

import type {
  MasterNodeTreeActivityEntry,
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeCheckinFile,
  MasterNodeTreeRelatedFile,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardRegion,
  MasterNodeTreeSideCardViewModel,
  MasterNodeTreeStructureRegionModel,
  MasterNodeTreeIssueBucket,
  MasterNodeTreeIssueCounts,
  MasterNodeTreeIssueProjection,
} from '../types'
import type { MasterNodeTreeNodeKind } from '../../types'
import { MasterNodeTreeKindGlyph } from '../../browse/components/MasterNodeTreeKindGlyph'
import type { MasterNodeTreeSideCardInteraction } from '../../snapshot-collaboration'
import { NO_FILES_THREAD_REASON } from '../../snapshot-collaboration/lib/targeting'
import { FILES_LOCKED_LINE, filesFrozenLine } from '../lib/files-standing'
import type {
  MasterNodeTreeComparisonRevision,
  MasterNodeTreeHistoryComparisonInteraction,
} from '../../revision-comparison'
import { bareRelativeTime, shortName } from '../lib/collaborators'
import { fileGlyphName } from '../lib/file-glyph'
import { fileSizeLabel, fileTypeLabel, shortDate } from '../lib/files'
import { relatedClassificationLabel } from '../lib/related'
import type { MasterNodeTreeFileRemoval, MasterNodeTreeSlot } from '../use-master-node-tree-slot-files'
import { RemoveFileConfirm, ReplaceSlotConfirm, SlotUploadRow } from './SideCardSlotFiles'
import { useSlotFilePicker } from '../use-slot-file-picker'
import {
  masterNodeTreeDraftSlotCount,
  masterNodeTreeDraftSlots,
  masterNodeTreeFilesCount,
  type MasterNodeTreeDraftSlot,
} from '../lib/draft-files'
import type { MasterNodeTreeSideCardDataInteraction } from '../use-master-node-tree-side-card-data'
import { RELATED_AUTHORITY_UNAVAILABLE_REASON, type MasterNodeTreeRelatedUploadItem } from '../lib/upload-batch'
import {
  masterNodeTreeLedgerLabel,
  masterNodeTreeRevisionNumber,
  masterNodeTreeShortDate,
} from '../lib/presentation'
import { issueIsClosed } from '../lib/issue-closed'
import { issueKind, issueKindLabel } from '../lib/issue-kind'
import { issueIsUnread, issuePin, issuePinDraftLine } from '../lib/issue-mark'
import { issueSeverityLabel } from '../lib/severity'
import { issueTileMeta } from '../lib/issue-meta'
import { issueDraftTileIndex } from '../../lib/issue-order'
import { IssueListControls, IssueListNoMatch, IssueListSwitch } from '../../issue-detail/IssueListControls'
import {
  clearedIssueListFilters,
  DEFAULT_ISSUE_LIST_FILTERS,
  issueListArrangement,
  issueListFiltered,
} from '../../issue-detail/issue-list-options'
import { issueSlot, type MasterNodeTreeNodeDrafts } from '../../lib/issue-slot'
import { MASTER_NODE_TREE_ACTIVITY_EMPTY_LINE } from '../lib/activity'
import { ImageGlyph, PinGlyph, SwapGlyph } from './SideCardGlyphs'
import { IssueKindGlyph, IssueTileGlyph } from './IssueKindGlyph'
import type { SideCardKeptDraft } from './SideCardComposeTakeover'
import { activityAge, activityLineText, activityMoment, activityRuns, type ActivityRun } from '../lib/activity-words'
import { ActivityLoadingRows, ActivityPager } from './SideCardActivityPager'
import { useActivityScrollAnchor } from '../use-activity-scroll-anchor'

/**
 * The type glyph a file row and its detail share: the app's part glyph for
 * CAD, its drawing glyph for a PDF, and the side card's picture glyph for
 * an image (the shipped set has no image glyph).
 */
export function FileTypeGlyph({ file }: { file: Pick<MasterNodeTreeCheckinFile, 'fileType' | 'role'> }) {
  if (file.fileType === 'image') return <ImageGlyph />
  const name = file.fileType === 'cad' || file.role === 'model' ? 'part' : 'drawing'
  return <KyumiIcon aria-hidden="true" name={name} />
}

/**
 * The native list's order (4A-a): the model first, then the drawings, each
 * newest first by the time it was added.
 */
function nativeFilesInOrder(files: readonly MasterNodeTreeCheckinFile[]) {
  const newestFirst = (left: MasterNodeTreeCheckinFile, right: MasterNodeTreeCheckinFile) => (
    new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
  )
  return [
    ...files.filter((file) => file.role === 'model').toSorted(newestFirst),
    ...files.filter((file) => file.role === 'drawing').toSorted(newestFirst),
  ]
}

function focusOrigin(event: MouseEvent<HTMLButtonElement>, key: string) {
  const trigger = event.currentTarget
  const region = trigger.closest<HTMLElement>('.k-mnt-side-card__region-body')
  const scrollTop = region?.scrollTop ?? 0
  return {
    element: trigger,
    focus: () => {
      const currentTrigger = trigger.isConnected
        ? trigger
        : [...document.querySelectorAll<HTMLElement>('[data-mnt-focus-key]')]
            .find((element) => element.dataset.mntFocusKey === key)
      const currentRegion = currentTrigger?.closest<HTMLElement>('.k-mnt-side-card__region-body')
      if (currentRegion) currentRegion.scrollTop = scrollTop
      currentTrigger?.focus()
    },
  }
}

function RegionFrame({
  children,
  bodyBusy,
  bodyClassName,
  bodyRef,
  controls,
  count,
  flush = false,
  foot,
  footNote,
  footTrailing,
  heading,
  label,
  lead,
  trailing,
}: {
  children: ReactNode
  /** The body's rows are the last bucket's while the new ones are out. */
  bodyBusy?: boolean
  bodyClassName?: string
  /** The scrolling body, for a region that keeps its own scroll place. */
  bodyRef?: RefObject<HTMLDivElement | null>
  /**
   * A fixed block between the head and the scrolling body: the Issues list's
   * search, Sort and filters, which stay while the list scrolls.
   */
  controls?: ReactNode
  /** A `.count` beside the head label, for a head that carries a total. */
  count?: ReactNode
  /** A body with no inline padding, for a region whose group headers span it. */
  flush?: boolean
  foot?: ReactNode
  /** One quiet line in the foot area, above the foot's verbs. */
  footNote?: ReactNode
  /** A second foot verb, equal width beside the first (§2.9, H:653-657). */
  footTrailing?: ReactNode
  heading: string
  /** The region's spoken name when the head reads something else ("Rev 2"). */
  label?: string
  /**
   * A head that is the control rather than a label (B3-1): the word goes and
   * this takes its place, with the region keeping its spoken name.
   */
  lead?: ReactNode
  trailing?: ReactNode
}) {
  return (
    <section aria-label={label ?? heading} className="k-mnt-side-card__region">
      <header className="k-mnt-side-card__region-head">
        {lead ?? <span>{heading}</span>}
        {count !== undefined && count !== null ? (
          <span className="k-mnt-side-card__count k-mnt-side-card__region-count">{count}</span>
        ) : null}
        {trailing ? <span className="k-mnt-side-card__region-meta">{trailing}</span> : null}
      </header>
      {controls ? <div className="k-mnt-side-card__region-controls">{controls}</div> : null}
      <div
        aria-busy={bodyBusy ? true : undefined}
        className={`${flush
          ? 'k-mnt-side-card__region-body k-mnt-side-card__region-body--flush'
          : 'k-mnt-side-card__region-body'}${bodyClassName ? ` ${bodyClassName}` : ''}`}
        ref={bodyRef}
      >
        {children}
      </div>
      {footNote ? (
        <div className="k-mnt-side-card__region-note">{footNote}</div>
      ) : null}
      {foot ? (
        <footer className="k-mnt-side-card__region-foot">
          {foot}
          {footTrailing}
        </footer>
      ) : null}
    </section>
  )
}

function RegionState({
  escape,
  kind,
  reason,
  title,
}: {
  escape?: ReactNode
  kind: 'loading' | 'empty' | 'unavailable'
  reason?: string | null
  title: string
}) {
  if (kind === 'loading') {
    return (
      <div className="k-mnt-side-card__region-state" role="status">
        <span className="k-mnt-loading" />
        <span>{title}</span>
      </div>
    )
  }

  return (
    <div
      className="k-mnt-empty"
      role={kind === 'unavailable' ? 'alert' : undefined}
    >
      <strong className="k-mnt-empty__title">{title}</strong>
      {reason ? <span className="k-mnt-side-card__empty-reason">{reason}</span> : null}
      {escape ? <span className="k-mnt-side-card__empty-escape">{escape}</span> : null}
    </div>
  )
}

/** The issue's saved location stays independent from its read state. */
function IssueLocationMark({
  files,
  issue,
}: {
  files: readonly MasterNodeTreeCheckinFile[]
  issue: MasterNodeTreeIssueProjection
}) {
  if (issuePin(issue)) {
    return (
      <span className="k-mnt-side-card__tile-mark" data-mark="pin">
        <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
          <path fillRule="evenodd" d="M8 1.4a4.3 4.3 0 0 0-4.3 4.3c0 3.1 4.3 8.9 4.3 8.9s4.3-5.8 4.3-8.9A4.3 4.3 0 0 0 8 1.4zm0 2.5a1.85 1.85 0 1 1 0 3.7 1.85 1.85 0 0 1 0-3.7z" />
        </svg>
      </span>
    )
  }
  if (issue.file_version_id) {
    const file = files.find((item) => item.fileVersionId === issue.file_version_id)
    return (
      <span
        className="k-mnt-side-card__tile-mark k-mnt-side-card__tile-mark--file"
        data-mark="file"
      >
        <KyumiIcon aria-hidden="true" name={file?.role === 'model' ? 'part' : 'drawing'} />
      </span>
    )
  }
  return null
}

function issueIsArchived(issue: MasterNodeTreeIssueProjection): boolean {
  return Boolean(issue.archived_at)
}

/**
 * A tile's spoken name: the kind the glyph draws, then the title, then the
 * state when it is not open. The glyph itself is `aria-hidden`, so the kind
 * is heard nowhere else; "Open" was the verb of the press, and read as the
 * state on a closed or archived tile. The unread dot is `aria-hidden` too,
 * so the name carries it instead; only an open, unarchived tile draws one,
 * which is why it never meets the state segment.
 */
function issueTileName(issue: MasterNodeTreeIssueProjection): string {
  const kind = issueKindLabel(issueKind(issue.thread_type))
  // The severity the glyph's colour shows, in words (EF4): not colour alone.
  const titled = issue.severity ? `${issue.title} · ${issueSeverityLabel(issue)}` : issue.title
  const state = issueIsArchived(issue) ? 'archived' : issueIsClosed(issue) ? 'closed' : null
  const named = state ? `${kind} · ${titled} · ${state}` : `${kind} · ${titled}`
  return issueIsUnread(issue) ? `${named} · unread` : named
}

/** The sheet's `.tile`: the head row, one corner mark, the inset meta line. */
function IssueTile({
  files,
  onOpen,
  openDrafts,
  selected,
  issue,
}: {
  files: readonly MasterNodeTreeCheckinFile[]
  onOpen?: (event: MouseEvent<HTMLButtonElement>) => void
  /** The node's live drafts: a carried tile's slot names where it is going. */
  openDrafts?: MasterNodeTreeNodeDrafts | null
  selected: boolean
  issue: MasterNodeTreeIssueProjection
}) {
  const archived = issueIsArchived(issue)
  // The slot rides the meta row's end, and only where it can still change
  // (R38): an open, unarchived tile.
  const slot = archived || issueIsClosed(issue) ? null : issueSlot(issue, openDrafts)
  // The title clamps at two lines and the meta line never wraps, so both can
  // truncate and both carry their full text as the tooltip (smoothness 5, 6).
  const meta = issueTileMeta(issue)
  const body = (
    <>
      <span className="k-mnt-side-card__tile-head">
        <IssueTileGlyph issue={issue} />
        <span className="k-mnt-side-card__tile-title" title={issue.title}>{issue.title}</span>
        <IssueLocationMark files={files} issue={issue} />
      </span>
      <span className="k-mnt-side-card__tile-meta">
        {issueIsClosed(issue) && !archived ? (
          <KyumiIcon
            aria-hidden="true"
            className="k-mnt-side-card__tile-tick"
            name="check"
          />
        ) : null}
        <span className="k-mnt-side-card__count k-mnt-side-card__tile-line" title={meta}>
          {meta}
        </span>
        {issuePinDraftLine(issue) ? (
          <span className="k-mnt-side-card__count">{issuePinDraftLine(issue)}</span>
        ) : null}
        {slot ? (
          <span className="k-mnt-side-card__count k-mnt-side-card__tile-slot" data-overdue={slot.endsWith('late') || undefined}>{slot}</span>
        ) : null}
      </span>
    </>
  )

  if (!onOpen) {
    return <article className="k-mnt-side-card__tile">{body}</article>
  }

  return (
    <button
      aria-current={selected ? 'true' : undefined}
      aria-label={issueTileName(issue)}
      className="k-mnt-side-card__tile"
      data-mnt-focus-key={`thread:${issue.id}`}
      data-unread={issueIsUnread(issue) ? 'true' : undefined}
      onClick={onOpen}
      type="button"
    >
      {body}
    </button>
  )
}

/** The first words of a kept draft: its title, or its body when it has none. */
function draftFirstWords(draft: SideCardKeptDraft, limit = 6): string {
  const source = draft.title.trim() || draft.body.trim()
  const words = source.split(/\s+/).filter(Boolean)
  const head = words.slice(0, limit).join(' ')
  return words.length > limit ? `${head}…` : head
}

/**
 * The kept draft's tile (6I-a): the title in the title slot, the Draft tag
 * as its one corner mark, and "Draft · <relative>" for its meta line. It
 * sits at the top of the list and reopens the composer prefilled.
 */
function DraftTile({
  draft,
  onStartAnother,
  onResume,
}: {
  draft: SideCardKeptDraft
  onStartAnother?: () => void
  onResume?: () => void
}) {
  const title = draft.title.trim() || draftFirstWords(draft) || 'Untitled issue'
  const kept = bareRelativeTime(draft.keptAt)
  return (
    <div className="k-mnt-side-card__tile k-mnt-side-card__tile--draft k-mnt-side-card__draft-wrap">
      <button
        aria-label={`Resume draft ${title}`}
        className="k-mnt-side-card__draft-resume"
        onClick={onResume}
        type="button"
      >
        <span className="k-mnt-side-card__tile-head">
          <span className="k-mnt-side-card__tile-glyph">
            {draft.kind ? <IssueKindGlyph kind={draft.kind} /> : null}
          </span>
          <span className="k-mnt-side-card__tile-title" title={title}>{title}</span>
          <span className="k-mnt-side-card__tag">Draft</span>
        </span>
        <span className="k-mnt-side-card__tile-meta">
          <span className="k-mnt-side-card__count">{kept ? `Draft · ${kept}` : 'Draft'}</span>
        </span>
      </button>
      {onStartAnother ? <KyumiButton onClick={onStartAnother} variant="ghost">Start another</KyumiButton> : null}
    </div>
  )
}

/**
 * The list's place and its order while someone is reading it (G4 fix 12).
 *
 * A list is a bucket under one arrangement: its Sort, search, filters and
 * pin scope (LIST-02). The scroll place is kept per list, so Closed and back
 * lands where Open was left; it is restored again once the pressed bucket's
 * own rows replace the dimmed ones. The order is held while the pointer is
 * over the list or the list is away from its top: a live event then updates
 * the tiles in place, new Issues join at the end and gone ones leave, and
 * the server's order applies again when the pointer leaves at the top, or on
 * a switch. A new arrangement is a new list (CF1): once its own rows are on
 * show, the held order and every kept place go, the body goes back to the
 * top, and the server's order applies.
 */
function useIssueListPlace(
  bucket: MasterNodeTreeIssueBucket,
  arrangement: string,
  switching: boolean,
) {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const listKey = `${bucket}\n${arrangement}`
  const places = useRef(new Map<string, number>())
  const shownKey = useRef(listKey)
  const shownArrangement = useRef(arrangement)
  const restoreOnLanding = useRef(false)
  const resetOnLanding = useRef(false)
  const order = useRef<{ key: string; ids: readonly string[] } | null>(null)
  const [pointerOver, setPointerOver] = useState(false)
  // Being away from the top only decides the order of the next render, which
  // the answer that would re-sort brings with it, so no scroll re-renders
  // the region for it.
  const awayFromTop = useRef(false)
  // The arrangement whose rows are on show. While a changed arrangement's
  // rows are out, the last ones stay, dimmed, and are read under their own.
  const [landedArrangement, setLandedArrangement] = useState(arrangement)
  if (!switching && landedArrangement !== arrangement) setLandedArrangement(arrangement)
  const rowsArrangement = switching ? landedArrangement : arrangement

  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    const read = () => {
      places.current.set(shownKey.current, body.scrollTop)
      awayFromTop.current = body.scrollTop > 0
    }
    body.addEventListener('scroll', read, { passive: true })
    return () => body.removeEventListener('scroll', read)
  }, [])

  useLayoutEffect(() => {
    const body = bodyRef.current
    const moved = shownKey.current !== listKey
    if (moved) shownKey.current = listKey
    if (shownArrangement.current !== arrangement) {
      shownArrangement.current = arrangement
      resetOnLanding.current = true
      restoreOnLanding.current = false
    }
    if (resetOnLanding.current) {
      // The rows are still the last arrangement's: the list starts again
      // when its own rows land.
      if (switching) return
      resetOnLanding.current = false
      order.current = null
      awayFromTop.current = false
      places.current.clear()
      if (body) body.scrollTop = 0
      return
    }
    if (!moved && !restoreOnLanding.current) return
    // The rows are still the last bucket's: the place is put back again when
    // the pressed bucket's own rows land and the body's height settles.
    restoreOnLanding.current = switching
    if (!body) return
    const place = places.current.get(listKey) ?? 0
    body.scrollTop = place
    awayFromTop.current = place > 0
  }, [arrangement, listKey, switching])

  /**
   * The order the tiles are drawn in, held while the list is being read. The
   * rows are read under the list they belong to, which is the last one while
   * the pressed one's rows are still out.
   */
  const heldOrder = <T extends { id: string }>(
    sorted: readonly T[],
    rowsBucket: MasterNodeTreeIssueBucket,
  ): readonly T[] => {
    const rowsKey = `${rowsBucket}\n${rowsArrangement}`
    const held = order.current
    if ((pointerOver || awayFromTop.current) && held && held.key === rowsKey) {
      const waiting = new Map(sorted.map((row) => [row.id, row]))
      const kept: T[] = []
      for (const id of held.ids) {
        const row = waiting.get(id)
        if (!row) continue
        kept.push(row)
        waiting.delete(id)
      }
      const next = [...kept, ...sorted.filter((row) => waiting.has(row.id))]
      order.current = { key: rowsKey, ids: next.map((row) => row.id) }
      return next
    }
    order.current = { key: rowsKey, ids: sorted.map((row) => row.id) }
    return sorted
  }

  return {
    bodyRef,
    heldOrder,
    listHold: {
      onMouseEnter: () => setPointerOver(true),
      onMouseLeave: () => setPointerOver(false),
    },
  }
}

/**
 * A read still out: tiles of the rung the rows will take, so the region does
 * not collapse to a centred spinner and grow back (smoothness 4).
 */
function IssueLoadingTiles({ count = 3 }: { count?: number }) {
  return (
    <div className="k-mnt-side-card__tile-list" role="status">
      <span className="sr-only">Loading issues…</span>
      {Array.from({ length: count }, (_, index) => (
        <div className="k-mnt-side-card__tile k-mnt-side-card__tile--loading" key={index}>
          <span className="k-mnt-side-card__tile-head">
            <KyumiSkeleton className="k-mnt-side-card__tile-skeleton-title" />
          </span>
          <span className="k-mnt-side-card__tile-meta">
            <KyumiSkeleton className="k-mnt-side-card__tile-skeleton-meta" />
          </span>
        </div>
      ))}
    </div>
  )
}

/** The same three counts, whichever answer carried them. */
function sameIssueCounts(left: MasterNodeTreeIssueCounts, right: MasterNodeTreeIssueCounts) {
  return left.open === right.open && left.closed === right.closed && left.archived === right.archived
}

/**
 * The Issue counts on show, on the tab and the switch (CF2): the answer's,
 * and while a read is out the last answer's on the same revision, so a count
 * never drops to a 0 no answer said, nor goes missing while the person
 * searches, filters or switches. A revision not yet answered shows none.
 */
function useShownIssueCounts(viewModel: MasterNodeTreeSideCardViewModel): MasterNodeTreeIssueCounts | null {
  const { issues, revision } = viewModel
  const revisionKey = `${viewModel.part?.id ?? ''}:${revision.status === 'unavailable'
    ? 'unavailable'
    : revision.node.id}`
  const answered = issues.status === 'pending' ? null : issues.counts ?? null
  const [held, setHeld] = useState<{ key: string; counts: MasterNodeTreeIssueCounts } | null>(null)
  if (answered && (held?.key !== revisionKey || !sameIssueCounts(held.counts, answered))) {
    setHeld({ key: revisionKey, counts: answered })
  }
  return answered ?? (held?.key === revisionKey ? held.counts : null)
}

function IssuesRegion({
  focusFootToken,
  interaction,
  issueCounts,
  keptDraft,
  onCompose,
  onComposeTask,
  onLayerOpen,
  onResumeDraft,
  onStartAnother,
  viewModel,
}: {
  /** The composer has left: the foot verb takes the focus back. */
  focusFootToken: number
  /** The counts on show, held across a read that is still out. */
  issueCounts: MasterNodeTreeIssueCounts | null
  interaction?: MasterNodeTreeSideCardInteraction
  /** The kept new-thread draft for this revision view, if any. */
  keptDraft?: SideCardKeptDraft | null
  /** The foot verb: opens the compose takeover over this region. */
  onCompose: () => void
  /**
   * The foot's second verb (§2.9): "+ Task" opens the task form with no
   * Issue, and Save births a Finding titled with the task (R124).
   */
  onComposeTask?: () => void
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
  /** The Draft tile and the Resume foot: reopen the composer prefilled. */
  onResumeDraft?: () => void
  /** The second foot verb while a draft is kept: an empty composer. */
  onStartAnother?: () => void
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const footRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focusFootToken > 0) footRef.current?.focus()
  }, [focusFootToken])
  const { issues } = viewModel
  const paging = interaction?.issuePaging
  // One bucket, the runtime's (G4 fix 2). The region holds no copy of it: it
  // draws what it is given and asks for a move, so a lifecycle move and a
  // press can never disagree. A host that hands the card no interaction
  // keeps the answer's own bucket.
  const filter: MasterNodeTreeIssueBucket = interaction?.issueBucket ?? issues.bucket ?? 'open'
  const showBucket = (next: MasterNodeTreeIssueBucket) => {
    interaction?.onIssueBucketChange?.(next)
  }
  // The rows on screen while the pressed bucket's first page is still out are
  // the last bucket's, dimmed (smoothness 3): they are read through the
  // bucket they belong to, not the one the pill now shows.
  const switching = Boolean(interaction?.issueBucketPending)
  const rowsBucket: MasterNodeTreeIssueBucket = switching ? issues.bucket ?? filter : filter
  // The controls show what the person typed; the list is arranged by what
  // the read took (the title once typing pauses, CF2).
  const listFilters = interaction?.issueFilters
  const readFilters = interaction?.issueReadFilters ?? listFilters ?? DEFAULT_ISSUE_LIST_FILTERS
  const listPinScope = interaction?.pinScope ?? 'all'
  const { bodyRef, heldOrder, listHold } = useIssueListPlace(
    filter,
    issueListArrangement(readFilters, listPinScope),
    switching,
  )
  // The server's order (LIST-02): Default Open is the open Blockers first,
  // then latest activity, over every page, not just the rows loaded; Closed
  // and Archived go by when each was closed or archived; a Sort orders the
  // list as it says. The region keeps that order and only leaves out a row
  // that belongs to another bucket.
  const bucketIssues = issues.items.filter((issue) => {
    if (rowsBucket === 'archived') return issueIsArchived(issue)
    if (issueIsArchived(issue)) return false
    return rowsBucket === 'closed' ? issueIsClosed(issue) : !issueIsClosed(issue)
  })
  const visibleIssues = heldOrder(bucketIssues, rowsBucket)
  // The tile whose takeover is open takes the selected ground. The card swaps
  // the region for the takeover, so this only marks a layer the card still
  // shows the list behind.
  const openIssueLayer = [
    ...(viewModel.context?.layers ?? []),
    ...(viewModel.topLayer ? [viewModel.topLayer] : []),
  ].reverse().find((layer) => layer.kind === 'thread-detail')
  const selectedIssueId = openIssueLayer?.kind === 'thread-detail'
    ? openIssueLayer.issueId
    : null
  // An issue belongs to the revision, not to a file (principle 5), so a
  // revision with no file set still raises. File-backed tools keep their own
  // eligibility and are not widened by this verb.
  // A dead Add Issue is no button at all: the foot says the reason in words
  // the person can read, never in a `title` a disabled button never shows
  // (smoothness 7). A view-only card has its own line below.
  const addDisabled = !interaction || !interaction.actions.compose.enabled
  const addReason = interaction?.actions.compose.reason ?? NO_FILES_THREAD_REASON
  // The empties name the revision the card is showing, as the spec words
  // them and the prototype draws them (parity 13, P:3823): the number when
  // the revision has one, and otherwise the ledger's own name for the node
  // the card is on, which it always has. The card draws no region at all
  // for a revision it could not resolve, so the last branch is unreachable
  // and only keeps the fallback honest.
  const revisionNumber = masterNodeTreeRevisionNumber(viewModel.revision)
  const revisionName = revisionNumber !== null
    ? `Rev ${revisionNumber}`
    : viewModel.revision.status === 'unavailable'
      ? 'this rev'
      : masterNodeTreeLedgerLabel(viewModel.revision.node)

  const draft = interaction && !viewModel.readOnly ? keptDraft ?? null : null
  // The list is arranged by the person once a Sort, a search or a filter
  // applies (the pin scope included): its order then says nothing about the
  // Blockers.
  const listFiltered = issueListFiltered(readFilters, listPinScope)
  // While a read is out, the rows on show are the last arrangement's, and so
  // is the draft tile's place among them: it moves when the new rows land
  // (M6), never ahead of them.
  const readArranged = listFiltered || readFilters.sort !== 'default'
  const [shownArranged, setShownArranged] = useState(readArranged)
  if (!switching && shownArranged !== readArranged) setShownArranged(readArranged)
  const arranged = switching ? shownArranged : readArranged
  const clearListFilters = () => {
    if (listFilters) interaction?.onIssueFiltersChange?.(clearedIssueListFilters(listFilters))
    interaction?.onPinScopeChange?.('all')
  }
  // The kept draft is a tile of the Open list only: after the Blockers on
  // Default Open with no filters (prototype R20), at the top under a Sort or
  // a filter (answer 2). The foot keeps Resume draft on every filter.
  const draftTile = filter === 'open' ? draft : null
  const draftIndex = issueDraftTileIndex(visibleIssues, filter, arranged)

  return (
    <RegionFrame
      bodyBusy={switching}
      bodyRef={bodyRef}
      foot={issues.status === 'pending' && !interaction ? undefined : viewModel.readOnly ? (
        <span className="k-mnt-side-card__foot-note">
          {interaction?.issueSession?.canComment
            ? `You can view and comment on issues in this ${viewModel.sharedNodeAccess ? 'shared node' : 'project'}.`
            : `You have view access to this ${viewModel.sharedNodeAccess ? 'shared node' : 'project'}.`}
        </span>
      ) : addDisabled ? (
        <span className="k-mnt-side-card__foot-note">{addReason}</span>
      ) : draft ? (
        <KyumiButton
          className="k-mnt-side-card__add-thread"
          onClick={onResumeDraft}
          ref={footRef}
          variant="secondary"
        >
          Resume draft
        </KyumiButton>
      ) : (
        <KyumiButton
          className="k-mnt-side-card__add-thread"
          onClick={onCompose}
          ref={footRef}
          variant="secondary"
        >
          <KyumiIcon aria-hidden="true" name="plus" />
          Add Issue
        </KyumiButton>
      )}
      footTrailing={!viewModel.readOnly && !addDisabled && onComposeTask ? (
        // The second verb of the foot (§2.9, H:656), equal width beside Add
        // Issue: it births a Finding titled with the task (R124).
        <KyumiButton
          className="k-mnt-side-card__add-thread"
          onClick={onComposeTask}
          variant="secondary"
        >
          <KyumiIcon aria-hidden="true" name="plus" />
          Task
        </KyumiButton>
      ) : undefined}
      footNote={interaction?.issueClosedNote ? (
        // The close the person made from this list, said once and quietly
        // (smoothness 14): the issue has left the list and this is where it
        // went. It goes on the next bucket switch.
        <span className="k-mnt-side-card__closed-note" role="status">
          Closed
          <span aria-hidden="true">·</span>
          <KyumiButton
            className="k-mnt-side-card__closed-note-verb"
            onClick={() => showBucket('closed')}
            variant="ghost"
          >
            Show closed
          </KyumiButton>
        </span>
      ) : undefined}
      heading="Issues"
      lead={(
        // B3-1: the head is the control, not a label: Open · Closed with
        // each bucket's count, then the Archived glyph and the pin verb at the
        // row's right end (21 "The region head and the list", a2 6A, E1).
        // While a read is out the last counts stay; none has been answered,
        // none shows.
        <IssueListSwitch
          bucket={filter}
          counts={issues.status === 'unavailable' ? null : issueCounts}
          onBucketChange={showBucket}
          slot={interaction?.placePin ? (
            <KyumiIconButton
              className="k-mnt-side-card__issue-pin"
              label="New issue with a pin"
              onClick={() => {
                void interaction.placePin?.()
              }}
            >
              <PinGlyph />
            </KyumiIconButton>
          ) : null}
        />
      )}
      controls={listFilters && interaction?.onIssueFiltersChange ? (
        // Search with one Filter menu beside it (Sort, Kind, Severity,
        // Pins), then the chips (LIST-02, E1). They sit above the scrolling
        // list, so they stay while it scrolls and keep the focus while a
        // filtered read is out.
        <IssueListControls
          filters={listFilters}
          onFiltersChange={interaction.onIssueFiltersChange}
          onPinScopeChange={interaction.onPinScopeChange}
          pinScope={interaction.pinScope ?? 'all'}
          searchRef={searchRef}
        />
      ) : undefined}
    >
      {issues.status === 'pending' ? (
        <IssueLoadingTiles />
      ) : issues.status === 'unavailable' ? (
        <RegionState kind="unavailable" reason={issues.reason} title="Issues unavailable" />
      ) : switching && visibleIssues.length === 0 ? (
        // The rows kept while the next read is out are none: the list is
        // loading, not empty, so neither the no-match line nor an empty
        // bucket's shows before the answer says so (M5).
        <IssueLoadingTiles />
      ) : visibleIssues.length === 0 && listFiltered ? (
        // Search or a filter hides every Issue: the viewer's line and Clear
        // filters, which also returns Pins to All. A kept draft still heads
        // the Open list.
        <>
          {draftTile ? (
            <ul className="k-mnt-side-card__tile-list">
              <li>
                <DraftTile draft={draftTile} onResume={onResumeDraft} onStartAnother={onStartAnother} />
              </li>
            </ul>
          ) : null}
          <IssueListNoMatch onClear={clearListFilters} searchRef={searchRef} />
        </>
      ) : visibleIssues.length === 0 && !draftTile ? (
        filter === 'open' ? (
          // Open has one empty, whether nothing was ever raised or all are
          // closed. The one add control on the surface is the foot verb, so
          // the brick carries no escape of its own.
          <RegionState
            kind="empty"
            reason={`Raise a question, a finding, a blocker or a note. Issues belong to ${revisionName}.`}
            title="No issues yet"
          />
        ) : (
          <RegionState
            escape={(
              <KyumiButton onClick={() => showBucket('open')} variant="secondary">
                Show open issues
              </KyumiButton>
            )}
            kind="empty"
            reason={filter === 'archived'
              ? `Archiving takes an issue out of the list without ending it. None have been archived on ${revisionName}.`
              : `Closing writes the outcome to the record. None have been closed on ${revisionName}.`}
            title={filter === 'archived'
              ? 'Nothing archived on this rev'
              : 'Nothing closed on this rev'}
          />
        )
      ) : (
        <ul
          className="k-mnt-side-card__tile-list"
          data-dimmed={switching ? 'true' : undefined}
          onMouseEnter={listHold.onMouseEnter}
          onMouseLeave={listHold.onMouseLeave}
        >
          {visibleIssues.map((issue, index) => (
            <Fragment key={issue.id}>
              {draftTile && index === draftIndex ? (
                <li>
                  <DraftTile draft={draftTile} onResume={onResumeDraft} onStartAnother={onStartAnother} />
                </li>
              ) : null}
              <li>
                <IssueTile
                  files={viewModel.files.items}
                  openDrafts={viewModel.issues.openDrafts}
                  onOpen={interaction
                    ? (event) => onLayerOpen({
                        kind: 'thread-detail',
                        issueId: issue.id,
                        focusOrigin: focusOrigin(event, `thread:${issue.id}`),
                      })
                    : undefined}
                  selected={issue.id === selectedIssueId}
                  issue={issue}
                />
              </li>
            </Fragment>
          ))}
          {draftTile && draftIndex >= visibleIssues.length ? (
            <li>
              <DraftTile draft={draftTile} onResume={onResumeDraft} onStartAnother={onStartAnother} />
            </li>
          ) : null}
        </ul>
      )}
      {/* The list's end, the side card's one way of getting more (the
          Activity region's): the next page reads as the end comes near, a
          later page's refusal reads its line, and Retry reads it again. */}
      {paging && issues.status !== 'unavailable' ? (
        <ActivityPager
          error={paging.error}
          hasMore={paging.hasMore}
          loading={paging.loading}
          onLoadMore={paging.loadMore}
          quiet={issues.status === 'pending'}
        />
      ) : null}
    </RegionFrame>
  )
}

/** What a row verb wears: a glyph from the set, or one the side card draws. */
type FileVerbGlyph = ReactNode

/**
 * One verb in a row's slot: a 24px `.hit.is-verb` with its spoken label. A
 * dead verb (the sheet's `.s-disabled`) keeps its place, stays focusable so
 * its reason reads as the title, and does nothing when pressed. A verb never
 * reaches the row's own open control: it is a sibling of it, and the click
 * is stopped besides.
 */
function FileRowVerb({
  enabled,
  focusKey,
  glyph,
  label,
  onRun,
  reason,
}: {
  enabled: boolean
  /** Where focus returns when what the verb opened closes. */
  focusKey?: string
  glyph: FileVerbGlyph
  label: string
  onRun: (event: MouseEvent<HTMLButtonElement>) => void
  reason?: string | null
}) {
  const reasonId = useId()
  const deadReason = enabled ? null : reason ?? null
  return (
    <>
      <KyumiIconButton
        aria-describedby={deadReason ? reasonId : undefined}
        aria-disabled={enabled ? undefined : 'true'}
        className="k-mnt-side-card__hit k-mnt-side-card__row-verb"
        data-mnt-focus-key={focusKey}
        label={label}
        onClick={(event) => {
          event.stopPropagation()
          if (!enabled) return
          onRun(event)
        }}
        title={deadReason ?? undefined}
      >
        {glyph}
      </KyumiIconButton>
      {/* The pointer reads the title; a screen reader hears the same reason. */}
      {deadReason ? <span className="sr-only" id={reasonId}>{deadReason}</span> : null}
    </>
  )
}

/**
 * A write verb: live with its run, or dead with the reason it is dead
 * (principle 12), or its place held while the revisions read is on its way
 * (item 9), so the row's name does not re-measure when it lands.
 */
type RowVerb = { run: () => void } | { reason: string } | { reserved: true }

/**
 * The verbs in a row's reserved slot (4A-b, 4A-c), in the frame's order:
 * download, create issue from file, replace, delete. A verb the row does
 * not take is absent; a write the region cannot make now is drawn dead
 * with its reason.
 */
function RowVerbs({
  compose,
  details,
  download,
  fileName,
  remove,
  replace,
}: {
  compose?: () => void
  /** A drawing's detail and Version History, whose row press opens the 2D viewer (item 12). */
  details?: { focusKey: string; open: (event: MouseEvent<HTMLButtonElement>) => void }
  download?: () => void
  fileName: string
  remove?: RowVerb
  replace?: RowVerb
}) {
  if (!compose && !details && !download && !remove && !replace) return null
  const verb = (state: RowVerb, glyph: FileVerbGlyph, label: string) => (
    'reserved' in state
      ? <span aria-hidden="true" className="k-mnt-side-card__hit k-mnt-side-card__row-verb" />
      : (
          <FileRowVerb
            enabled={'run' in state}
            glyph={glyph}
            label={label}
            onRun={'run' in state ? state.run : () => undefined}
            reason={'reason' in state ? state.reason : null}
          />
        )
  )
  return (
    <span className="k-mnt-side-card__row-actions">
      {details ? (
        <FileRowVerb
          enabled
          focusKey={details.focusKey}
          glyph={<KyumiIcon name="more" />}
          label={`Details for ${fileName}`}
          onRun={details.open}
        />
      ) : null}
      {download ? (
        <FileRowVerb enabled glyph={<KyumiIcon name="import" />} label={`Download ${fileName}`} onRun={download} />
      ) : null}
      {compose ? (
        <FileRowVerb enabled glyph={<KyumiIcon name="thread" />} label={`Create issue from ${fileName}`} onRun={compose} />
      ) : null}
      {/* Replace swaps the file; Download's arrow said the opposite (R341). */}
      {replace ? verb(replace, <SwapGlyph />, `Replace ${fileName}`) : null}
      {remove ? verb(remove, <KyumiIcon name="trash" />, `Delete ${fileName}`) : null}
    </span>
  )
}

function fileRowSub(file: MasterNodeTreeCheckinFile): string {
  if (file.sizeBytes === null || file.sizeBytes === undefined) {
    return `${shortDate(file.createdAt)} · ${fileTypeLabel(file)}`
  }
  return [
    file.uploaderName ? shortName(file.uploaderName) : null,
    shortDate(file.createdAt),
    fileSizeLabel(file.sizeBytes),
  ].filter(Boolean).join(' · ')
}

function relatedRowSub(file: MasterNodeTreeRelatedFile): string {
  return [
    relatedClassificationLabel(file.classification),
    shortDate(file.associatedAt),
    fileSizeLabel(file.sizeBytes),
  ].filter(Boolean).join(' · ')
}

/**
 * A related file may be of any type (R334): the three the app renders keep
 * their own glyphs, and every other name wears its extension family's.
 */
function RelatedFileGlyph({ file }: {
  file: Pick<MasterNodeTreeRelatedFile, 'fileName' | 'fileType'>
}) {
  const name = fileGlyphName(file)
  return name ? <KyumiIcon aria-hidden="true" name={name} /> : <ImageGlyph />
}

/**
 * A row waiting to go up wears its extension family's glyph, as its related
 * row will once it lands: the type it is created as is read the same way.
 */
function UploadFileGlyph({ fileName }: { fileName: string }) {
  const name = fileGlyphName({ fileName, fileType: fileTypeForUpload({ name: fileName }) })
  return name ? <KyumiIcon aria-hidden="true" name={name} /> : <ImageGlyph />
}

function uploadStatusLine(item: MasterNodeTreeRelatedUploadItem): string {
  if (item.status === 'queued') return 'Waiting'
  if (item.status === 'uploading') {
    return `Uploading · ${fileSizeLabel(item.bytesSent)} of ${fileSizeLabel(item.sizeBytes)}`
  }
  if (item.status === 'associating' || item.status === 'awaiting-arrival') return 'Adding to Related…'
  if (item.status === 'complete') return `${fileSizeLabel(item.sizeBytes)} · uploaded`
  return item.error ?? 'Upload could not be completed.'
}

function UploadBatchRow({
  item,
  sideCardData,
}: {
  item: MasterNodeTreeRelatedUploadItem
  sideCardData: MasterNodeTreeSideCardDataInteraction
}) {
  const removable = item.status !== 'complete'
  return (
    <div
      className="k-mnt-side-card__file-row k-mnt-side-card__upload-row"
      data-status={item.status}
      style={{ '--k-upload-progress': `${item.percent}%` } as CSSProperties}
    >
      {/* A waiting row wears what its file will wear (R334). */}
      <span className="k-mnt-side-card__row-glyph">
        <UploadFileGlyph fileName={item.fileName} />
      </span>
      <span className="k-mnt-side-card__row-2l">
        <span className="k-mnt-side-card__row-label">{item.fileName}</span>
        <span className="k-mnt-side-card__row-sub">{uploadStatusLine(item)}</span>
      </span>
      {item.status === 'uploading' ? (
        <span
          aria-label={`Upload progress for ${item.fileName}`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={item.percent}
          className="sr-only"
          role="progressbar"
        />
      ) : null}
      {item.status === 'uploading' ? (
        <span className="k-mnt-side-card__count">{item.percent}%</span>
      ) : null}
      {removable ? (
        <span className="k-mnt-side-card__upload-row-actions">
          {item.retryable ? (
            <KyumiButton onClick={() => sideCardData.related.uploadBatch.retry(item.clientId)} variant="ghost">
              Retry
            </KyumiButton>
          ) : null}
          <KyumiButton onClick={() => sideCardData.related.uploadBatch.remove(item.clientId)} variant="ghost">
            {item.status === 'upload-failed' || item.status === 'associate-failed' ? 'Dismiss' : 'Cancel'}
          </KyumiButton>
        </span>
      ) : null}
    </div>
  )
}

/**
 * An empty 2D/3D slot (R248): it reads "No model" or "No drawing" with
 * nothing else, and takes a file where one may land.
 */
function EmptySlotRow({ onPick, slot }: { onPick?: () => void; slot: MasterNodeTreeSlot }) {
  const glyph = (
    <span className="k-mnt-side-card__row-glyph">
      <KyumiIcon aria-hidden="true" name={slot === 'model' ? 'part' : 'drawing'} />
    </span>
  )
  const label = <span className="k-mnt-side-card__row-label">{slot === 'model' ? 'No model' : 'No drawing'}</span>
  return (
    <div
      className="k-mnt-side-card__file-row k-mnt-side-card__file-row--empty"
      data-pickable={onPick ? true : undefined}
      data-slot={slot}
    >
      {onPick ? (
        <button
          aria-label={`2D/3D files, no ${slot === 'model' ? 'model' : 'drawing'}`}
          className="k-mnt-side-card__file-open"
          onClick={onPick}
          type="button"
        >
          {glyph}
          {label}
        </button>
      ) : (
        <>
          {glyph}
          {label}
        </>
      )}
    </div>
  )
}

/**
 * One file row: the open control fills the row and the verb slot sits
 * beside it, laid out at rest and revealed on hover and focus, so nothing
 * moves.
 */
function FileRow({
  file,
  glyph,
  onLayerOpen,
  onOpen,
  onRetryProcessing,
  processing = null,
  sub,
  verbs,
}: {
  file: { fileId: string; fileVersionId: string; fileName: string }
  glyph: ReactNode
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
  /** The row's press in place of its detail: a drawing opens the viewer in 2D (R73). */
  onOpen?: (focusOrigin: MasterNodeTreeFocusOrigin) => void
  /** Queues a failed file's processing again (R166). */
  onRetryProcessing?: () => void
  /** A model or drawing's processing, read on the tile; a failure blocks nothing. */
  processing?: MasterNodeTreeFileProcessing | null
  sub: string
  verbs: ReactNode
}) {
  const key = `file:${file.fileId}:${file.fileVersionId}`
  const state = processing?.state ?? null
  const line = state === 'failed' ? 'Processing failed' : state === 'running' ? 'Processing' : sub
  return (
    <>
    <div className="k-mnt-side-card__file-row" data-processing={state ?? undefined}>
      <button
        aria-label={onOpen ? `Open ${file.fileName} in 2D` : `Open details for ${file.fileName}`}
        className="k-mnt-side-card__file-open"
        data-mnt-focus-key={key}
        onClick={(event) => {
          if (onOpen) {
            onOpen(focusOrigin(event, key))
            return
          }
          onLayerOpen({
            kind: 'file-detail',
            fileId: file.fileId,
            fileVersionId: file.fileVersionId,
            focusOrigin: focusOrigin(event, key),
          })
        }}
        type="button"
      >
        <span className="k-mnt-side-card__row-glyph">{glyph}</span>
        <span className="k-mnt-side-card__row-2l">
          <span className="k-mnt-side-card__row-label">{file.fileName}</span>
          <span className="k-mnt-side-card__row-sub">{line}</span>
        </span>
      </button>
      {verbs}
      {/* Retry stays in view at the row's end, past the reserved verb slot;
          it holds while the start is on its way (item 2). */}
      {state === 'failed' && onRetryProcessing ? (
        <span className="k-mnt-side-card__upload-row-actions k-mnt-side-card__processing-retry">
          <KyumiButton
            aria-label={processing?.retrying ? `Retrying processing ${file.fileName}` : `Retry processing ${file.fileName}`}
            disabled={processing?.retrying}
            onClick={onRetryProcessing}
            variant="ghost"
          >
            {processing?.retrying ? 'Retrying…' : 'Retry'}
          </KyumiButton>
        </span>
      ) : null}
    </div>
    {processing?.line ? <p className="k-mnt-side-card__row-alert" role="alert">{processing.line}</p> : null}
    </>
  )
}

/** A model or drawing's processing as the tile reads it (R166). */
interface MasterNodeTreeFileProcessing {
  state: 'running' | 'failed'
  retrying: boolean
  /** Why a start the client made failed, read under the tile. */
  line: string | null
}

function draftRowSub(file: DraftFile): string {
  return [
    shortDate(file.addedAt),
    fileTypeLabel({ fileName: file.fileName, mimeType: '' }),
  ].filter(Boolean).join(' · ')
}

function FileGroupHead({ count, label }: { count: number; label: string }) {
  return (
    <h3 aria-label={`${label} ${count}`} className="k-mnt-side-card__row-group">
      <span>{label}</span>
      <span className="k-mnt-side-card__count">{count}</span>
    </h3>
  )
}

/**
 * Where the shown files stand for a write (the spec's states; R28, R74,
 * R196, R239, R336): an open draft or an open first revision takes files; a
 * draft in review is locked; a released revision, and the first one once
 * frozen, is read
 * only. Until the revisions read says which, nothing is offered or greyed
 * (principle 13).
 */
type FilesStanding =
  | { kind: 'open' }
  | { kind: 'locked' }
  | { kind: 'frozen'; revisionNumber: number; latest: boolean }
  | { kind: 'unknown' }

/**
 * The foot's Upload File: one row per destination, each live or dead with
 * its reason, full width above the button with the prototype's glyphs
 * (item 14, R278).
 */
function UploadRouter({ model, related }: { model: RowVerb; related: RowVerb }) {
  const reasonId = useId()
  const row = (state: RowVerb, glyph: KyumiGlyphName, label: string, key: string) => {
    const reason = 'reason' in state ? state.reason : null
    return (
      <>
        <KyumiMenuItem
          aria-describedby={reason ? `${reasonId}-${key}` : undefined}
          disabled={!('run' in state)}
          nativeButton
          onClick={() => { if ('run' in state) state.run() }}
          render={<button type="button" />}
          title={reason ?? undefined}
        >
          <KyumiIcon aria-hidden="true" name={glyph} />
          <span>{label}</span>
        </KyumiMenuItem>
        {reason ? <span className="sr-only" id={`${reasonId}-${key}`}>{reason}</span> : null}
      </>
    )
  }
  return (
    <KyumiMenu>
      <KyumiMenuTrigger render={(
        <KyumiButton className="k-mnt-side-card__upload-file" variant="secondary">
          <KyumiIcon aria-hidden="true" name="plus" />
          Upload File
        </KyumiButton>
      )} />
      <KyumiMntMenuContent
        align="start"
        aria-label="Upload destination"
        className="k-mnt-side-card__upload-menu"
        side="top"
      >
        {row(model, 'part', '2D/3D files', 'model')}
        {row(related, 'attach', 'Related files', 'related')}
      </KyumiMntMenuContent>
    </KyumiMenu>
  )
}

function FilesRegion({
  onOpenRelatedUpload,
  onComposeFromFile,
  onLayerOpen,
  onOpenDrawing,
  sideCardData,
  viewModel,
}: {
  /**
   * Opens the compose takeover about one of this revision's files (6C-c):
   * the ABOUT chip carries it and Finding is pre-selected. The row's
   * "create thread" verb calls it.
   */
  onComposeFromFile?: (fileVersionId: string) => void
  onOpenRelatedUpload: () => void
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
  /** A drawing row's press opens the viewer in 2D (R73); absent, it opens the detail. */
  onOpenDrawing?: (file: { fileId: string; fileVersionId: string }, focusOrigin?: MasterNodeTreeFocusOrigin) => void
  sideCardData?: MasterNodeTreeSideCardDataInteraction
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const { files } = viewModel
  const draftFiles = files.draft ?? null
  const shownDraft = draftFiles?.draft ?? null
  const slotFiles = sideCardData?.slots ?? null
  const picker = useSlotFilePicker(slotFiles)
  const [removeRelated, setRemoveRelated] = useState<MasterNodeTreeRelatedFile | null>(null)
  const [removal, setRemoval] = useState<{
    removal: MasterNodeTreeFileRemoval
    fileName: string
    from: string
  } | null>(null)
  // The file authority is the project's (files.write, part.edit_members),
  // projected by the host; without either the region is read, not written.
  const authority = sideCardData?.related.authority
  const canWrite = authority?.canUploadAndAssociate === true
  const canRemove = authority?.canRemove === true
  const writer = canWrite || canRemove
  const revisionNumber = masterNodeTreeRevisionNumber(viewModel.revision)
  const standing: FilesStanding = shownDraft?.state === 'in_review'
    ? { kind: 'locked' }
    : slotFiles?.target
      ? { kind: 'open' }
      : !draftFiles && files.editable === false && revisionNumber !== null
        ? { kind: 'frozen', revisionNumber, latest: !viewModel.isHistorical }
        : { kind: 'unknown' }
  // The revisions read is on its way (item 9): the chip, the foot and the
  // verb cells hold their space, so nothing re-measures when it lands.
  const awaitingRead = standing.kind === 'unknown' && !draftFiles && files.editable === null
  const frozenLine = (group: '2d3d' | 'related') => (
    standing.kind !== 'frozen' ? null : filesFrozenLine(group, standing.revisionNumber)
  )
  const writeVerb = (
    group: '2d3d' | 'related',
    allowed: boolean,
    deniedReason: string | null | undefined,
    run: (() => void) | null,
  ): RowVerb | undefined => {
    if (!writer) return undefined
    if (standing.kind === 'locked') return { reason: FILES_LOCKED_LINE }
    if (standing.kind === 'frozen') return { reason: frozenLine(group)! }
    if (awaitingRead) return { reserved: true }
    if (standing.kind !== 'open' || !run) return undefined
    return allowed ? { run } : { reason: deniedReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON }
  }
  const replaceVerb = (run: (() => void) | null) => (
    writeVerb('2d3d', canWrite, authority?.uploadDisabledReason, run)
  )
  const removeVerb = (group: '2d3d' | 'related', run: (() => void) | null) => (
    writeVerb(group, canRemove, authority?.removeDisabledReason, run)
  )
  const pick = standing.kind === 'open' && canWrite ? picker.open : undefined
  // A model or drawing's processing (R166): the tile reads it, and a
  // failure offers Retry and blocks nothing else.
  const processingOf = (file: { fileVersionId: string }): MasterNodeTreeFileProcessing | null => {
    const kickoff = files.processing?.kickoffs?.get(file.fileVersionId)
    if (kickoff) {
      return {
        state: 'failed',
        retrying: kickoff.status === 'retrying',
        line: kickoff.status === 'failed' ? kickoff.line : null,
      }
    }
    const status = files.processing?.statuses.get(file.fileVersionId)
    return status === 'queued' || status === 'processing' ? { state: 'running', retrying: false, line: null }
      : status === 'failed' ? { state: 'failed', retrying: false, line: null }
        : null
  }
  const retryProcessing = (file: { fileVersionId: string; fileType: WireFileType }) => (
    files.processing ? () => files.processing?.retry(file) : undefined
  )
  // A drawing's press opens the viewer in its 2D mode on that PDF (R73,
  // the spec's scenario); its verbs stay in the row's slot.
  const openDrawing = (file: { fileId: string; fileVersionId: string; fileType: WireFileType }) => (
    onOpenDrawing && file.fileType === 'pdf'
      ? (origin: MasterNodeTreeFocusOrigin) => onOpenDrawing(file, origin)
      : undefined
  )
  // Its detail and Version History stay one press away, in the verb slot (item 12).
  const drawingDetails = (file: { fileId: string; fileVersionId: string; fileType: WireFileType }) => {
    if (!openDrawing(file)) return undefined
    const focusKey = `details:${file.fileId}:${file.fileVersionId}`
    return {
      focusKey,
      open: (event: MouseEvent<HTMLButtonElement>) => onLayerOpen({
        kind: 'file-detail',
        fileId: file.fileId,
        fileVersionId: file.fileVersionId,
        focusOrigin: focusOrigin(event, focusKey),
      }),
    }
  }
  // The head names what the card shows (4A-a): the draft's pair, or the
  // revision from the same number the head's revision trigger reads; with
  // neither it keeps the region's own name rather than inventing one.
  const heading = draftFiles
    ? shownDraft ? `Draft ${draftPair(shownDraft)}` : 'Files'
    : revisionNumber === null ? 'Files' : `Rev ${revisionNumber}`
  const download = sideCardData
    ? (fileVersionId: string) => {
        void sideCardData.download.downloadFile({ fileVersionId }).catch((cause) => {
          toast.error(cause instanceof Error ? cause.message : 'Could not download this file.')
        })
      }
    : undefined
  // A related row lands on the open draft, or on an open first revision once it
  // holds a model or drawing: an empty one has no Check-in to hang it on
  // (contract §4.2).
  const relatedOpen = standing.kind === 'open'
    && (slotFiles?.target === 'draft' || viewModel.revision.status === 'ready')
  const uploadButton = (
    <KyumiButton
      className="k-mnt-side-card__upload-file"
      disabled={!canWrite}
      onClick={() => pick?.()}
      title={canWrite ? undefined : authority?.uploadDisabledReason ?? undefined}
      variant="secondary"
    >
      <KyumiIcon aria-hidden="true" name="plus" />
      Upload File
    </KyumiButton>
  )
  const foot = !writer
    ? viewModel.readOnly
      ? <span className="k-mnt-side-card__foot-note">You have view access to this {viewModel.sharedNodeAccess ? 'shared node' : 'project'}.</span>
      : undefined
    : awaitingRead
      ? (
          <KyumiButton aria-hidden="true" className="k-mnt-side-card__upload-file k-mnt-side-card__reserved" tabIndex={-1} variant="secondary">
            <KyumiIcon aria-hidden="true" name="plus" />
            Upload File
          </KyumiButton>
        )
    : standing.kind === 'locked'
      ? <span className="k-mnt-side-card__foot-note">{FILES_LOCKED_LINE}</span>
      // A region stamped read-only offers no upload at all (wave 1 walk
      // item 3); the foot says why in words, as the locked line does, and
      // holds the foot's place so the region does not jump when it lands.
      : standing.kind === 'frozen'
        ? <span className="k-mnt-side-card__foot-note">{`${frozenLine('related')}.`}</span>
        : standing.kind === 'open'
          ? relatedOpen
            ? (
                <UploadRouter
                  model={canWrite ? { run: () => pick?.() } : { reason: authority?.uploadDisabledReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON }}
                  related={canWrite ? { run: onOpenRelatedUpload } : { reason: authority?.uploadDisabledReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON }}
                />
              )
            : uploadButton
          : undefined
  const frame = {
    bodyClassName: 'k-mnt-side-card__files-body',
    flush: true,
    foot,
    heading,
    label: 'Files',
    trailing: standing.kind === 'frozen' ? (
      <span className="k-mnt-side-card__spec" title={frozenLine('2d3d')!}>read-only</span>
    ) : awaitingRead ? (
      <span aria-hidden="true" className="k-mnt-side-card__spec k-mnt-side-card__reserved">read-only</span>
    ) : undefined,
  }
  const surfaces = (
    <>
      {slotFiles ? picker.input : null}
      {slotFiles ? <ReplaceSlotConfirm slots={slotFiles} /> : null}
      {removal && slotFiles ? (
        <RemoveFileConfirm
          fileName={removal.fileName}
          from={removal.from}
          onCancel={() => setRemoval(null)}
          onConfirm={async () => {
            await slotFiles.remove(removal.removal)
            setRemoval(null)
          }}
        />
      ) : null}
    </>
  )
  const slotUpload = (slot: MasterNodeTreeSlot) => {
    const upload = slotFiles?.uploads[slot]
    return upload && slotFiles ? <SlotUploadRow key={`upload:${slot}`} slot={slot} slots={slotFiles} upload={upload} /> : null
  }
  // The Related batch's rows still on their way, on a draft as on a revision
  // (item 6): a row gives way once the read holds its version.
  const pendingUploadsBeside = (landed: readonly { fileVersionId: string }[]) => {
    const versions = new Set(landed.map((file) => file.fileVersionId))
    return sideCardData?.related.uploadBatch.items.filter((item) => (
      item.status !== 'complete' && (!item.fileVersionId || !versions.has(item.fileVersionId))
    )) ?? []
  }
  const uploadBatchStatus = sideCardData && sideCardData.related.uploadBatch.total > 0 ? (
    <span aria-live="polite" className="sr-only" role="status">
      {sideCardData.related.uploadBatch.completed} of {sideCardData.related.uploadBatch.total} uploaded
    </span>
  ) : null
  // A pick the region did not take reads here, in the region (item 10).
  const notice = slotFiles?.notice ? (
    <p className="k-mnt-side-card__files-notice" role="alert">{slotFiles.notice}</p>
  ) : null

  if (draftFiles) {
    if (!shownDraft) {
      return (
        <RegionFrame {...frame}>
          {draftFiles.status === 'unavailable' ? (
            <RegionState
              escape={draftFiles.retry ? (
                <KyumiButton onClick={() => { void draftFiles.retry?.() }} variant="secondary">
                  Retry
                </KyumiButton>
              ) : undefined}
              kind="unavailable"
              title="Could not load this draft's files."
            />
          ) : (
            <RegionState kind="loading" title="Loading files…" />
          )}
        </RegionFrame>
      )
    }
    // The shown draft's files (R263): each 2D/3D slot reads the draft's own
    // file, else the from-revision's file it keeps, else the empty slot;
    // Related lists the draft's rows, the carried ones included.
    const slots = masterNodeTreeDraftSlots(shownDraft)
    const draftPendingUploads = pendingUploadsBeside(slots.related)
    const removeRow = (file: DraftFile) => () => setRemoval({
      removal: { kind: 'draft-row', rowId: file.id },
      fileName: file.fileName,
      from: 'this draft',
    })
    const draftRow = (file: DraftFile, replace: RowVerb | undefined, group: '2d3d' | 'related') => (
      <FileRow
        file={file}
        glyph={<RelatedFileGlyph file={file} />}
        key={file.id}
        onLayerOpen={onLayerOpen}
        onOpen={file.slot === 'drawing' ? openDrawing(file) : undefined}
        onRetryProcessing={group === '2d3d' ? retryProcessing(file) : undefined}
        processing={group === '2d3d' ? processingOf(file) : null}
        sub={draftRowSub(file)}
        verbs={(
          <RowVerbs
            details={file.slot === 'drawing' ? drawingDetails(file) : undefined}
            download={download ? () => download(file.fileVersionId) : undefined}
            fileName={file.fileName}
            remove={removeVerb(group, slotFiles ? removeRow(file) : null)}
            replace={replace}
          />
        )}
      />
    )
    const slotRows = (slot: MasterNodeTreeDraftSlot) => {
      const upload = slotUpload(slot.slot)
      const replace = replaceVerb(pick ? () => pick(slot.slot) : null)
      if (slot.own.length > 0) return [...slot.own.map((file) => draftRow(file, replace, '2d3d')), upload]
      if (slot.kept) {
        const kept = slot.kept
        return [(
          <FileRow
            file={kept}
            glyph={<RelatedFileGlyph file={kept} />}
            key={`kept:${kept.fileVersionId}`}
            onLayerOpen={onLayerOpen}
            onOpen={slot.slot === 'drawing' ? openDrawing(kept) : undefined}
            onRetryProcessing={retryProcessing(kept)}
            processing={processingOf(kept)}
            sub={`kept from Rev ${shownDraft.fromRevision}`}
            verbs={(
              <RowVerbs
                details={slot.slot === 'drawing' ? drawingDetails(kept) : undefined}
                download={download ? () => download(kept.fileVersionId) : undefined}
                fileName={kept.fileName}
                replace={replace}
              />
            )}
          />
        ), upload]
      }
      return upload ?? <EmptySlotRow onPick={pick ? () => pick(slot.slot) : undefined} slot={slot.slot} />
    }
    return (
      <RegionFrame {...frame}>
        {notice}
        <FileGroupHead
          count={masterNodeTreeDraftSlotCount(slots.model) + masterNodeTreeDraftSlotCount(slots.drawing)}
          label="2D/3D"
        />
        <div className="k-mnt-side-card__file-list k-mnt-side-card__file-list--native">
          {slotRows(slots.model)}
          {slotRows(slots.drawing)}
        </div>
        <FileGroupHead count={slots.related.length + draftPendingUploads.length} label="Related" />
        {uploadBatchStatus}
        <div className="k-mnt-side-card__related-list">
          {draftPendingUploads.map((item) => (
            <UploadBatchRow item={item} key={item.clientId} sideCardData={sideCardData!} />
          ))}
          {slots.related.length > 0 ? (
            <div className="k-mnt-side-card__file-list">
              {slots.related.map((file) => draftRow(file, undefined, 'related'))}
            </div>
          ) : null}
        </div>
        {surfaces}
      </RegionFrame>
    )
  }
  if (files.status === 'pending') {
    return <RegionFrame {...frame}><RegionState kind="loading" title="Loading files…" /></RegionFrame>
  }
  if (files.status === 'unavailable') {
    return (
      <RegionFrame {...frame}>
        <RegionState kind="unavailable" reason={files.reason} title="Files unavailable" />
      </RegionFrame>
    )
  }

  const native = nativeFilesInOrder(files.items)
  const related = [...(files.related ?? [])].toSorted((left, right) => (
    new Date(right.associatedAt).getTime() - new Date(left.associatedAt).getTime()
  ))
  const pendingUploads = pendingUploadsBeside(related)
  const nativeRow = (file: MasterNodeTreeCheckinFile) => (
    <FileRow
      file={file}
      glyph={<FileTypeGlyph file={file} />}
      key={file.fileVersionId}
      onLayerOpen={onLayerOpen}
      onOpen={file.role === 'drawing' ? openDrawing(file) : undefined}
      onRetryProcessing={retryProcessing(file)}
      processing={processingOf(file)}
      sub={fileRowSub(file)}
      verbs={(
        <RowVerbs
          compose={!viewModel.readOnly && onComposeFromFile && file.fileDeletedAt === null
            ? () => onComposeFromFile(file.fileVersionId)
            : undefined}
          details={file.role === 'drawing' ? drawingDetails(file) : undefined}
          download={file.canDownload === true && download ? () => download(file.fileVersionId) : undefined}
          fileName={file.fileName}
          remove={removeVerb('2d3d', slotFiles?.target === 'first-revision'
            ? () => setRemoval({
                removal: { kind: 'first-revision', fileId: file.fileId },
                fileName: file.fileName,
                // The node's own first revision, which is Rev 1 only for a
                // node born there (R336).
                from: revisionNumber === null ? 'this revision' : `Rev ${revisionNumber}`,
              })
            : null)}
          replace={replaceVerb(pick ? () => pick(file.role) : null)}
        />
      )}
    />
  )
  // Both slots always show (R248): the model first, then the drawing; an
  // empty one reads its own name.
  const slotRows = (slot: MasterNodeTreeSlot) => {
    const upload = slotUpload(slot)
    const rows = native.filter((file) => file.role === slot)
    return rows.length > 0
      ? [...rows.map(nativeRow), upload]
      : upload ?? <EmptySlotRow onPick={pick ? () => pick(slot) : undefined} slot={slot} />
  }

  return (
    <RegionFrame {...frame}>
      {notice}
      <FileGroupHead count={native.length} label="2D/3D" />
      <div className="k-mnt-side-card__file-list k-mnt-side-card__file-list--native">
        {slotRows('model')}
        {slotRows('drawing')}
      </div>
      <FileGroupHead count={related.length + pendingUploads.length} label="Related" />
      {uploadBatchStatus}
      <div className="k-mnt-side-card__related-list">
        {pendingUploads.map((item) => (
          <UploadBatchRow item={item} key={item.clientId} sideCardData={sideCardData!} />
        ))}
        {related.length > 0 ? (
          <div className="k-mnt-side-card__file-list">
            {related.map((file) => (
              <FileRow
                file={file}
                glyph={<RelatedFileGlyph file={file} />}
                key={file.associationId}
                onLayerOpen={onLayerOpen}
                sub={relatedRowSub(file)}
                verbs={(
                  <RowVerbs
                    download={file.canDownload === true && download ? () => download(file.fileVersionId) : undefined}
                    fileName={file.fileName}
                    remove={removeVerb('related', relatedOpen ? () => setRemoveRelated(file) : null)}
                  />
                )}
              />
            ))}
          </div>
        ) : null}
      </div>
      {removeRelated && sideCardData ? (
        <RemoveFileConfirm
          fileName={removeRelated.fileName}
          from="Related"
          onCancel={() => setRemoveRelated(null)}
          onConfirm={async () => {
            await sideCardData.related.remove({
              associationId: removeRelated.associationId,
              fileVersionId: removeRelated.fileVersionId,
            })
            setRemoveRelated(null)
          }}
        />
      ) : null}
      {surfaces}
    </RegionFrame>
  )
}

interface WhereUsedRow {
  key: string
  label: string
  sub: string | null
  /** The parent's kind; a path the host cannot place names no parent, so none. */
  kind: MasterNodeTreeNodeKind | null
  /** The rows of this place in the tree; the click selects the first. */
  paths: readonly string[]
}

/**
 * The rows of Where used (2A-b; R190): one per place of the node, its
 * parent's glyph, name and number, and no figure: the revision the place
 * shows would read as the parent's own, and the parent gets no signal (R251).
 * A path the host could not place (or every path, when the host names no
 * places at all) keeps a row of its own: its last segment for a label over
 * the path.
 */
function whereUsedRows(structure: MasterNodeTreeStructureRegionModel): WhereUsedRow[] {
  const rows: WhereUsedRow[] = []
  const placed = new Set<string>()
  for (const place of structure.parents ?? []) {
    for (const path of place.occurrencePaths) placed.add(path)
    rows.push({
      key: `usage:${place.usageId}`,
      label: place.parentName,
      sub: place.parentPartNumber,
      kind: place.parentKind,
      paths: place.occurrencePaths,
    })
  }
  for (const path of structure.occurrencePaths) {
    if (placed.has(path)) continue
    rows.push({
      key: `path:${path}`,
      label: path.split(/[./]/).filter(Boolean).at(-1) ?? path,
      sub: path,
      kind: null,
      paths: [path],
    })
  }
  return rows
}

function StructureRegion({
  onOccurrenceSelect,
  viewModel,
}: {
  onOccurrenceSelect: (occurrencePath: string) => void
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const { occurrencePaths, selectedOccurrencePath, currentStatus } = viewModel.structure
  // The head says "Where used" and nothing more; the body runs flush so the
  // rows' padded column sits under it as the file rows do.
  const frame = { flush: true, heading: 'Where used' }
  if (currentStatus === 'pending') {
    return (
      <RegionFrame {...frame}>
        <RegionState kind="loading" title="Loading current structure…" />
      </RegionFrame>
    )
  }
  if (currentStatus === 'unavailable') {
    return (
      <RegionFrame {...frame}>
        <RegionState kind="unavailable" title="Current structure is unavailable." />
      </RegionFrame>
    )
  }
  if (occurrencePaths.length === 0) {
    return (
      <RegionFrame {...frame}>
        <RegionState
          kind="empty"
          reason="This is a top-level node."
          title="Used nowhere"
        />
      </RegionFrame>
    )
  }
  // The row keeps its hover and its click (owner ruling; the frame drew it
  // inert) and carries no menu. A selected occurrence marks its parent's row.
  return (
    <RegionFrame {...frame}>
      <div className="k-mnt-side-card__where-used">
        {whereUsedRows(viewModel.structure).map((row) => (
          <KyumiRow
            className="k-mnt-side-card__where-used-row"
            data-occurrence-path={row.paths[0]}
            key={row.key}
            onClick={() => onOccurrenceSelect(row.paths[0]!)}
            selected={selectedOccurrencePath !== null && row.paths.includes(selectedOccurrencePath)}
          >
            <span className="k-mnt-side-card__row-glyph">
              {row.kind ? <MasterNodeTreeKindGlyph kind={row.kind} /> : null}
            </span>
            <span className="k-mnt-side-card__row-2l">
              <span className="k-mnt-side-card__row-label">{row.label}</span>
              {row.sub ? <span className="k-mnt-side-card__row-sub">{row.sub}</span> : null}
            </span>
          </KyumiRow>
        ))}
      </div>
    </RegionFrame>
  )
}

/**
 * The note a ledger tile shows (3A-a), clamped at two lines. Only a note the
 * clamp truncates becomes the expand affordance: the text itself is then the
 * control, `aria-expanded` saying which way it stands. The overflow is
 * measured, so a note that fits is plain text and no control at all.
 */
function LedgerNote({ text }: { text: string }) {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  useLayoutEffect(() => {
    if (!element || expanded) return undefined
    let active = true
    const measure = () => {
      if (active) setOverflows(element.scrollHeight > element.clientHeight)
    }
    queueMicrotask(measure)
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        active = false
      }
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [element, expanded, text])
  if (!overflows) {
    return <span className="k-mnt-side-card__ledger-note" ref={setElement}>{text}</span>
  }
  return (
    <button
      aria-expanded={expanded}
      className="k-mnt-side-card__ledger-note k-mnt-side-card__ledger-note--toggle"
      onClick={() => setExpanded((value) => !value)}
      ref={setElement}
      type="button"
    >
      {text}
    </button>
  )
}

/** One item of the ledger, an entry or an attempt, as the tile reads it. */
interface LedgerItem {
  key: string
  focusKey: string
  label: string
  /** The ruled `.standing`: "Latest" on the current entry, the outcome on an attempt. */
  standing: string | null
  archived: boolean
  archiveReason: string | null
  at: string
  note: string | null
  author: string | null
  /** "from Rev 2", when the draft came from a revision older than the one before (R144). */
  fromRevision: number | null
  /** The revision the card shows; the open hit carries it as `aria-current`. */
  selected: boolean
  layer: Extract<MasterNodeTreeSideCardLayer, { kind: 'revision-detail' }>
  /** The comparison candidate the entry maps to, when the region compares. */
  candidate: { label: string; revision: MasterNodeTreeComparisonRevision } | null
}

/**
 * The ledger tile (3A-a): the head row of label, standing, tag, date and the
 * open-detail hit; the note when there is one; the author on the sub line.
 * The tile is inert, the hit is the one opener; while comparing, the pick
 * control leads the head and a picked tile takes the selected ground.
 */
function LedgerTile({
  comparison,
  item,
  onLayerOpen,
}: {
  comparison?: MasterNodeTreeHistoryComparisonInteraction
  item: LedgerItem
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
}) {
  const comparing = comparison?.active ? comparison : null
  const candidate = comparing ? item.candidate : null
  const picked = comparing && candidate
    ? comparing.selection.revisions.some((selected) => (
        selected.partId === candidate.revision.partId
        && selected.nodeId === candidate.revision.nodeId
        && selected.checkinId === candidate.revision.checkinId
      ))
    : false
  return (
    <li className="k-mnt-side-card__ledger-item">
      <span aria-hidden="true" className="k-mnt-side-card__ledger-rail">
        <span className="k-mnt-side-card__ledger-dot" />
        <span className="k-mnt-side-card__ledger-line" />
      </span>
      <div className="k-mnt-side-card__ledger-cell">
        <article
          className="k-mnt-side-card__tile k-mnt-side-card__tile--ledger"
          data-selected={picked ? 'true' : undefined}
        >
          <div className="k-mnt-side-card__ledger-head">
            {comparing && candidate ? (
              <button
                aria-label={`${picked ? 'Remove' : 'Select'} ${candidate.label} ${picked ? 'from' : 'for'} comparison`}
                aria-pressed={picked}
                className="k-mnt-side-card__ledger-pick"
                onClick={() => comparing.onToggle(candidate.revision)}
                type="button"
              />
            ) : null}
            <span className="k-mnt-side-card__ledger-label">{item.label}</span>
            {item.standing ? (
              <span className="k-mnt-side-card__standing">{item.standing}</span>
            ) : null}
            {item.archived ? (
              <span className="k-mnt-side-card__tag" title={item.archiveReason ?? undefined}>
                Archived
              </span>
            ) : null}
            <span className="k-mnt-side-card__row-sub k-mnt-side-card__ledger-date">
              <time dateTime={item.at}>{masterNodeTreeShortDate(item.at)}</time>
            </span>
            <KyumiIconButton
              aria-current={item.selected ? 'true' : undefined}
              className="k-mnt-side-card__hit k-mnt-side-card__ledger-open"
              data-mnt-focus-key={item.focusKey}
              label={`Open details for ${item.label}${item.archived ? ', archived' : ''}`}
              onClick={(event) => onLayerOpen({
                ...item.layer,
                focusOrigin: focusOrigin(event, item.focusKey),
              })}
            >
              <KyumiIcon name="chevron" />
            </KyumiIconButton>
          </div>
          {item.note ? <LedgerNote text={item.note} /> : null}
          {item.author || item.fromRevision !== null ? (
            <span className="k-mnt-side-card__row-sub k-mnt-side-card__ledger-author">
              {[
                item.author ? shortName(item.author) : null,
                item.fromRevision !== null ? `from Rev ${item.fromRevision}` : null,
              ].filter(Boolean).join(' · ')}
            </span>
          ) : null}
        </article>
      </div>
    </li>
  )
}

function HistoryRegion({
  comparison,
  hideArchived,
  onHideArchivedChange,
  onLayerOpen,
  viewModel,
}: {
  comparison?: MasterNodeTreeHistoryComparisonInteraction
  hideArchived: boolean
  onHideArchivedChange: (hideArchived: boolean) => void
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const { history } = viewModel
  const hasArchived = history.entries.some((entry) => entry.archived)
    || history.attempts.some((attempt) => attempt.archived)
  const visibleEntries = hideArchived
    ? history.entries.filter((entry) => !entry.archived)
    : history.entries
  const visibleAttempts = hideArchived
    ? history.attempts.filter((attempt) => !attempt.archived)
    : history.attempts
  // The ledger reads newest first: the entries in the lineage order they
  // arrive in, then the attempts by the time they were checked in.
  const items: LedgerItem[] = [
    ...visibleEntries.map((entry): LedgerItem => {
      const candidate = comparison?.candidates.find(({ revision }) => (
        revision.nodeId === entry.nodeId
      )) ?? null
      return {
        key: `history:${entry.nodeId}`,
        focusKey: `history:${entry.nodeId}`,
        label: masterNodeTreeLedgerLabel(entry),
        standing: entry.isCurrent ? 'Latest' : null,
        archived: entry.archived,
        archiveReason: entry.archiveReason,
        at: entry.createdAt,
        note: entry.record?.note ?? null,
        author: entry.authorName,
        fromRevision: entry.record?.fromRevision ?? null,
        selected: entry.selected,
        layer: {
          kind: 'revision-detail',
          nodeId: entry.nodeId,
          checkinId: null,
        },
        candidate: candidate ? { label: candidate.label, revision: candidate.revision } : null,
      }
    }),
    ...visibleAttempts
      .toSorted((left, right) => (
        right.checkedInAt.localeCompare(left.checkedInAt) || right.seq - left.seq
      ))
      .map((attempt): LedgerItem => ({
        key: `attempt:${attempt.checkinId}`,
        focusKey: `attempt:${attempt.checkinId}`,
        label: `Attempt ${attempt.seq}`,
        standing: attempt.outcomeLabel,
        archived: attempt.archived,
        archiveReason: null,
        at: attempt.checkedInAt,
        note: attempt.note.trim() || null,
        author: attempt.authorName,
        fromRevision: null,
        selected: attempt.selected,
        layer: {
          kind: 'revision-detail',
          nodeId: attempt.nodeId,
          checkinId: attempt.checkinId,
        },
        candidate: null,
      })),
  ]
  const compareDisabled = Boolean(comparison && !comparison.active && comparison.candidates.length < 2)
  const comparisonAvailabilityReason = compareDisabled
    ? 'At least two saved revisions are required.'
    : null
  const comparisonReason = comparison?.selection.revisions.length === 0
    ? 'Choose two saved revisions.'
    : comparison?.selection.revisions.length === 1
      ? 'Choose one more saved revision.'
      : comparison?.resolution?.status === 'unavailable'
        ? comparison.resolution.reason
        : comparison?.resolution?.status === 'needs-file-selection'
          ? comparison.resolution.reason
          : comparison?.openDisabledReason
  const feedbackTotal = history.positiveFeedbackTotal
  return (
    <RegionFrame
      count={feedbackTotal ? (
        <span title={`${feedbackTotal} feedback ${feedbackTotal === 1 ? 'item' : 'items'}`}>
          {feedbackTotal}
        </span>
      ) : undefined}
      heading="History"
      trailing={(
        // The frame's one verb is Compare; the archived toggle beside it is
        // the region's own (the frame draws no archived items).
        <span className="k-mnt-side-card__history-actions">
          {comparison ? (
            <KyumiButton
              className="k-mnt-side-card__frame-btn"
              disabled={compareDisabled}
              onClick={comparison.active ? comparison.onCancel : comparison.onEnter}
              title={comparisonAvailabilityReason ?? undefined}
              variant="secondary"
            >
              {comparison.active ? 'Cancel' : 'Compare'}
            </KyumiButton>
          ) : null}
          {hasArchived ? (
            <KyumiButton
              className="k-mnt-side-card__frame-btn"
              onClick={() => onHideArchivedChange(!hideArchived)}
              variant="secondary"
            >
              {hideArchived ? 'Show archived' : 'Hide archived'}
            </KyumiButton>
          ) : null}
        </span>
      )}
    >
      {items.length === 0 ? (
        <RegionState
          kind="empty"
          reason="Saved revisions and governed attempts will appear here."
          title="No revision history"
        />
      ) : (
        <>
          <ol className="k-mnt-side-card__ledger">
            {items.map((item) => (
              <LedgerTile
                comparison={comparison}
                item={item}
                key={item.key}
                onLayerOpen={onLayerOpen}
              />
            ))}
          </ol>
          {comparison?.active ? (
            <div className="k-mnt-side-card__comparison-controls">
              {comparison.notice ? (
                <p aria-live="polite" role="status">{comparison.notice}</p>
              ) : comparisonReason ? (
                <p>{comparisonReason}</p>
              ) : null}
              {comparison.resolution?.status === 'needs-file-selection' ? (
                <label>
                  <span>Drawing</span>
                  <select
                    aria-label="Drawing to compare"
                    className="k-input"
                    onChange={(event) => comparison.onFileSelect(event.target.value || null)}
                    value={comparison.selectedFileId ?? ''}
                  >
                    <option value="">Choose a drawing…</option>
                    {comparison.resolution.options.map((option) => (
                      <option key={option.fileId} value={option.fileId}>
                        {option.fileName}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <KyumiButton
                className="k-mnt-side-card__frame-btn"
                disabled={comparison.resolution?.status !== 'ready'
                  || Boolean(comparison.openDisabledReason)}
                onClick={comparison.onOpen}
                title={comparisonReason ?? undefined}
                variant="primary"
              >
                Compare selected revisions
              </KyumiButton>
            </div>
          ) : null}
        </>
      )}
    </RegionFrame>
  )
}

const ACTIVITY_FILTER_LABEL = {
  all: 'All',
  threads: 'Issues',
  files: 'Files',
} as const

const ACTIVITY_FILTERS = ['all', 'threads', 'files'] as const

/**
 * The line's object as the prototype marks it (`mnt.html:744`), and, when it
 * is the line's subject and the feed links it, the subject's door.
 */
function ActivityObject({
  entry,
  run,
  sideCardData,
}: {
  entry: MasterNodeTreeActivityEntry
  run: Extract<ActivityRun, { tone: 'object' }>
  sideCardData?: MasterNodeTreeSideCardDataInteraction
}) {
  if (!run.subject || !sideCardData || entry.link?.kind !== run.subject) {
    return <span className="k-mnt-side-card__activity-object">{run.text}</span>
  }
  const focusKey = `activity:${entry.id}`
  return (
    <button
      className="k-mnt-side-card__activity-object k-mnt-side-card__activity-subject"
      data-mnt-focus-key={focusKey}
      onClick={(event) => sideCardData.activity.onOpenSubject(
        entry.id,
        focusOrigin(event, focusKey),
      )}
      type="button"
    >
      {run.text}
    </button>
  )
}

/**
 * One Activity line in the prototype's marks (`mnt.html:744`): the actor and
 * the object in emphasis, the verb and the detail in the secondary ink
 * (`lib/activity-words.ts` holds the words).
 */
function ActivitySentence({
  entry,
  sideCardData,
}: {
  entry: MasterNodeTreeActivityEntry
  sideCardData?: MasterNodeTreeSideCardDataInteraction
}) {
  return activityRuns(entry).map((run, index) => (
    run.tone === 'object'
      ? <ActivityObject entry={entry} key={index} run={run} sideCardData={sideCardData} />
      : (
        <span
          className={`k-mnt-side-card__activity-${run.tone}`}
          key={index}
        >
          {run.text}
        </span>
      )
  ))
}

function ActivityRegion({
  sideCardData,
  viewModel,
}: {
  sideCardData?: MasterNodeTreeSideCardDataInteraction
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const feed = viewModel.activity.feed
  const filter = sideCardData?.activity.filter ?? feed?.filter ?? 'all'
  const panelId = useId()
  // Lines landing above the one in view leave it where it is (G6a fix 6).
  const anchor = useActivityScrollAnchor(feed?.entries)
  const selectFilter = (value: typeof ACTIVITY_FILTERS[number]) => {
    sideCardData?.activity.onFilterChange(value)
  }
  const handleFilterKeyDown = (
    event: KeyboardEvent<HTMLButtonElement>,
    value: typeof ACTIVITY_FILTERS[number],
  ) => {
    const key = event.key
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    const current = ACTIVITY_FILTERS.indexOf(value)
    const next = key === 'Home'
      ? 0
      : key === 'End'
        ? ACTIVITY_FILTERS.length - 1
        : (current + (key === 'ArrowRight' ? 1 : -1) + ACTIVITY_FILTERS.length)
          % ACTIVITY_FILTERS.length
    const nextFilter = ACTIVITY_FILTERS[next]!
    const tabs = event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    tabs?.[next]?.focus()
    selectFilter(nextFilter)
  }
  const filterControl = (
    <div aria-label="Filter activity" className="k-mnt-side-card__activity-filter" role="tablist">
      {ACTIVITY_FILTERS.map((value) => (
        <button
          aria-controls={panelId}
          aria-selected={filter === value}
          className="k-mnt-side-card__activity-filter-tab"
          id={`${panelId}-${value}`}
          key={value}
          onClick={() => selectFilter(value)}
          onKeyDown={(event) => handleFilterKeyDown(event, value)}
          role="tab"
          tabIndex={filter === value ? 0 : -1}
          type="button"
        >
          {ACTIVITY_FILTER_LABEL[value]}
        </button>
      ))}
    </div>
  )

  if (!feed) {
    return (
      <RegionFrame heading="Activity" trailing={filterControl}>
        <div
          aria-labelledby={`${panelId}-${filter}`}
          className="k-mnt-side-card__activity-panel"
          id={panelId}
          role="tabpanel"
        >
          <RegionState kind="unavailable" reason={viewModel.activity.reason} title="Activity unavailable" />
        </div>
      </RegionFrame>
    )
  }

  const paging = sideCardData?.activity
  return (
    <RegionFrame heading="Activity" trailing={filterControl}>
      <div
        aria-busy={paging?.stale || undefined}
        aria-labelledby={`${panelId}-${filter}`}
        className="k-mnt-side-card__activity-panel"
        data-stale={paging?.stale || undefined}
        id={panelId}
        ref={anchor}
        role="tabpanel"
      >
        {feed.status === 'pending' ? (
          <ActivityLoadingRows count={3} />
        ) : feed.status === 'unavailable' ? (
          <RegionState
            escape={paging ? (
              <KyumiButton onClick={paging.retry} variant="secondary">Retry</KyumiButton>
            ) : undefined}
            kind="unavailable"
            title={paging ? feed.reason ?? '' : 'Activity unavailable'}
            reason={paging ? null : feed.reason}
          />
        ) : feed.entries.length === 0 ? (
          <RegionState kind="empty" reason={MASTER_NODE_TREE_ACTIVITY_EMPTY_LINE} title={feed.emptyCopy} />
        ) : (
          <ol className="k-mnt-side-card__activity-list">
            {feed.entries.map((entry) => (
              <li data-activity-id={entry.id} key={entry.id}>
                <div className="k-mnt-side-card__activity-row">
                  <span className="k-mnt-side-card__activity-entry">
                    <span className="k-mnt-side-card__activity-sentence" title={activityLineText(entry)}>
                      <ActivitySentence entry={entry} sideCardData={sideCardData} />
                    </span>
                    <span className="k-mnt-side-card__activity-meta">
                      {entry.meta ? `${entry.meta} · ` : null}
                      <time
                        className="k-mnt-side-card__activity-time"
                        dateTime={entry.createdAt}
                        title={activityMoment(entry.createdAt)}
                      >
                        {activityAge(entry.createdAt)}
                      </time>
                    </span>
                  </span>
                </div>
              </li>
            ))}
          </ol>
        )}
        {/* The list's end reads on in every state but a failure, so a page
            with nothing drawable never ends the list (G6a fix 1). */}
        {paging && feed.status !== 'unavailable' ? (
          <ActivityPager
            error={paging.loadMoreError}
            hasMore={paging.hasMore}
            loading={paging.loadingMore}
            onLoadMore={paging.loadMore}
            quiet={feed.status === 'pending'}
          />
        ) : null}
      </div>
    </RegionFrame>
  )
}

interface SideCardRegionsProps {
  actionSet?: MasterNodeTreeStructureActionSet
  onOpenDrawing?: (file: { fileId: string; fileVersionId: string }, focusOrigin?: MasterNodeTreeFocusOrigin) => void
  /**
   * Bumped when the composer leaves: the Issues foot takes the focus back on
   * the mount that answers it (smoothness 11). Zero focuses nothing.
   */
  focusFootToken?: number
  hideArchived: boolean
  /** The kept new-thread draft for the revision view the card is showing. */
  keptDraft?: SideCardKeptDraft | null
  /** Opens the New thread composer; the panel owns it and draws it over the whole card. */
  onCompose: (args?: { fileVersionId?: string | null; resume?: boolean }) => void
  /** "+ Task" in the region foot: the task form with no Issue (R124). */
  onComposeTask?: () => void
  /** "Start another" beside Resume draft: asks about the kept draft first. */
  onStartAnother?: () => void
  onHideArchivedChange: (hideArchived: boolean) => void
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
  onOpenRelatedUpload: () => void
  onOccurrenceSelect: (occurrencePath: string, options?: { focusRail?: boolean }) => void
  onRegionChange: (region: MasterNodeTreeSideCardRegion) => void
  interaction?: MasterNodeTreeSideCardInteraction
  revisionComparison?: MasterNodeTreeHistoryComparisonInteraction
  sideCardData?: MasterNodeTreeSideCardDataInteraction
  viewModel: MasterNodeTreeSideCardViewModel
}

export function SideCardRegions({
  actionSet,
  onOpenDrawing,
  focusFootToken,
  hideArchived,
  keptDraft,
  onCompose,
  onComposeTask,
  onStartAnother,
  onHideArchivedChange,
  onLayerOpen,
  onOpenRelatedUpload,
  onOccurrenceSelect,
  onRegionChange,
  interaction,
  revisionComparison,
  sideCardData,
  viewModel,
}: SideCardRegionsProps) {
  // The node menu (R75, R248): Show on canvas for the place the card shows,
  // then the node's own rows.
  const focusOccurrencePath = viewModel.context?.occurrencePath ?? null
  const issueCounts = useShownIssueCounts(viewModel)
  const counts = {
    files: masterNodeTreeFilesCount(viewModel.files),
    // The tab counts what is still live: a resolved or closed thread is not
    // something the tab should keep asking about. While a read is out it
    // keeps the last count (CF2), and says none rather than a 0 no answer
    // said.
    threads: issueCounts?.open ?? (viewModel.issues.status === 'pending'
      ? null
      : viewModel.issues.items.filter((issue) => (
        issue.status === 'open' || issue.status === 'in_progress'
      )).length),
  }
  return (
    <Tabs
      className="k-mnt-side-card__regions"
      onValueChange={(value) => onRegionChange(value as MasterNodeTreeSideCardRegion)}
      value={viewModel.activeRegion}
    >
      <TabsList aria-label="Revision details regions" className="k-mnt-side-card__tabs">
        {/* The count is a sibling run, not a word: the label carries the
            spoken name so the count reads as "Threads 1", not "Threads1". */}
        <TabsTab aria-label={counts.threads === null ? 'Issues' : `Issues ${counts.threads}`} value="threads">
          Issues
          {counts.threads === null ? null : (
            <span className="k-mnt-side-card__tab-count">{counts.threads}</span>
          )}
        </TabsTab>
        <TabsTab aria-label={`Files ${counts.files}`} value="files">
          Files
          <span className="k-mnt-side-card__tab-count">{counts.files}</span>
        </TabsTab>
        <TabsTab value="structure">Structure</TabsTab>
        <TabsTab value="history">History</TabsTab>
        {sideCardData?.activity.available !== false ? <TabsTab
          aria-label="Activity"
          className="k-mnt-side-card__tab-glyph"
          value="activity"
        >
          <KyumiIcon aria-hidden="true" name="recent" />
        </TabsTab> : null}
        {/* The ⋯ shows only with a row that will show: its own "Show on
            canvas" or a structure row that would run (01g review). */}
        {focusOccurrencePath || (actionSet && masterNodeTreeShownActions(actionSet.actions).length > 0) ? (
          <KyumiMenu>
            <KyumiMenuTrigger
              aria-label="More actions"
              className="k-button k-button--ghost k-mnt-side-card__hit k-mnt-side-card__tabs-overflow"
              type="button"
            >
              <KyumiIcon name="more" />
            </KyumiMenuTrigger>
            <KyumiMntMenuContent align="end" aria-label="More actions">
              {focusOccurrencePath ? (
                // 01g ref 3: "Focus in graph" reads "Show on canvas", with the locate glyph.
                <KyumiMenuItem
                  className="k-mnt-menu-row"
                  onClick={() => onOccurrenceSelect(focusOccurrencePath, { focusRail: true })}
                >
                  <KyumiIcon className="k-mnt-menu-row__glyph" name="locate" />
                  Show on canvas
                </KyumiMenuItem>
              ) : null}
              {actionSet ? (
                <MasterNodeTreeStructureActionItems
                  actions={actionSet.actions}
                  leadingRule={Boolean(focusOccurrencePath)}
                  onAction={actionSet.onAction}
                />
              ) : null}
            </KyumiMntMenuContent>
          </KyumiMenu>
        ) : null}
      </TabsList>
      <TabsPanel value="threads">
        {/* No key on the bucket: the region is one mount across a switch, so
            the rows, the scroll place and the focus survive it (G4 fix 2). */}
        <IssuesRegion
          focusFootToken={focusFootToken ?? 0}
          interaction={interaction}
          issueCounts={issueCounts}
          keptDraft={keptDraft}
          onCompose={() => onCompose()}
          {...(onComposeTask ? { onComposeTask } : {})}
          {...(onStartAnother ? { onStartAnother } : {})}
          onLayerOpen={onLayerOpen}
          onResumeDraft={() => onCompose({ resume: true })}
          viewModel={viewModel}
        />
      </TabsPanel>
      <TabsPanel value="files">
        <FilesRegion
          onOpenRelatedUpload={onOpenRelatedUpload}
          onComposeFromFile={interaction
            ? (fileVersionId) => onCompose({ fileVersionId })
            : undefined}
          onLayerOpen={onLayerOpen}
          onOpenDrawing={onOpenDrawing}
          sideCardData={sideCardData}
          viewModel={viewModel}
        />
      </TabsPanel>
      <TabsPanel value="structure">
        <StructureRegion onOccurrenceSelect={onOccurrenceSelect} viewModel={viewModel} />
      </TabsPanel>
      <TabsPanel value="history">
        <HistoryRegion
          comparison={revisionComparison}
          hideArchived={hideArchived}
          onHideArchivedChange={onHideArchivedChange}
          onLayerOpen={onLayerOpen}
          viewModel={viewModel}
        />
      </TabsPanel>
      <TabsPanel value="activity">
        <ActivityRegion sideCardData={sideCardData} viewModel={viewModel} />
      </TabsPanel>
    </Tabs>
  )
}
