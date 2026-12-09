import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeCanvasReturn,
  MasterNodeTreeDefinition,
  MasterNodeTreeInput,
  MasterNodeTreeLayout,
  MasterNodeTreeModel,
  MasterNodeTreePoint,
  MasterNodeTreePresentationStorage,
  MasterNodeTreeProjection,
  MasterNodeTreeSelection,
  MasterNodeTreeViewport,
} from '../types'
import type {
  MasterNodeTreeBreadcrumbModel,
  MasterNodeTreeRailRow,
  MasterNodeTreeScope,
  MasterNodeTreeSearchResult,
  MasterNodeTreeSubAssembly,
} from './types'
import type { MasterNodeTreeOccurrenceRouteResolution } from './lib/occurrence-route'
import type { MasterNodeTreeRootRevisionView } from '../MasterNodeTreeBrowseSurface.types'

export type RailMovement =
  | 'next'
  | 'previous'
  | 'parent'
  | 'first-child'
  | 'first'
  | 'last'

export interface UseMasterNodeTreeBrowseOptions {
  childLimit?: number
  /**
   * The project's shared child orders (01f-order): per parent definition, its
   * child usage ids in the arranged order. The rail, the canvas, the list
   * node, the menu and the default first N all follow it.
   */
  childOrders?: Readonly<Record<string, readonly string[]>>
  /** A parent's new shared order (its child usage ids), or null for assembly order. */
  onChildOrderChange?: (parentPartId: string, usageIds: readonly string[] | null) => void
  definitionSelectionPartId?: string | null
  projectName: string
  structure: MasterNodeTreeInput
  selection: MasterNodeTreeSelection
  onSelectionChange: (selection: MasterNodeTreeSelection) => void
  revisionViewReady?: boolean
  /**
   * Whether a card picked on the stage selects its place (01f). Off while a
   * saved revision is inspected, whose route keeps the part-only pick.
   */
  stagePicksPlaces?: boolean
  /**
   * A saved revision is inspected: its camera is per visit and is not saved
   * for the next return (01f review).
   */
  revisionInspected?: boolean
  /**
   * The part a way back from its viewer names (01f, Jimmy 1A): if its place
   * is gone while the part stands, its first place is selected, no recovery.
   */
  viewerReturnPartId?: string | null
  onRevisionScopeChange?: (scope: MasterNodeTreeRootRevisionView['scope']) => void
  presentation?: {
    projectId: string
    storage?: MasterNodeTreePresentationStorage
    userId: string
  }
}

/**
 * What an open "On the stage" menu hangs from (01f-follow right-click): its
 * list node, beside the cards, or with no list node when it opened, its
 * parent's card. Fixed while the menu stays open; a tick holds that object.
 */
export type MasterNodeTreeChildrenMenuAnchor = 'list-node' | 'card'

export interface MasterNodeTreeBrowseActions {
  chooseListChild: (
    parentPartId: string,
    childPartId: string,
    selected: boolean,
    anchor?: MasterNodeTreeChildrenMenuAnchor,
  ) => void
  /** Ticks or unticks several children at once: the menu's "All" box (01f-follow). */
  chooseListChildren: (
    parentPartId: string,
    childPartIds: readonly string[],
    selected: boolean,
    anchor?: MasterNodeTreeChildrenMenuAnchor,
  ) => void
  /**
   * Sets a parent's shared child order from the menu (01f-order): its child
   * canvas keys first to last, or null for assembly order. What the menu
   * hangs from holds still through it, as through a tick. Answers the way
   * back to the order before (the toast's Undo), which holds the same way;
   * a change that leaves the order as it is does nothing and answers null.
   */
  arrangeChildren: (
    parentPartId: string,
    childKeys: readonly string[] | null,
    anchor?: MasterNodeTreeChildrenMenuAnchor,
  ) => (() => void) | null
  chooseSearchResult: (result: MasterNodeTreeSearchResult) => void
  closeStructureDrawer: () => void
  /**
   * Closes everything under the master on rail and stage together, the two
   * being one expansion (6A-d). The master itself stays open: a rail with no
   * rows at all is not a view of anything.
   */
  collapseAll: () => void
  /** Leaves the scope: the whole tree on the rail, the master on the stage. */
  clearScope: () => void
  focusOccurrence: (occurrencePath: string) => void
  moveRailFocus: (occurrencePath: string, movement: RailMovement) => void
  navigateToDefinition: (partId: string) => void
  openStructureDrawer: () => void
  fitCamera: () => void
  /**
   * Holds a card or list node (by its canvas or list key) still on screen
   * through the layout change the caller makes next (01f-follow, J3): the
   * camera shifts by the object's layout move in the same frame, with no
   * easing. A tick in a list node's menu holds that list node; in a menu
   * hung under its parent's card, that card. `fallbackKey` is held instead
   * when the change takes `key` off the stage. A hold that no layout change
   * follows does nothing.
   */
  holdOnScreen: (key: string, fallbackKey?: string) => void
  /**
   * Brings a card into view at the camera's scale once the layout draws it,
   * clear of `coverRight` pixels laid over the stage (the overlay side card),
   * and once more if the stage is next measured smaller (the side card
   * docking); a card already in full view does not move the camera. Spent
   * after that, and let go at the next hand move or at `null`. With `glide`
   * the camera moves there in a 160 ms ease-out (a rail pick, 01f G3B), which
   * any pan, wheel or key stops; reduced motion makes it instant.
   */
  revealCard: (key: string | null, coverRight?: number, options?: { glide?: boolean }) => void
  /**
   * Brings a box on the camera plane (plane units, the camera's own scale) into
   * full view now, the same reveal as `revealCard`: the stage's answer to a
   * card, list node or levels box taking focus (5.30), since the stage itself
   * never scrolls. Clear of `coverRight` pixels as `revealCard` is; a box
   * already in full view does not move the camera.
   */
  revealBox: (box: MasterNodeTreePoint & { width: number; height: number }, coverRight?: number) => void
  /**
   * A card picked on the stage itself: its place is selected (01f), the rail
   * opens to its row without taking the keyboard, and the camera stays where
   * the hand put it. An unplaced card is selected as a definition.
   */
  selectOnStage: (partId: string) => void
  /** One place picked on the stage by the card it is drawn on; the camera stays put. */
  selectOccurrenceOnStage: (occurrencePath: string, cardKey: string) => void
  panCameraBy: (delta: MasterNodeTreePoint) => void
  resetManualPositions: () => void
  /** Clears only this project's hand-picked visible children. */
  resetChildChoices: () => void
  /**
   * The G key's reset: clears the stored offsets of the cards and list nodes
   * drawn at the press, so each returns to its layout home. What is not drawn
   * (a collapsed branch, a child behind a list node) keeps its position, and
   * the camera does not move.
   */
  resetDrawnPositions: () => void
  /** Writes the camera outright: the viewer's return to where it left. */
  restoreCamera: (camera: MasterNodeTreeCameraTarget) => void
  /** Writes the hand moves outright: leaving a focused path brings back the ones from before (01g). */
  restoreManualOffsets: (offsets: Readonly<Record<string, MasterNodeTreePoint>>) => void
  /**
   * "Show focused path" (01g): every parent from the master to the place
   * narrows to the child on the way (the others behind "+N more"), the place
   * is selected and the camera fits the path. Focusing again replaces the
   * path; the view before the first focus is kept for leaving.
   */
  focusPath: (occurrencePath: string) => void
  /**
   * Leaves the focused path. `restore` (the default) brings back exactly the
   * view and camera from before it; without it the caller is replacing the
   * view anyway (the breadcrumb).
   */
  endFocusPath: (options?: { restore?: boolean }) => void
  /**
   * The viewer's way back to the canvas as it was left (5.22): the stage's and the rail's expansion and the rail's
   * focus, on the structure as it is now. It never changes the selection.
   */
  restoreCanvas: (canvas: MasterNodeTreeCanvasReturn) => void
  /**
   * Focuses the rail and the stage on one sub-assembly occurrence, per visit
   * (spec rail-scope). A selection outside the scope is cleared; one inside is
   * kept; the stage opens fitted, the drawn graph being replaced.
   */
  scopeToOccurrence: (occurrencePath: string) => void
  selectDefinition: (partId: string) => void
  /** A place picked off the stage; `glide` for a rail pick, whose camera follow glides (01f G3B). */
  selectOccurrence: (occurrencePath: string, options?: { glide?: boolean }) => void
  /**
   * Moves the keyboard to a place's rail row, once the row is drawn: an
   * explicit "go to the tree" action (the side card's "Focus in graph")
   * counts as a pick made in the rail (01f review).
   */
  focusRailRow: (occurrencePath: string) => void
  setManualPosition: (partId: string, point: MasterNodeTreePoint) => void
  /**
   * A card's "Show in rail" (01g): the rail opens down to the place's row (the
   * drawer on a narrow window) and the row is scrolled in and pulses briefly.
   * Nothing is selected.
   */
  showInRail: (occurrencePath: string) => void
  /**
   * A rail row's "Show on canvas" (01g): the way to the place's card opens as a
   * pick would open it, the camera glides to the card and the card pulses
   * briefly. Nothing is selected.
   */
  showOnCanvas: (occurrencePath: string) => void
  setSearchQuery: (query: string) => void
  setViewport: (viewport: MasterNodeTreeViewport) => void
  toggleListOpen: (parentPartId: string) => void
  /**
   * Opens or closes one parent's "On the stage" menu outright (01f-follow):
   * the outside press, a list node drag, and 01g's "Arrange child nodes".
   * One menu at a time: opening one closes any other parent's. It is drawn
   * only for an expanded parent with children; with no list node it hangs
   * under the parent's card.
   */
  setListOpen: (parentPartId: string, open: boolean) => void
  toggleOccurrenceExpanded: (occurrencePath: string) => void
  /**
   * The stage's door onto the same expansion the rail row toggles (the blade,
   * the card's arrow keys): open the part or close it, with every rail
   * occurrence of it kept in step.
   */
  togglePartExpansion: (partId: string) => void
  /** A zoom by `factor` about a viewport point, clamped to the hand range (the wheel and pinch). */
  zoomAbout: (factor: number, about: MasterNodeTreePoint) => void
  /** The buttons: one 1.2× step about the viewport centre. */
  zoomIn: () => void
  zoomOut: () => void
}

/** What the "On the stage" menu reads of a parent's child order (01f-order). */
export interface MasterNodeTreeChildOrderView {
  /** Whether the parent has a shared custom order. */
  hasCustomOrder: (parentPartId: string) => boolean
  /** A child's place under the parent in assembly order, for the "Assembly order" sort. */
  assemblyRank: (parentPartId: string, childKey: string) => number
}

export interface MasterNodeTreeBrowseController {
  actions: MasterNodeTreeBrowseActions
  breadcrumb: MasterNodeTreeBreadcrumbModel
  camera: MasterNodeTreeCameraTarget
  childOrder: MasterNodeTreeChildOrderView
  /** The canvas as it stands, carried by a viewer's return origin (5.22). */
  canvasReturn: MasterNodeTreeCanvasReturn
  definitionsByPartId: Readonly<Record<string, MasterNodeTreeDefinition>>
  focusedOccurrencePath: string
  layout: MasterNodeTreeLayout
  model: MasterNodeTreeModel
  occurrenceRoute: MasterNodeTreeOccurrenceRouteResolution
  projection: MasterNodeTreeProjection
  railRows: readonly MasterNodeTreeRailRow[]
  responsive: {
    isNarrow: boolean
    structureDrawerOpen: boolean
  }
  revisionView: MasterNodeTreeRootRevisionView
  /** The occurrence the rail is focused on, or null for the whole tree. */
  scope: MasterNodeTreeScope | null
  search: {
    query: string
    results: readonly MasterNodeTreeSearchResult[]
  }
  selection: MasterNodeTreeSelection
  /**
   * The drawn card that holds the selection, or null while it is not drawn
   * (01f: closing a branch moves the selection, so there is no carrier).
   */
  selectedCardKey: string | null
  /**
   * The rail row to move the keyboard to: the focused row, except the place a
   * stage pick just selected, which the rail scrolls in without focusing (01f 1B).
   */
  railFocusOccurrencePath: string | null
  /** A row the keyboard is sent to by an explicit "go to the tree" action. */
  railFocusRequest: { rowKey: string; requestKey: number } | null
  /**
   * A brief pulse asked of a rail row (by place) or a card (by canvas key),
   * by "Show in rail" and "Show on canvas" (01g). A new request key asks again.
   */
  pulse: { target: 'rail' | 'card'; key: string; requestKey: number } | null
  /**
   * The focused path (01g): the place, its name, and every place on the way
   * from the master to it (the clicks that keep the focus); null while not
   * focused.
   */
  focus: {
    occurrencePath: string
    partId: string
    name: string
    pathOccurrencePaths: ReadonlySet<string>
  } | null
  /** The place `actions.selectOnStage` selects for a part, or null for a definition pick. */
  stagePickFor: (partId: string) => string | null
  /** The place a card picked on the stage selects (01f). */
  stagePlaceFor: (cardKey: string) => string | null
  /** Every sub-assembly occurrence, the head's focus menu (3c-B). */
  subAssemblies: readonly MasterNodeTreeSubAssembly[]
}
