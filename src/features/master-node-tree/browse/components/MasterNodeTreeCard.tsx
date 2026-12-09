import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'

import { KyumiStatus } from '@/components/ui/kyumi-actions'
import { KyumiMntTooltipContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiTooltip, KyumiTooltipProvider, KyumiTooltipTrigger } from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'

import { masterNodeTreeCardKey } from '../../lib/canvas-cards'
import type { MasterNodeTreeCard as MasterNodeTreeCardModel } from '../../types'
import type { MasterNodeTreePoint } from '../../types'
import type { MasterNodeTreeRevisionRoute } from '../../side-card/types'
import type { MasterNodeTreeDragState } from '../use-master-node-tree-canvas-interactions'
import type { MasterNodeTreeRevisionSummary } from '../../lib/revision-summary-query'
import type { MasterNodeTreeCardStatus } from '../lib/card-status'
import {
  masterNodeTreePlacementLabel,
  type MasterNodeTreePlacementCount,
} from '../lib/placement-count'
import { bareRelativeTime, bareShortName } from '../../side-card/lib/collaborators'
import { severityChipLabel, severityCountsLabel, shownSeverities } from '../../side-card/lib/severity'
import { IssueKindGlyph } from '../../side-card/components/IssueKindGlyph'
import { MasterNodeTreeBlade } from '../blade/MasterNodeTreeBlade'
import { stageLevelDomId } from '../stage-levels/stage-level-place'
import { MasterNodeTreeAddComponentDialog } from './MasterNodeTreeAddComponentDialog'
import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'
import type { MasterNodeTreeHoverPictureLoad } from '../lib/hover-picture'
import {
  announceStageMenuOpen,
  isContextMenuKey,
  swallowContextMenuKeyEcho,
  isMacSecondaryPress,
  menuAnchorFor,
  onOtherStageMenuOpen,
  STAGE_OVERLAY,
} from '../lib/stage-menus'
import { useCardHoverPicture } from '../use-card-hover-picture'
import {
  MasterNodeTreeRevisionHopper,
  type MasterNodeTreeRevisionHopperDraft,
  type MasterNodeTreeRevisionHopperEntry,
} from './MasterNodeTreeRevisionHopper'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

/**
 * The head-row verbs. Up-rev is the node's revision verb (R78, 03a): on the
 * latest revision and on an open draft. Sharing captures the resolved selection.
 */
export type MasterNodeTreeCardVerb = 'view-3d' | 'view-2d' | 'thread' | 'up-rev' | 'share'

/** What the card's revision verb reads, or nothing where it has no verb. */
export type MasterNodeTreeCardRevisionVerb = 'Up-rev'

/**
 * What a card control may ask of the selected node: a head-row verb, which the
 * side card runtime performs, or the rev tag's `revisions`, which the card
 * itself answers by opening the hopper once the node's history is loaded.
 */
export type MasterNodeTreeCardIntentVerb = MasterNodeTreeCardVerb | 'open' | 'revisions'

/**
 * A card verb handed to the side card runtime for the selected node. `reason`
 * stays null while the runtime still owes an answer and is set once it
 * declines the verb; the card then shows it as that verb's title.
 */
export interface MasterNodeTreeCardVerbIntent {
  partId: string
  verb: MasterNodeTreeCardIntentVerb
  reason: string | null
}

/**
 * The selected node's revisions for the rev tag's hopper, newest first, with
 * the side card's own revision commit. Absent until the node's history is
 * loaded; unselected cards never carry it.
 */
export interface MasterNodeTreeCardRevisionOptions {
  entries: readonly MasterNodeTreeRevisionHopperEntry[]
  /** The rows are on their way: the drop-down reads one quiet "Loading" row. */
  loading?: boolean
  /** The node's open drafts, listed above the revisions (10-drafts F3). */
  drafts?: readonly MasterNodeTreeRevisionHopperDraft[]
  /** The draft the card shows: its row opens marked. */
  shownDraftId?: string | null
  selectRevision: (route: MasterNodeTreeRevisionRoute) => void
  selectDraft?: (draftId: string) => void
}

/**
 * The rail's stack for one parent (R306): a master or sub-assembly card's
 * plus opens it with the card's node as the parent.
 */
export interface MasterNodeTreeCardAddComponent {
  /** Why the plus is greyed (the surface inspects an older revision), or null. */
  disabledReason: string | null
  canCreate: boolean
  canUseExisting: boolean
  /** The rail's reason while neither tile may run, and the greyed create rows' reason. */
  createReason: string | null
  /** Why Use existing component is greyed, when it is. */
  useExistingReason: string | null
  onCreate: (parentPartId: string, kind: 'part' | 'assembly') => void
  onUseExisting?: (parentPartId: string) => void
}

const VERB_LABELS: Record<MasterNodeTreeCardVerb, string> = {
  share: 'Share',
  'view-3d': 'Open 3D',
  'view-2d': 'Open 2D',
  thread: 'Issue',
  'up-rev': 'Up-rev',
}

/** Each verb's glyph: Open 2D wears the drawing glyph (01g ref 5). */
const VERB_GLYPHS = {
  share: 'share',
  'view-3d': 'view-3d',
  'view-2d': 'drawing',
  thread: 'thread',
  'up-rev': 'up-rev',
} as const satisfies Record<MasterNodeTreeCardVerb, string>

/**
 * A part card's own open button by the files its revision holds (01g, 4A): the
 * 3D model's "Open 3D" (also while it converts or after it failed: the viewer
 * says which), else a drawing's "Open 2D", else none. A read that says
 * nothing of the files keeps today's "Open 3D".
 */
function openVerbFor(files: MasterNodeTreeCardModel['definition']['revisionFiles'] | null): MasterNodeTreeCardVerb | null {
  if (!files) return 'view-3d'
  if (files.model !== null) return 'view-3d'
  return files.drawing ? 'view-2d' : null
}

function MasterNodeTreeCardFoot({
  summary,
}: {
  summary?: MasterNodeTreeRevisionSummary
}) {
  // The pins by severity on the revision the card shows (21 F10), each
  // hidden at zero, as the side card's pill draws them.
  const counts = summary?.priorityCounts
  const severities = shownSeverities(summary)
  const editor = summary?.lastEdit?.by?.displayName.trim() || null
  const elapsed = editor && summary?.lastEdit
    ? bareRelativeTime(summary.lastEdit.at)
    : null

  return (
    <div className="k-mnt-browse-card__foot">
      {counts && severities.length > 0 ? (
        <span
          aria-label={severityCountsLabel(counts)}
          className="k-mnt-browse-card__issues"
          role="img"
        >
          {severities.map((severity) => (
            <span className="k-mnt-browse-card__severity" key={severity} title={severityChipLabel(counts, severity)}>
              <span
                aria-hidden="true"
                className={`k-mnt-browse-card__severity-dot k-mnt-browse-card__severity-dot--${severity}`}
              />
              <span className="k-mnt-browse-card__severity-count">{counts[severity]}</span>
            </span>
          ))}
        </span>
      ) : null}
      {editor && elapsed && summary?.lastEdit ? (
        <span
          aria-label={`Edited by ${editor}, ${summary.lastEdit.at}`}
          className="k-mnt-browse-card__byline"
        >
          <span className="k-mnt-browse-card__editor" title={editor}>
            {bareShortName(editor)}
          </span>
          <span aria-hidden="true" className="k-mnt-browse-card__byline-separator">·</span>
          <time dateTime={summary.lastEdit.at}>{elapsed}</time>
        </span>
      ) : null}
    </div>
  )
}

function revisionTag(revisionNumber: number | null): string | null {
  return revisionNumber === null ? null : `Rev ${revisionNumber}`
}

/**
 * The card whose rev tag dropdown is open (round 72): one above the stage's picture layer (z-index 30,
 * browse-stage.css) and above every open cascade (10 + depth), so nothing on the stage lies over the dropdown.
 */
const REVISIONS_OPEN_Z = 31

/** 01e: the rev tag's "Revisions" tooltip waits 600 ms and sits 6px above the tag. */
const REV_TAG_TOOLTIP_DELAY = 600
const REV_TAG_TOOLTIP_OFFSET = 6
/** The greyed Up-rev's reason (03d, tt300). */
const VERB_REASON_TOOLTIP_DELAY = 300

/** `closing` keeps the layer mounted through the reverse of its open transition. */
type HopperPhase = 'closed' | 'open' | 'closing'

export interface MasterNodeTreeCardProps {
  /** The plus on a master or sub-assembly card (R306); absent without the rail's stack. */
  addComponent?: MasterNodeTreeCardAddComponent | null
  card: MasterNodeTreeCardModel
  /**
   * The card's picture on hover (49.6, card 4.13): reads the thumbnail of the revision the card shows. Null or
   * absent while "Picture on hover" is off.
   */
  hoverPicture?: MasterNodeTreeHoverPictureLoad | null
  /**
   * The stage's picture layer (JC1): inside the camera transform, above every card except one whose rev tag dropdown
   * is open (31, round 72); the picture is drawn there so this card keeps its own z-index. Absent outside a stage:
   * the picture is then drawn inside the card.
   */
  hoverPictureLayer?: HTMLElement | null
  /** The shown picture's link stopped working: the host forgets it so the next hover reads a fresh one. */
  onHoverPictureBroken?: (url: string) => void
  /** The drag hook's phase for this card, drawn as data-dragging. */
  dragPhase?: MasterNodeTreeDragState['phase'] | null
  /** The branch under this card is open on the stage; drawn as data-expanded. */
  expanded: boolean
  /**
   * The part has children in the tree; drawn as data-port-out, the output
   * port, and the card carries the blade that opens and closes the branch.
   */
  hasChildren: boolean
  /**
   * The node's issues on the stage (R125), present only while the person has
   * "Issues on the stage" on. A childless card's blade opens them; a card
   * with children keeps its blade for the branch, and its own issues are
   * reached from the side card until the work card lands.
   */
  stageIssues?: { open: boolean; depth: number; onToggle: () => void }
  /** A connector enters this card; drawn as data-port-in, the input port. */
  hasParent: boolean
  isRoot: boolean
  /**
   * One drawn parent holds this part through more than one usage (R328): the
   * count badge on the card's bottom right corner. Absent at one usage.
   */
  placementCount?: MasterNodeTreePlacementCount | null
  position: MasterNodeTreePoint
  revisionSummary?: MasterNodeTreeRevisionSummary
  revisionSummaryForReleaseNodeId?: (
    releaseNodeId: string,
  ) => MasterNodeTreeRevisionSummary | undefined
  revisionNumberOverride?: number | null
  /** The node shows a draft: the tag reads "Draft 2 › 3", no name (03a, pick bn1). */
  draftShown?: boolean
  /** The shown draft's pair, "2 › 3" or "2 › next" while its number is not set (`draftPair`). */
  draftShownPair?: string | null
  /** The status slot's word (`lib/card-status.ts`): In review, Sent back, or Blocked, which wins (R118, R327). */
  status?: MasterNodeTreeCardStatus | null
  /** In review is a door to the draft's Pending window, the same call the bar's In review makes. */
  onOpenStatus?: (partId: string) => void
  /** The selected node's loaded history; the rev tag opens its hopper over it. */
  revisionOptions?: MasterNodeTreeCardRevisionOptions | null
  /**
   * The revision verb on the reveal rung: Up-rev on the latest revision and
   * on an open draft (03a); absent on an older revision, a draft in review,
   * a node with no revision, or for a visitor.
   */
  revisionVerb?: MasterNodeTreeCardRevisionVerb | null
  shareEnabled?: boolean
  /** A start is on its way: the revision verb is busy and dead until it lands. */
  revisionVerbBusy?: boolean
  /**
   * Why the revision verb is greyed (03d: a part's first revision with no model yet): still focusable and pressable,
   * its reason in the app tooltip above it after 300 ms.
   */
  revisionVerbReason?: string | null
  selected: boolean
  verbIntent?: MasterNodeTreeCardVerbIntent | null
  /** Called with the card's canvas key: the part id, or a revision card's own key. */
  onCardPointerDown?: (
    canvasKey: string,
    event: PointerEvent<HTMLElement>,
  ) => void
  onSelectPart: (partId: string, focusOrigin?: HTMLElement | null) => void
  /**
   * Open 3D and Open 2D select the card's place first (01g-8), so the side
   * card shows the revision that place shows before the viewer opens.
   * Absent, they select as a press does.
   */
  onSelectToOpen?: (focusOrigin?: HTMLElement | null) => void
  /**
   * The files of the revision the card's place shows (01g-8): its own open
   * button reads them. Absent, it reads the node's latest revision's.
   */
  openFiles?: MasterNodeTreeCardModel['definition']['revisionFiles'] | null
  onRequestVerb?: (partId: string, verb: MasterNodeTreeCardIntentVerb) => void
  onRevisionHopperClose?: () => void
  onRevisionHopperOpen?: (
    partId: string,
    entries: readonly MasterNodeTreeRevisionHopperEntry[],
  ) => void
  /** The blade, or ArrowRight / ArrowLeft on the card: open or close the branch. */
  onTogglePartExpansion: (partId: string) => void
  /** The card answered its own pending intent (the hopper opened). */
  onVerbSettled?: (reason: string | null) => void
  /**
   * The card's right-click menu (01g): a right-click anywhere on the card or
   * its own buttons, or the menu key / Shift+F10 on a focused button or the
   * blade. It never selects. `origin` takes the focus back when it closes.
   */
  onOpenContextMenu?: (
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => void
  /** A stage right-click menu is open: no card shows its picture meanwhile (01g). */
  contextMenuOpen?: boolean
}

export function MasterNodeTreeCard({
  addComponent,
  card,
  dragPhase,
  expanded,
  hasChildren,
  hoverPicture = null,
  hoverPictureLayer: pictureLayer = null,
  onHoverPictureBroken,
  stageIssues,
  hasParent,
  isRoot,
  placementCount = null,
  position,
  revisionSummary,
  revisionSummaryForReleaseNodeId,
  revisionNumberOverride,
  draftShown = false,
  draftShownPair = null,
  status = null,
  onOpenStatus,
  revisionOptions,
  revisionVerb,
  shareEnabled = false,
  revisionVerbBusy = false,
  revisionVerbReason = null,
  selected,
  verbIntent,
  onCardPointerDown,
  onSelectPart,
  onSelectToOpen,
  openFiles,
  onRequestVerb,
  onRevisionHopperClose,
  onRevisionHopperOpen,
  onTogglePartExpansion,
  onVerbSettled,
  onOpenContextMenu,
  contextMenuOpen = false,
}: MasterNodeTreeCardProps) {
  const { definition } = card
  const canvasKey = masterNodeTreeCardKey(card)
  const displayName = definition.name
  const displayedRevisionNumber = revisionNumberOverride ?? definition.revisionNumber
  const revision = draftShown
    ? draftShownPair ? `Draft ${draftShownPair}` : 'Draft'
    : revisionTag(displayedRevisionNumber)
  const revisionlessRoot = isRoot
    && definition.kind === 'assembly'
    && definition.currentReleaseId === null
    && displayedRevisionNumber === null
  const hopperId = useId()
  const verbReasonId = useId()
  const cardRef = useRef<HTMLElement>(null)
  const pictureRef = useRef<HTMLDivElement>(null)
  const tagRef = useRef<HTMLButtonElement>(null)
  const [hopperPhase, setHopperPhase] = useState<HopperPhase>('closed')
  const plusRef = useRef<HTMLButtonElement>(null)
  const [addOpen, setAddOpen] = useState(false)
  // Round 72: the card's control menus are the rev tag's dropdown (through its closing fade) and the plus's dialog.
  // While either is open the card shows no picture, and opening one takes a shown picture away at once.
  const menuOpen = hopperPhase !== 'closed' || addOpen || contextMenuOpen
  const picture = useCardHoverPicture({ cardRef, load: hoverPicture, menuOpen, previewRef: pictureRef })
  const pictureDrawn = picture.state.phase !== 'hidden' && picture.state.url !== null
  const hidePicture = picture.hide
  // A card that starts to drag puts its picture away.
  useEffect(() => {
    if (dragPhase) hidePicture()
  }, [dragPhase, hidePicture])
  // Preview is presentational only: tag and authoritative cached foot move
  // together, while selection, verbs, URL and side card stay committed.
  const [previewEntry, setPreviewEntry] = useState<MasterNodeTreeRevisionHopperEntry | null>(null)
  // 3B-a and R342: the tag and its chevron wear the warning tone while the
  // place shows a revision older than the node's latest. The hopper's own
  // list says the latest where it is read; every other card has the node's
  // latest on its definition, so an unselected pinned place is marked too.
  const newestRevisionNumber = revisionOptions && revisionOptions.entries.length > 0
    ? Math.max(...revisionOptions.entries.map((entry) => entry.revisionNumber))
    : definition.revisionNumber
  const stale = !draftShown
    && displayedRevisionNumber !== null
    && newestRevisionNumber !== null
    && displayedRevisionNumber < newestRevisionNumber
  const hopperOpen = hopperPhase === 'open'
  const openVerb = openVerbFor(openFiles !== undefined ? openFiles : definition.revisionFiles)
  const style = {
    left: position.x,
    position: 'absolute',
    top: position.y,
    touchAction: 'none',
    // A card rises with its own cascade, not under it: the prototype puts the
    // one number on the wrapper that holds the card AND its levels, so the two
    // travel together over the cards beside them (R125).
    ...(stageIssues?.open ? { zIndex: 10 + stageIssues.depth } : {}),
    // 72.1: the open dropdown sits above everything on the stage, this card's cascade and the picture layer too
    // (browse-revision-hopper.css); the inline cascade number would otherwise outrank the stylesheet's.
    ...(hopperPhase !== 'closed' ? { zIndex: REVISIONS_OPEN_Z } : {}),
  } as CSSProperties

  const closeHopper = useCallback((restoreFocus: boolean) => {
    setPreviewEntry(null)
    setHopperPhase((phase) => (phase === 'open' ? 'closing' : phase))
    onRevisionHopperClose?.()
    if (restoreFocus) tagRef.current?.focus()
  }, [onRevisionHopperClose])
  const exitHopper = useCallback(() => setHopperPhase('closed'), [])

  // The layer cannot outlive the history it lists (the card deselected, the
  // node changed underneath it): corrected during render, as the Surface does
  // for an intent whose node has moved on.
  if (!revisionOptions && hopperPhase !== 'closed') setHopperPhase('closed')
  if (!revisionOptions && previewEntry !== null) setPreviewEntry(null)
  // The plus's dialog cannot outlive the plus (a live permission change hides it): otherwise the card would keep
  // counting its dialog as open and never show its picture again, and a returning plus would reopen it unpressed.
  if (!addComponent && addOpen) setAddOpen(false)

  // A pending `revisions` intent settles once the node's history reaches the
  // card: the layer opens and the intent is answered, a microtask after the
  // commit (the side card context settles the same way).
  const opensOnIntent = verbIntent?.verb === 'revisions'
    && verbIntent.reason === null
    && Boolean(revisionOptions)
  useEffect(() => {
    if (!opensOnIntent) return undefined
    let active = true
    queueMicrotask(() => {
      if (!active) return
      onRevisionHopperOpen?.(definition.partId, revisionOptions!.entries)
      setHopperPhase('open')
      onVerbSettled?.(null)
    })
    return () => {
      active = false
    }
  }, [definition.partId, onRevisionHopperOpen, onVerbSettled, opensOnIntent, revisionOptions])

  // Outside press: a pointer down anywhere but this card closes without
  // committing. Capture phase, since other cards' controls stop propagation.
  useEffect(() => {
    if (!hopperOpen) return undefined
    const handlePointerDown = (event: Event) => {
      if (event.target instanceof Node && cardRef.current?.contains(event.target)) return
      closeHopper(false)
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    // One menu at a time (01f-follow, 7A): the list opening closes any other
    // stage menu, and another opening (the "On the stage" menu, however it
    // was opened) closes this list.
    const owner = {}
    const stopListening = onOtherStageMenuOpen(owner, () => closeHopper(false))
    announceStageMenuOpen(owner)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      stopListening()
    }
  }, [closeHopper, hopperOpen])

  const handleTagClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    // 72.1: the press that opens the dropdown puts the picture away, also while the node's history is still on its
    // way; it comes back only on a fresh hover.
    hidePicture()
    if (revisionOptions) {
      if (hopperOpen) closeHopper(false)
      else {
        onRevisionHopperOpen?.(definition.partId, revisionOptions.entries)
        setHopperPhase('open')
      }
      return
    }
    // The node's history is not loaded here: select the node first (the
    // pending card-verb intent); the layer opens once its history arrives.
    if (!selected) onSelectPart(definition.partId, event.currentTarget)
    onRequestVerb?.(definition.partId, 'revisions')
  }

  // 3B-b: with focus on the select control or the blade, ArrowRight opens a
  // closed branch and ArrowLeft closes an open one, the rail's convention,
  // through the same toggle and without touching the selection. The rev tag,
  // its hopper and the verbs keep their own keys.
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // 01g: the menu key or Shift+F10 on the card's own buttons or its blade
    // opens the card's menu under the focused control.
    if (isContextMenuKey(event) && onOpenContextMenu && event.target instanceof HTMLElement
      && event.target.closest('button') && !event.target.closest(STAGE_OVERLAY)) {
      event.preventDefault()
      event.stopPropagation()
      hidePicture()
      swallowContextMenuKeyEcho(event.currentTarget)
      onOpenContextMenu(menuAnchorFor(event.target), event.target)
      return
    }
    if (!hasChildren) return
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    if (!(event.target instanceof Element) || !event.target.closest(
      '[data-mnt-card-action="select"], [data-mnt-card-action="blade"]',
    )) return
    if ((event.key === 'ArrowRight') === expanded) return
    event.preventDefault()
    onTogglePartExpansion(definition.partId)
  }

  const renderVerb = (verb: MasterNodeTreeCardVerb, label = VERB_LABELS[verb]) => {
    // The runtime's reason for declining this verb; drawn as data-declined.
    const declinedReason = verbIntent?.verb === verb ? verbIntent.reason : null
    const busy = verb === 'up-rev' && revisionVerbBusy
    // 03d (A): greyed with its reason, never `disabled`; a press still asks, and the host answers with a toast (B).
    const inactiveReason = verb === 'up-rev' && !busy ? revisionVerbReason : null
    const button = (
      <button
        aria-busy={busy || undefined}
        aria-describedby={inactiveReason ? verbReasonId : undefined}
        aria-disabled={busy || inactiveReason ? true : undefined}
        aria-label={label}
        className="k-mnt-browse-card__verb"
        data-declined={declinedReason || inactiveReason ? true : undefined}
        data-mnt-card-action={verb}
        key={verb}
        onClick={(event) => {
          event.stopPropagation()
          if (busy) return
          if ((verb === 'view-3d' || verb === 'view-2d') && onSelectToOpen) onSelectToOpen(event.currentTarget)
          else onSelectPart(definition.partId, event.currentTarget)
          onRequestVerb?.(definition.partId, verb)
        }}
        onPointerDown={(event) => event.stopPropagation()}
        title={inactiveReason ? undefined : declinedReason || label}
        type="button"
      >
        <KyumiIcon name={VERB_GLYPHS[verb]} />
        {inactiveReason ? <span hidden id={verbReasonId}>{inactiveReason}</span> : null}
      </button>
    )
    if (!inactiveReason) return button
    // Its own delay group: the app's provider (delay 0) would otherwise open it at once.
    return (
      <KyumiTooltipProvider delay={VERB_REASON_TOOLTIP_DELAY} key={verb}>
        <KyumiTooltip>
          <KyumiTooltipTrigger delay={VERB_REASON_TOOLTIP_DELAY} render={button} />
          <KyumiMntTooltipContent role="tooltip" side="top" sideOffset={REV_TAG_TOOLTIP_OFFSET}>
            {inactiveReason}
          </KyumiMntTooltipContent>
        </KyumiTooltip>
      </KyumiTooltipProvider>
    )
  }

  // The plus (R306): greyed, never hidden, with the reason as its title
  // while the surface inspects an older revision, while the card shows a
  // revision older than current, or while the rail's stack cannot run.
  const addLabel = `Add component to ${displayName}`
  const addReason = addComponent
    ? addComponent.disabledReason
      ?? (displayedRevisionNumber !== null
        && definition.revisionNumber !== null
        && !draftShown
        && displayedRevisionNumber < definition.revisionNumber
        ? `Showing Rev ${displayedRevisionNumber}`
        : null)
      ?? (!addComponent.canCreate && !addComponent.canUseExisting ? addComponent.createReason : null)
    : null
  const renderAddVerb = () => addComponent ? (
    <button
      aria-disabled={addReason ? true : undefined}
      aria-label={addLabel}
      className="k-mnt-browse-card__verb"
      data-mnt-card-action="add-component"
      key="add-component"
      onClick={(event) => {
        // The plus neither selects the card nor starts a drag (R306).
        event.stopPropagation()
        if (addReason) return
        if (hopperOpen) closeHopper(false)
        setAddOpen(true)
      }}
      onPointerDown={(event) => event.stopPropagation()}
      ref={plusRef}
      title={addReason ?? addLabel}
      type="button"
    >
      <KyumiIcon name="plus" />
    </button>
  ) : null

  // 49.6 design A: a plain card as wide as the node card, 8 px from it, a fixed 156 px picture area with the model
  // scaled to fit. JC1 (58.3, 58.4): it is drawn in the stage's picture layer, inside the camera transform and above
  // every card except one whose rev tag dropdown is open (31, round 72), placed from the card's layout box, so it
  // covers the card above while this card keeps its own z-index (it never rises over another card's open levels,
  // and an open dropdown stays above it). It takes no pointer, so moving up leaves
  // the card and the picture fades out. The anchor copies the card's hover lift, so the two move together.
  const pictureAnchor = pictureDrawn ? (
    <div
      className="k-mnt-browse-card__picture-anchor"
      data-lifted={picture.state.phase === 'leaving' ? undefined : true}
      data-testid="master-node-card-picture-anchor"
      style={pictureLayer
        ? {
          height: picture.state.box?.height ?? 0,
          left: position.x,
          top: position.y,
          width: picture.state.box?.width ?? 0,
        }
        : {
          height: picture.state.box?.height ?? 0,
          left: -1,
          top: -1,
          width: picture.state.box?.width ?? 0,
        }}
    >
      <div
        aria-hidden="true"
        className="k-mnt-browse-card__picture"
        data-below={picture.state.below ? true : undefined}
        data-shown={picture.state.phase === 'shown' ? true : undefined}
        data-testid="master-node-card-picture"
        ref={pictureRef}
      >
        <div className="k-mnt-browse-card__picture-area">
          <img
            alt=""
            draggable={false}
            onError={() => {
              const url = picture.state.url
              picture.hide()
              if (url) onHoverPictureBroken?.(url)
            }}
            src={picture.state.url ?? undefined}
          />
        </div>
      </div>
    </div>
  ) : null

  return (
    <article
      className="k-mnt-card k-mnt-browse-card"
      data-dragging={dragPhase === 'dragging' ? true : undefined}
      data-expanded={expanded ? true : undefined}
      // The levels open on this card (R125): the blade parks and its chevron
      // reverses exactly as an expanded branch's does, one flap either way.
      data-levels-open={stageIssues?.open ? true : undefined}
      data-part-id={canvasKey}
      data-port-in={hasParent ? true : undefined}
      // The out port is drawn for a branch and for an open cascade alike: the
      // rule leaves the card's edge at the same dot (R125).
      data-port-out={hasChildren || stageIssues?.open ? true : undefined}
      data-revisions-open={hopperPhase !== 'closed' ? true : undefined}
      data-selected={selected}
      data-testid="master-node-card"
      onClick={() => onSelectPart(definition.partId)}
      onContextMenu={(event) => {
        // The card's own overlays (its revision list, its add dialog) are not
        // the card: no menu opens there, and none on the stage behind (01g).
        event.stopPropagation()
        if (event.target instanceof Element && event.target.closest(STAGE_OVERLAY)) return
        if (!onOpenContextMenu) return
        event.preventDefault()
        hidePicture()
        // Focus goes back to the card's select control, without scrolling.
        const origin = cardRef.current?.querySelector<HTMLElement>('[data-mnt-card-action="select"]')
          ?? event.currentTarget
        onOpenContextMenu({ x: event.clientX, y: event.clientY }, origin)
      }}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => {
        // A press (a select, a drag, a verb) puts the picture away until the pointer comes back.
        picture.hide()
        if (event.button !== 0 || isMacSecondaryPress(event)) return
        onCardPointerDown?.(canvasKey, event)
      }}
      onPointerEnter={picture.onPointerEnter}
      onPointerLeave={picture.onPointerLeave}
      ref={cardRef}
      style={style}
    >
      {/* The face holds the card's rows above the blade (browse-blade.css). */}
      <div className="k-mnt-browse-card__face">
        <div className="k-mnt-browse-card__head">
          <button
            aria-label={revision
              ? `Select ${displayName}, ${revision}${stale ? ', an older revision' : ''}`
              : `Select ${displayName}`}
            aria-pressed={selected}
            className="k-mnt-browse-card__select"
            data-mnt-card-action="select"
            onClick={(event) => {
              event.stopPropagation()
              onSelectPart(definition.partId, event.currentTarget)
            }}
            type="button"
          >
            <MasterNodeTreeKindGlyph kind={card.nodeKind} labelled />
            <span className="k-mnt-browse-card__name" title={displayName}>
              {displayName}
            </span>
          </button>
          {/* The verb slot: the revision verb, Issue, then a part card's
              Open 3D or Open 2D by its files (01g), or a master/sub-assembly
              card's plus (R306, R216). */}
          <span className="k-mnt-browse-card__verbs">
            {shareEnabled ? <span className="k-mnt-browse-card__reveal">{renderVerb('share')}</span> : null}
            {revisionVerb ? (
              <span className="k-mnt-browse-card__reveal">{renderVerb('up-rev', revisionVerb)}</span>
            ) : null}
            <span className="k-mnt-browse-card__reveal">{renderVerb('thread')}</span>
            {definition.kind === 'assembly' || isRoot
              ? renderAddVerb()
              : openVerb ? renderVerb(openVerb) : null}
          </span>
        </div>
        <div className="k-mnt-browse-card__meta">
          {definition.partNumber ? (
            <span className="k-mnt-browse-card__number">{definition.partNumber}</span>
          ) : null}
          {/* 31-share's guest chain sits here, to the LEFT of the tag, and
              both marks show (R342, canvas 2B1-a); it arrives with its data. */}
          {revision ? (
            // 01e: "Revisions" above the tag after 600 ms, the app's tooltip;
            // a click puts it away and it stays away while the list is open.
            <KyumiTooltip disabled={hopperPhase !== 'closed'}>
              <KyumiTooltipTrigger
                closeOnClick
                delay={REV_TAG_TOOLTIP_DELAY}
                render={(
                  <button
                    aria-controls={hopperOpen ? hopperId : undefined}
                    aria-expanded={hopperOpen}
                    aria-haspopup="listbox"
                    className="k-mnt-browse-card__rev"
                    data-mnt-card-action="revisions"
                    data-preview={previewEntry !== null ? true : undefined}
                    data-stale={stale ? true : undefined}
                    onClick={handleTagClick}
                    onPointerDown={(event) => event.stopPropagation()}
                    ref={tagRef}
                    type="button"
                  />
                )}
              >
                {previewEntry ? revisionTag(previewEntry.revisionNumber) : revision}
                <span className="k-mnt-browse-card__rev-chevron">
                  <KyumiIcon name="chevron" />
                </span>
              </KyumiTooltipTrigger>
              <KyumiMntTooltipContent side="top" sideOffset={REV_TAG_TOOLTIP_OFFSET}>
                Revisions
              </KyumiMntTooltipContent>
            </KyumiTooltip>
          ) : revisionlessRoot ? (
            <span aria-label="No assembly revision" className="shrink-0 text-muted-foreground">
              {EMPTY_DISPLAY}
            </span>
          ) : null}
        </div>
        <div className="k-mnt-browse-card__divider" />
        <div className="k-mnt-browse-card__status" data-status-slot={status?.kind ?? 'reserved'}>
          {status?.kind === 'blocked' ? (
            // The sheet's status rung with the Blocker kind mark (R118).
            <span className="k-status k-mnt-browse-card__blocked" data-state="blocked">
              <span aria-hidden="true" className="k-status__mark"><IssueKindGlyph kind="blocker" /></span>
              <span className="k-status__label">{status.label}</span>
            </span>
          ) : status?.kind === 'in-review' && onOpenStatus ? (
            <button
              className="k-mnt-browse-card__status-door"
              onClick={(event) => {
                event.stopPropagation()
                onOpenStatus(definition.partId)
              }}
              onPointerDown={(event) => event.stopPropagation()}
              type="button"
            >
              <KyumiStatus state="review">{status.label}</KyumiStatus>
            </button>
          ) : status ? (
            // In review without a door, and Sent back, read in the same status
            // rung the door wraps (R327).
            <KyumiStatus state="review">{status.label}</KyumiStatus>
          ) : null}
        </div>
        <MasterNodeTreeCardFoot
          summary={previewEntry
            ? revisionSummaryForReleaseNodeId?.(previewEntry.nodeId)
            : revisionSummary}
        />
      </div>
      {pictureDrawn && !pictureLayer ? pictureAnchor : null}
      {pictureDrawn && pictureLayer ? createPortal(pictureAnchor, pictureLayer) : null}
      {/* R328: the count mark on a part one parent holds through more than one
          usage. It overlays the card's bottom right corner and adds nothing to
          the card's content, size or layout. Its number is read once: the
          element carries the whole sentence and the digits are hidden from it. */}
      {placementCount && placementCount.count > 1 ? (
        <span
          aria-label={masterNodeTreePlacementLabel(placementCount)}
          className="k-mnt-browse-card__placements"
          data-testid="master-node-card-placements"
          role="img"
        >
          <span aria-hidden="true">{`${placementCount.count}×`}</span>
        </span>
      ) : null}
      {hasChildren ? (
        <MasterNodeTreeBlade
          expanded={expanded}
          name={displayName}
          onToggle={() => onTogglePartExpansion(definition.partId)}
        />
      ) : stageIssues ? (
        <MasterNodeTreeBlade
          controls={stageLevelDomId(definition.partId)}
          expanded={stageIssues.open}
          name={displayName}
          onToggle={stageIssues.onToggle}
          opens="issues"
        />
      ) : null}
      {revisionOptions && hopperPhase !== 'closed' ? (
        <MasterNodeTreeRevisionHopper
          currentRevisionNumber={displayedRevisionNumber}
          drafts={revisionOptions.drafts}
          entries={revisionOptions.entries}
          loading={revisionOptions.loading}
          id={hopperId}
          onClose={() => closeHopper(true)}
          onCommit={(entry) => {
            revisionOptions.selectRevision(entry.route)
            closeHopper(true)
          }}
          onCommitDraft={(draftId) => {
            revisionOptions.selectDraft?.(draftId)
            closeHopper(true)
          }}
          shownDraftId={revisionOptions.shownDraftId}
          onExited={exitHopper}
          onPreview={setPreviewEntry}
          state={hopperPhase}
        />
      ) : null}
      {addOpen && addComponent ? (
        // The dialog portals out, but its presses still bubble through the
        // card's React tree: stopped here, they neither select the card nor
        // start a drag or a pan.
        <span
          className="k-mnt-browse-card__add-layer"
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <MasterNodeTreeAddComponentDialog
            canCreate={addComponent.canCreate}
            canUseExisting={addComponent.canUseExisting}
            createReason={addComponent.createReason}
            meta={[
              definition.partNumber,
              displayedRevisionNumber !== null ? `Rev ${displayedRevisionNumber}` : null,
            ].filter(Boolean).join(' · ') || null}
            name={displayName}
            onClose={() => setAddOpen(false)}
            onCreate={(kind) => addComponent.onCreate(definition.partId, kind)}
            onUseExisting={addComponent.onUseExisting
              ? () => addComponent.onUseExisting?.(definition.partId)
              : undefined}
            returnFocus={plusRef}
            useExistingReason={addComponent.useExistingReason}
          />
        </span>
      ) : null}
    </article>
  )
}
