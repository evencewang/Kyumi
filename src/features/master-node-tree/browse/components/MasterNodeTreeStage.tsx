import { Fragment, useId, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { PROJECT_ASSEMBLY_FILE_ACCEPT } from '@/features/_shared'

import type { MasterNodeTreeCardStatus } from '../lib/card-status'
import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeCard as MasterNodeTreeCardModel,
  MasterNodeTreeLayout,
  MasterNodeTreeProjection,
  MasterNodeTreeUsage,
} from '../../types'
import type {
  MasterNodeTreeProjectImport,
  MasterNodeTreeProjectIntake,
} from '../../MasterNodeTreeBrowseSurface.types'
import { MasterNodeTreeCameraControls } from './MasterNodeTreeCameraControls'
import {
  MasterNodeTreeCard,
  type MasterNodeTreeCardAddComponent,
  type MasterNodeTreeCardIntentVerb,
  type MasterNodeTreeCardRevisionOptions,
  type MasterNodeTreeCardRevisionVerb,
  type MasterNodeTreeCardVerbIntent,
} from './MasterNodeTreeCard'
import { MasterNodeTreeChildrenMenu } from './MasterNodeTreeChildrenMenu'
import { MasterNodeTreeListNode } from './MasterNodeTreeListNode'
import { masterNodeTreeCardKey } from '../../lib/canvas-cards'
import { listNodeKey } from '../../lib/layout'
import {
  masterNodeTreeGridLevels,
} from '../lib/grid'
import type { MasterNodeTreeHoverPictureLoad } from '../lib/hover-picture'
import { masterNodeTreePlacementCounts } from '../lib/placement-count'
import type { CardSizes, SnapGuide } from '../lib/snap-drag'
import type { MasterNodeTreeDragState } from '../use-master-node-tree-canvas-interactions'
import type {
  MasterNodeTreeChildOrderView,
  MasterNodeTreeChildrenMenuAnchor,
} from '../browse-controller.types'
import type {
  MasterNodeTreeRevisionSummary,
  MasterNodeTreeRevisionSummaryTarget,
} from '../../lib/revision-summary-query'

/**
 * How far inside a card's edge an edge's own end sits, so both ends are hidden
 * under the cards and the line reads as attached whether the port or the blade
 * is on top (the join line and hidden ends).
 */
const JOIN_INSET = 8
/** One port diameter of straight run outside each card before the curve begins. */
const JOIN_STUB = 14

/** The cubic every edge takes between two join points. */
function joinCurve(startX: number, startY: number, endX: number, endY: number): string {
  // A straight run of one port diameter leaves each card before the curve
  // begins, so the line crosses the port squarely however steep the climb.
  // The handles then grow with the climb, capped at the remaining run so the
  // curve never loops past the child (2a-E1, 2a-E3). Cards closer than two
  // stubs shorten the stubs rather than crossing them.
  const dir = endX >= startX ? 1 : -1
  const span = Math.abs(endX - startX)
  const stub = Math.min(JOIN_STUB, Math.max(0, (span - JOIN_INSET) / 2))
  const sx = startX + stub * dir
  const ex = endX - stub * dir
  const dx = Math.abs(ex - sx)
  const dy = Math.abs(endY - startY)
  const bend = Math.max(36, dx / 2, Math.min(dx, dy / 2))
  return `M ${startX} ${startY} L ${sx} ${startY} C ${sx + bend * dir} ${startY}, ${ex - bend * dir} ${endY}, ${ex} ${endY} L ${endX} ${endY}`
}

/**
 * A card's join line: its vertical mid-line, half the height it renders at
 * (the canvas default `--join-y: 50%`; the lift's 46px is the mid-line of its
 * own 92px card, not a fixed offset). Falls back to the family's card height
 * until the DOM has been measured.
 */
function cardJoinY(
  layout: MasterNodeTreeLayout,
  partId: string,
  top: number,
  cardSizes: CardSizes,
): number {
  return top + (cardSizes[partId]?.height ?? layout.cardHeight) / 2
}

/** Where an edge leaves its parent: 8px inside the right edge, on the join line. */
function joinStart(
  layout: MasterNodeTreeLayout,
  parentPartId: string,
  cardSizes: CardSizes,
): { x: number, y: number } | null {
  const parent = layout.cardPositions[parentPartId]
  if (!parent) return null
  const width = cardSizes[parentPartId]?.width ?? layout.cardWidth
  return {
    x: parent.x + width - JOIN_INSET,
    y: cardJoinY(layout, parentPartId, parent.y, cardSizes),
  }
}

function connectorPath(
  layout: MasterNodeTreeLayout,
  parentPartId: string,
  childPartId: string,
  cardSizes: CardSizes,
): string | null {
  const start = joinStart(layout, parentPartId, cardSizes)
  const child = layout.cardPositions[childPartId]
  if (!start || !child) return null
  return joinCurve(
    start.x,
    start.y,
    child.x + JOIN_INSET,
    cardJoinY(layout, childPartId, child.y, cardSizes),
  )
}

/** A list node takes an inbound edge from its parent like any child. */
function listNodeConnectorPath(
  layout: MasterNodeTreeLayout,
  parentPartId: string,
  cardSizes: CardSizes,
): string | null {
  const start = joinStart(layout, parentPartId, cardSizes)
  const listNode = layout.listNodePositions[parentPartId]
  if (!start || !listNode) return null
  return joinCurve(
    start.x,
    start.y,
    listNode.x + JOIN_INSET,
    // A list node's join line is its own centre.
    listNode.y + layout.listNodeHeight / 2,
  )
}

export interface MasterNodeTreeStageProps {
  shareEnabled?: boolean
  /**
   * The plus on master and sub-assembly cards (R306), with the surface's
   * fact that an older revision is inspected as its greyed reason.
   */
  addComponent?: MasterNodeTreeCardAddComponent | null
  allCards: readonly MasterNodeTreeCardModel[]
  camera: MasterNodeTreeCameraTarget
  cardSizes: CardSizes
  cardVerbIntent?: MasterNodeTreeCardVerbIntent | null
  dragState?: MasterNodeTreeDragState | null
  feedback?: { id: number; message: string } | null
  /** Each card's picture on hover (49.6, card 4.13); null for every card while "Picture on hover" is off. */
  hoverPictureFor?: (partId: string) => MasterNodeTreeHoverPictureLoad | null
  onHoverPictureBroken?: (url: string) => void
  /** The stage-foot message slot: a draft's "Draft started from Rev 2 · Name it" (R117). */
  footMessage?: ReactNode
  snapGuides: readonly SnapGuide[]
  layout: MasterNodeTreeLayout
  projection: MasterNodeTreeProjection
  masterName: string
  projectIntake?: MasterNodeTreeProjectIntake
  /** The selected node's loaded history for its card's rev tag hopper. */
  revisionOptions?: MasterNodeTreeCardRevisionOptions | null
  revisionSummaryFor?: (
    target: MasterNodeTreeRevisionSummaryTarget,
  ) => MasterNodeTreeRevisionSummary | undefined
  revisionTargetForPart?: (partId: string) => MasterNodeTreeRevisionSummaryTarget | null
  /** Each card's revision verb (R78), or nothing. */
  revisionVerbFor?: (partId: string) => MasterNodeTreeCardRevisionVerb | null
  /** Why a card's revision verb is greyed (03d: no model yet on a part's first revision), or nothing. */
  revisionVerbReasonFor?: (partId: string) => string | null
  rootPartId: string
  selectedPartId: string | null
  selectedOccurrencePath?: string | null
  usages: readonly MasterNodeTreeUsage[]
  selectedRevisionNumber?: number | null
  /**
   * The revision a part's place shows, for every card (R342): a place pinned
   * to Rev 1 reads Rev 1 whether or not its card is selected. Null where the
   * read numbers no place, and the card falls back to the node's latest.
   */
  placeRevisionNumberFor?: (partId: string) => number | null
  /**
   * The issues door for one card (R125): absent while "Issues on the stage"
   * is off, so the stage is exactly as it was until a person asks for it.
   */
  stageIssuesFor?: (partId: string) => {
    open: boolean
    /** How high this cascade sits, which the card rises with (R125). */
    depth: number
    onToggle: () => void
  } | undefined
  /**
   * Level 2 for one card, drawn beside it and joined to it (R125). The stage
   * places it; what it holds is the levels' own business. It hands over the
   * card's own join line and the width it renders at, because the levels hang
   * from that line exactly as a branch's edge leaves it.
   */
  renderStageLevels?: (input: {
    partId: string
    position: { x: number; y: number }
    joinY: number
    cardWidth: number
  }) => ReactNode
  /** The node whose card shows a draft, read "Draft 2 › 3" on its tag. */
  draftShownPartId?: string | null
  /** The shown draft's pair, "2 › 3" or "2 › next" (`draftPair`), for that card's tag (03a). */
  draftShownPair?: string | null
  /** Each card's status slot (`lib/card-status.ts`). */
  cardStatusFor?: (partId: string) => MasterNodeTreeCardStatus | null
  /** The status slot's In review door. */
  onOpenCardStatus?: (partId: string) => void
  /** The node whose draft start is on its way: its revision verb is busy. */
  revisionBusyPartId?: string | null
  stageRef?: Ref<HTMLElement>
  onCardPointerDown?: (
    partId: string,
    event: PointerEvent<HTMLElement>,
  ) => void
  /** The release after a drag: true when the click belongs to the gesture. */
  onConsumeSuppressedClick?: (partId: string) => boolean
  onFitCamera: () => void
  onStagePointerDown?: (event: PointerEvent<HTMLElement>) => void
  /** A tick in the menu; `anchor` names what it hangs from, which the tick holds still. */
  onChooseVisibleChild: (
    parentPartId: string,
    childPartId: string,
    selected: boolean,
    anchor: MasterNodeTreeChildrenMenuAnchor,
  ) => void
  /** The menu's "All" box: several children ticked or unticked as one change. */
  onChooseVisibleChildren: (
    parentPartId: string,
    childPartIds: readonly string[],
    selected: boolean,
    anchor: MasterNodeTreeChildrenMenuAnchor,
  ) => void
  /** Each parent's shared child order as the menu reads it (01f-order); absent, assembly order. */
  childOrder?: MasterNodeTreeChildOrderView
  /**
   * A project editor's new order for a parent's children (01f-order): its
   * child keys first to last, or null for assembly order; answers its Undo.
   * Absent for a reader: the menu offers no drag and no reset.
   */
  onArrangeChildren?: (
    parentPartId: string,
    childKeys: readonly string[] | null,
    anchor: MasterNodeTreeChildrenMenuAnchor,
  ) => (() => void) | null
  onSelectPart: (partId: string, focusOrigin?: HTMLElement | null) => void
  /**
   * A card of a part drawn once per revision stands for its own places: a
   * press selects its first place rather than the part. Absent, it selects the part.
   */
  onSelectPlace?: (card: MasterNodeTreeCardModel, focusOrigin?: HTMLElement | null) => void
  /** A card's Open 3D / Open 2D: selects its place so the viewer opens that place's revision (01g-8). */
  onSelectCardToOpen?: (card: MasterNodeTreeCardModel, focusOrigin?: HTMLElement | null) => void
  /** The files of the revision a card's place shows, for its own open button (01g-8). */
  cardFilesFor?: (card: MasterNodeTreeCardModel) => MasterNodeTreeCardModel['definition']['revisionFiles'] | null
  onRequestCardVerb?: (partId: string, verb: MasterNodeTreeCardIntentVerb) => void
  onRevisionHopperClose?: () => void
  onRevisionHopperOpen?: (
    partId: string,
    entries: readonly import('./MasterNodeTreeRevisionHopper').MasterNodeTreeRevisionHopperEntry[],
  ) => void
  onCardVerbSettled?: (reason: string | null) => void
  onToggleListNode: (parentPartId: string) => void
  /** Opens or closes one list node's menu outright (the outside press, Escape). */
  onSetListOpen: (parentPartId: string, open: boolean) => void
  /** A card's blade or arrow keys: open or close the branch under it. */
  onTogglePartExpansion: (partId: string) => void
  onZoomIn: () => void
  onZoomOut: () => void
  /** A card's right-click menu (01g); `card` is the drawn card it was asked of. */
  onOpenCardMenu?: (
    card: MasterNodeTreeCardModel,
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => void
  /** A "+N more" list node's right-click menu (01g). */
  onOpenListMenu?: (
    node: MasterNodeTreeProjection['listNodes'][number],
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => void
  /** A right-click on the stage itself: the canvas menu, where it applies (01g). */
  onStageContextMenu?: (event: MouseEvent<HTMLElement>) => void
  /** A stage right-click menu is open: no card shows its picture meanwhile (01g). */
  contextMenuOpen?: boolean
  /** The focused path's chip, at the stage's top centre (01g, G1A). */
  focusChip?: ReactNode
  /**
   * The parent whose "On the stage" menu was opened by "Arrange child nodes"
   * (01g): it hangs under the parent's card, list node or not.
   */
  cardAnchoredListPartId?: string | null
}

export function MasterNodeTreeStage({
  addComponent,
  allCards,
  camera,
  cardSizes,
  cardVerbIntent,
  dragState,
  feedback,
  hoverPictureFor,
  onHoverPictureBroken,
  footMessage,
  snapGuides,
  layout,
  projection,
  projectIntake,
  masterName,
  revisionOptions,
  revisionSummaryFor,
  revisionTargetForPart,
  revisionVerbFor,
  shareEnabled = false,
  revisionVerbReasonFor,
  rootPartId,
  selectedPartId,
  selectedOccurrencePath,
  usages,
  selectedRevisionNumber,
  placeRevisionNumberFor,
  stageIssuesFor,
  renderStageLevels,
  draftShownPartId,
  draftShownPair = null,
  cardStatusFor,
  onOpenCardStatus,
  revisionBusyPartId,
  stageRef,
  onCardPointerDown,
  onConsumeSuppressedClick,
  onFitCamera,
  onStagePointerDown,
  onChooseVisibleChild,
  onChooseVisibleChildren,
  childOrder,
  onArrangeChildren,
  onSelectPart,
  onSelectPlace,
  onSelectCardToOpen,
  cardFilesFor,
  onRequestCardVerb,
  onRevisionHopperClose,
  onRevisionHopperOpen,
  onCardVerbSettled,
  onToggleListNode,
  onSetListOpen,
  onTogglePartExpansion,
  onZoomIn,
  onZoomOut,
  onOpenCardMenu,
  onOpenListMenu,
  onStageContextMenu,
  contextMenuOpen = false,
  focusChip = null,
  cardAnchoredListPartId = null,
}: MasterNodeTreeStageProps) {
  // The revision a card shows (R342): a card of one revision reads its own;
  // the selected card reads the selection's; every other card its place's,
  // falling back to the node's latest. The menu's rows read the same.
  const cardRevisionNumber = (card: MasterNodeTreeCardModel): number | null => {
    const partId = card.definition.partId
    const cardKey = masterNodeTreeCardKey(card)
    const holdsSelection = partId === selectedPartId && cardKey === selectedCardKey
    const fixedRelease = holdsSelection ? null : card.shownRelease ?? null
    const override = fixedRelease
      ? fixedRelease.revisionNumber
      : holdsSelection
        ? selectedRevisionNumber
        : placeRevisionNumberFor?.(partId) ?? null
    return override ?? card.definition.revisionNumber
  }
  // A child's open issues in the menu: its places under this parent read the
  // usage's own count (R125); with none, the node's. The counts are indexed
  // once per change of the usages, by parent and usage, since the menu reads
  // them on every frame a pan draws.
  const cardByKey = useMemo(
    () => new Map(allCards.map((card) => [masterNodeTreeCardKey(card), card])),
    [allCards],
  )
  const usageIssueCounts = useMemo(() => {
    const byParent = new Map<string, Map<string, number>>()
    for (const usage of usages) {
      if (usage.openIssueCount === undefined) continue
      const counts = byParent.get(usage.parentAssemblyPartId) ?? new Map<string, number>()
      counts.set(usage.usageId, usage.openIssueCount)
      byParent.set(usage.parentAssemblyPartId, counts)
    }
    return byParent
  }, [usages])
  const childOpenIssueCount = (parentKey: string, childKey: string): number => {
    const child = cardByKey.get(childKey)
    if (!child) return 0
    const parentPartId = cardByKey.get(parentKey)?.definition.partId ?? parentKey
    const counts = usageIssueCounts.get(parentPartId)
    let most: number | null = null
    for (const { usageId } of child.occurrences) {
      const count = usageId ? counts?.get(usageId) : undefined
      if (count !== undefined) most = Math.max(most ?? count, count)
    }
    return most ?? child.definition.openIssueCount ?? 0
  }
  const closeListNode = (parentPartId: string) => onSetListOpen(parentPartId, false)
  const listNodesByParent = new Map(projection.listNodes.map((node) => [node.parentPartId, node]))
  const menuIdPrefix = useId()
  const menuIdFor = (parentPartId: string) => `${menuIdPrefix}children-${parentPartId}`
  // A part drawn once per revision has one card for the selected place (the
  // part's own card when no place of another revision is selected); that
  // card carries everything that belongs to the selected node.
  const selectedCardKey = selectedPartId
    ? projection.cards.find((card) => (
      card.definition.partId === selectedPartId
      && card.canvasKey !== undefined
      && card.occurrences.some(({ occurrencePath }) => occurrencePath === selectedOccurrencePath)
    ))?.canvasKey ?? selectedPartId
    : null
  // The outline goes on the selected card alone (01f: no carrier; closing a
  // branch moves the selection to it instead).
  const outlinedKey = selectedCardKey
  const [pictureLayer, setPictureLayer] = useState<HTMLDivElement | null>(null)
  const cameraStyle = {
    '--k-mnt-camera-x': `${camera.x}px`,
    '--k-mnt-camera-y': `${camera.y}px`,
    '--k-mnt-camera-zoom': camera.scale,
  } as CSSProperties
  // The grid is painted on the stage, outside the camera transform, so it
  // follows the camera by arithmetic instead (spec stage-grid): two dot levels
  // on one tile, the in-between dots faded in by the zoom (01f, G4A), the
  // pattern offset by the camera's position within one tile so the dots pan
  // with the view. The dot itself keeps the recipe's 1.2px radius.
  const grid = masterNodeTreeGridLevels(camera)
  const gridStyle = {
    '--k-mnt-grid-tile': `${grid.tile}px`,
    '--k-mnt-grid-half': `${grid.half}px`,
    '--k-mnt-grid-fade': `${(grid.fade * 100).toFixed(2)}%`,
    '--k-mnt-grid-x': `${grid.x}px`,
    '--k-mnt-grid-y': `${grid.y}px`,
  } as CSSProperties
  const rootOnly = allCards.length === 1
    && allCards[0]?.definition.partId === rootPartId

  // The input port follows the drawn incoming edge: for a drawn card, its
  // parent relation in the tree is also the connector that enters it.
  const childPartIds = new Set<string>()
  for (const edge of projection.edges) childPartIds.add(edge.childPartId)

  // The output port follows the tree, not the drawn edges: a parent keeps it
  // while its children are collapsed, since the expand affordance lives there.
  // Read from the occurrences the rail reads for its expand chevron: every
  // occurrence with a parent names, by path, an occurrence that has children.
  const parentOccurrencePaths = new Set<string>()
  for (const card of allCards) {
    for (const occurrence of card.occurrences) {
      if (occurrence.parentOccurrencePath) {
        parentOccurrencePaths.add(occurrence.parentOccurrencePath)
      }
    }
  }
  const hasChildrenInTree = (card: MasterNodeTreeCardModel): boolean => (
    card.occurrences.some(({ occurrencePath }) => parentOccurrencePaths.has(occurrencePath))
  )

  // A card's branch is open when the projection draws something under it: an
  // edge to a child, or the list node holding the children it does not draw.
  const expandedPartIds = new Set<string>()
  for (const edge of projection.edges) expandedPartIds.add(edge.parentPartId)
  for (const node of projection.listNodes) expandedPartIds.add(node.parentPartId)

  const placementCounts = masterNodeTreePlacementCounts(
    usages,
    allCards.map((card) => card.definition),
    rootPartId,
    masterName,
    selectedPartId,
    selectedOccurrencePath ?? null,
  )

  return (
    <main
      aria-label="Master Node Tree graph"
      className="k-mnt-stage"
      onContextMenu={onStageContextMenu}
      onPointerDown={onStagePointerDown}
      ref={stageRef}
      role="region"
      style={gridStyle}
    >
      <div
        className="k-mnt-stage__camera"
        data-testid="master-node-tree-camera"
        style={cameraStyle}
      >
        <svg
          aria-hidden="true"
          className="k-mnt-browse-connectors"
          data-testid="master-node-connector-layer"
          height={Math.max(1, layout.bounds.maxY)}
          width={Math.max(1, layout.bounds.maxX)}
        >
          {/* An edge is drawn the frame its branch opens and gone the frame it
              closes: nothing here animates in or out. */}
          {projection.edges.map((edge) => {
            const path = connectorPath(
              layout,
              edge.parentPartId,
              edge.childPartId,
              cardSizes,
            )
            return path ? (
              <path
                className="k-mnt-connector"
                d={path}
                data-testid="master-node-connector"
                key={`${edge.parentPartId}:${edge.childPartId}`}
              />
            ) : null
          })}
          {projection.listNodes.map((node) => {
            const path = listNodeConnectorPath(layout, node.parentPartId, cardSizes)
            return path ? (
              <path
                className="k-mnt-connector"
                d={path}
                data-list-node-connector="true"
                data-testid="master-node-connector"
                key={`${node.parentPartId}:list`}
              />
            ) : null
          })}
          {snapGuides.map((guide) => (
            <line
              className="k-mnt-snap-guide"
              data-testid="master-node-snap-guide"
              key={guide.orientation}
              x1={guide.orientation === 'vertical' ? guide.position : guide.start}
              x2={guide.orientation === 'vertical' ? guide.position : guide.end}
              y1={guide.orientation === 'horizontal' ? guide.position : guide.start}
              y2={guide.orientation === 'horizontal' ? guide.position : guide.end}
            />
          ))}
        </svg>

        {projection.cards.map((card) => {
          const partId = card.definition.partId
          const cardKey = masterNodeTreeCardKey(card)
          const position = layout.cardPositions[cardKey]
          // The part's selection and its per-node doors (revision history,
          // verbs, drafts, stage issues) live on one of its cards; a card of
          // another revision reads only its own release.
          const holdsSelection = partId === selectedPartId && cardKey === selectedCardKey
          const speaksForPart = partId === selectedPartId ? holdsSelection : cardKey === partId
          const fixedRelease = holdsSelection ? null : card.shownRelease ?? null
          const revisionTarget = fixedRelease
            ? { partId, releaseNodeId: fixedRelease.releaseNodeId }
            : revisionTargetForPart?.(partId) ?? null
          const selectsPlace = card.shownRelease && onSelectPlace
            ? (_partId: string, focusOrigin?: HTMLElement | null) => onSelectPlace(card, focusOrigin)
            : null
          return position ? (
            <Fragment key={cardKey}>
              <MasterNodeTreeCard
                addComponent={addComponent ?? null}
                card={card}
                dragPhase={dragState?.partId === cardKey ? dragState.phase : null}
                expanded={expandedPartIds.has(cardKey)}
                hasChildren={hasChildrenInTree(card)}
                hasParent={childPartIds.has(cardKey)}
                hoverPicture={hoverPictureFor?.(partId) ?? null}
                hoverPictureLayer={pictureLayer}
                isRoot={partId === rootPartId}
                onHoverPictureBroken={onHoverPictureBroken}
                onCardPointerDown={onCardPointerDown}
                onRequestVerb={onRequestCardVerb}
                onRevisionHopperClose={onRevisionHopperClose}
                onRevisionHopperOpen={onRevisionHopperOpen}
                onSelectPart={selectsPlace ?? onSelectPart}
                onSelectToOpen={onSelectCardToOpen
                  ? (focusOrigin) => onSelectCardToOpen(card, focusOrigin)
                  : undefined}
                openFiles={cardFilesFor ? cardFilesFor(card) : undefined}
                onTogglePartExpansion={onTogglePartExpansion}
                onVerbSettled={onCardVerbSettled}
                contextMenuOpen={contextMenuOpen}
                onOpenContextMenu={onOpenCardMenu
                  ? (anchor, origin) => onOpenCardMenu(card, anchor, origin)
                  : undefined}
                placementCount={speaksForPart ? placementCounts.get(partId) ?? null : null}
                position={position}
                revisionNumberOverride={cardRevisionNumber(card)}
                revisionOptions={holdsSelection ? revisionOptions ?? null : null}
                revisionVerb={speaksForPart ? revisionVerbFor?.(partId) ?? null : null}
                shareEnabled={shareEnabled && speaksForPart}
                revisionVerbReason={speaksForPart ? revisionVerbReasonFor?.(partId) ?? null : null}
                draftShown={speaksForPart && draftShownPartId === partId}
                draftShownPair={speaksForPart && draftShownPartId === partId ? draftShownPair : null}
                status={cardStatusFor?.(partId) ?? null}
                onOpenStatus={onOpenCardStatus}
                revisionVerbBusy={speaksForPart && revisionBusyPartId === partId}
                stageIssues={speaksForPart ? stageIssuesFor?.(partId) : undefined}
                revisionSummary={revisionTarget && revisionSummaryFor
                  ? revisionSummaryFor(revisionTarget)
                  : undefined}
                revisionSummaryForReleaseNodeId={revisionSummaryFor
                  ? (releaseNodeId) => revisionSummaryFor({ partId, releaseNodeId })
                  : undefined}
                selected={outlinedKey === cardKey}
                verbIntent={speaksForPart && cardVerbIntent?.partId === partId ? cardVerbIntent : null}
              />
              {/* The cascade follows its own card in the DOM as it does in the
                  prototype. Keyboard travel therefore reaches the opened box
                  before the next card, while absolute placement stays on the
                  same transformed plane (R125). */}
              {speaksForPart ? renderStageLevels?.({
                partId,
                position,
                joinY: cardJoinY(layout, cardKey, position.y, cardSizes),
                cardWidth: cardSizes[cardKey]?.width ?? layout.cardWidth,
              }) : null}
            </Fragment>
          ) : null
        })}

        {/* JC1 (card 4.13): the hovered card's picture, above every card and level on the plane; an open rev tag dropdown's card sits above it (round 72). */}
        <div className="k-mnt-stage__picture-layer" data-testid="master-node-tree-picture-layer" ref={setPictureLayer} />

        {/* A list node and its parent's open menu (01f-follow) on the camera
            plane. The menu is the parent's, not the list node's: opened from
            the list node it sits beside the cards and follows it in the DOM,
            so Tab goes from the button into it; opened for a parent with no
            list node (01g's "Arrange child nodes") it hangs under the
            parent's card. One slot per parent keeps the menu mounted while a
            tick draws or takes away the list node. */}
        {projection.childMenus.map((menu) => {
          const listNode = listNodesByParent.get(menu.parentPartId) ?? null
          const position = listNode ? layout.listNodePositions[menu.parentPartId] : undefined
          const parentPosition = layout.cardPositions[menu.parentPartId]
          if (!position && !(menu.open && parentPosition)) return null
          // A list node is a node: it is dragged by the same hand as a card,
          // under the key the layout homes it by.
          const key = listNodeKey(menu.parentPartId)
          const menuId = menuIdFor(menu.parentPartId)
          return (
            <Fragment key={menu.parentPartId}>
              {listNode && position ? (
                <MasterNodeTreeListNode
                  dragPhase={dragState?.partId === key ? dragState.phase : null}
                  menuId={menu.open ? menuId : undefined}
                  node={listNode}
                  onConsumeSuppressedClick={onConsumeSuppressedClick}
                  onOpenContextMenu={onOpenListMenu
                    ? (anchor, origin) => onOpenListMenu(listNode, anchor, origin)
                    : undefined}
                  onPointerDown={(event) => onCardPointerDown?.(key, event)}
                  onToggleListNode={onToggleListNode}
                  position={position}
                />
              ) : null}
              {menu.open && parentPosition ? (
                <MasterNodeTreeChildrenMenu
                  allCards={allCards}
                  anchorToCard={cardAnchoredListPartId === menu.parentPartId}
                  camera={camera}
                  childOrder={childOrder}
                  childBoxes={Object.fromEntries(menu.selectedPartIds.flatMap((childKey) => {
                    const card = layout.cardPositions[childKey]
                    return card ? [[childKey, {
                      ...card,
                      width: cardSizes[childKey]?.width ?? layout.cardWidth,
                      height: cardSizes[childKey]?.height ?? layout.cardHeight,
                    }]] : []
                  }))}
                  id={menuId}
                  listNode={position ? {
                    ...position,
                    width: layout.listNodeWidth,
                    height: layout.listNodeHeight,
                  } : null}
                  node={menu}
                  onArrangeChildren={onArrangeChildren}
                  onChooseVisibleChild={onChooseVisibleChild}
                  onChooseVisibleChildren={onChooseVisibleChildren}
                  onClose={closeListNode}
                  openIssueCountFor={childOpenIssueCount}
                  parentCard={{
                    ...parentPosition,
                    width: cardSizes[menu.parentPartId]?.width ?? layout.cardWidth,
                    height: cardSizes[menu.parentPartId]?.height ?? layout.cardHeight,
                  }}
                  revisionNumberFor={cardRevisionNumber}
                />
              ) : null}
            </Fragment>
          )
        })}
      </div>

      {projectIntake?.importing ? (
        <MasterNodeTreeImportLine projectImport={projectIntake.importing} />
      ) : rootOnly ? (
        <p className="k-mnt-browse-stage__empty-note">
          No child parts or components yet.
        </p>
      ) : null}

      {feedback ? (
        <div className="k-mnt-stage__feedback" key={feedback.id} role="status">
          {feedback.message}
        </div>
      ) : null}

      {footMessage}

      {focusChip}

      <MasterNodeTreeCameraControls
        onFit={onFitCamera}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
      />
    </main>
  )
}

/**
 * A project still importing its STEP (R286, R292): one line on the stage,
 * the wizard's words, and after a failed import the wizard's two doors.
 */
function MasterNodeTreeImportLine({ projectImport }: { projectImport: MasterNodeTreeProjectImport }) {
  const inputRef = useRef<HTMLInputElement>(null)
  if (projectImport.state === 'importing') {
    // The file read has not answered: the line waits for the file's name
    // rather than being rewritten. The failed line and its doors need none.
    if (projectImport.pending) return null
    return (
      <p className="k-mnt-browse-stage__empty-note" role="status">
        {projectImport.fileName ? `Importing ${projectImport.fileName}` : 'Importing'}
      </p>
    )
  }
  return (
    <div className="k-mnt-browse-stage__import" role="alert">
      <span>{projectImport.sending ?? 'Import failed'}</span>
      <KyumiButton disabled={projectImport.sending !== null} onClick={() => inputRef.current?.click()} variant="secondary">
        Replace file
      </KyumiButton>
      <KyumiButton disabled={projectImport.sending !== null} onClick={projectImport.onAddLater} variant="ghost">
        Add later
      </KyumiButton>
      <input
        accept={PROJECT_ASSEMBLY_FILE_ACCEPT}
        aria-label="Choose a replacement file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.currentTarget.value = ''
          if (file) projectImport.onReplaceFile(file)
        }}
        ref={inputRef}
        type="file"
      />
      {projectImport.error ? <span className="k-mnt-browse-stage__import-error">{projectImport.error}</span> : null}
    </div>
  )
}

// The two path builders are the join line's arithmetic, tested on their own
// (MarkupOverlay's markupCenter is exported the same way).
// eslint-disable-next-line react-refresh/only-export-components
export { connectorPath, listNodeConnectorPath }
