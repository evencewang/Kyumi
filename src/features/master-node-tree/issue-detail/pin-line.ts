import type {
  ViewerPinMovementKind,
  ViewerPinMovementState,
} from '../snapshot-collaboration/use-viewer-pin-mutations'

/** Where a pin's removal stands: asked, out, refused, or done. */
export type IssuePinRemovalState =
  | { phase: 'idle'; refusal: null }
  | { phase: 'confirming'; refusal: null }
  | { phase: 'saving' | 'unresolved' | 'failed'; refusal: string | null }
  | { phase: 'removed'; refusal: null }

/**
 * What the pin line reads and does (G5b): the viewer's pin controller, or
 * the canvas's own verbs. A verb a card lacks is absent, and its row with it.
 */
export interface IssuePinFootPort {
  /** The Issue's pin is on show here. */
  pinned: boolean
  /** Whether the line shows at all; by default while pinned or just removed. */
  lineShown?: boolean
  removal: IssuePinRemovalState
  /** The viewer's movement of a pin; the canvas has none. */
  movement?: ViewerPinMovementState | null
  /** Why Remove pin (and a move) is dead, if it is. */
  actionDisabledReason: string | null
  /** Why Place Pin is dead, if it is. */
  repinDisabledReason: string | null
  /** View pin: the canvas opens the viewer at the pin. */
  viewPin?: () => void
  startMovement?: (kind: ViewerPinMovementKind) => boolean
  cancelMovement?: () => unknown
  retryMovement?: () => Promise<unknown>
  requestRemove?: () => boolean
  /**
   * The lab viewer's own Pin actions on a 3D screen (D7, 2.37, the pin wiring 5.11): Move spot and Reset head started
   * through `commands.pins.startMove` and `resetHead`. When present the menu holds these two rows only (no View pin,
   * Move marker, Move anchor or Remove pin: menu C keeps "Remove pin", Fable visual H1). Its rows only for a pin this
   * person may move (`canMove`: a reader sees no Move spot and no Pin actions); Reset head is dead while the head is at
   * its rest, as in the lab's menu C.
   */
  labActions?: {
    canMove: boolean
    headAtRest: boolean
    startMove: () => void
    resetHead: () => void
  }
  /**
   * The Issue's pin sits off this file, on a 3D screen (card 5.2b; 49 8A, PK21 A): on this revision's drawing (the lab
   * list's "On 2D" row) or on a draft's model or another drawing (the "Not pinned" fold). The line reads where
   * (`pinnedOn`), offers no Place Pin (one pin per Issue) and no other row, and holds only View pin when that view can
   * be opened here (the drawing through the head's 3D | 2D toggle; the canvas's View pin, `CanvasIssuePinLine`). On an
   * older revision's model (card 5.11b; 39 P4A, pins board 3) it reads "Pinned on rev N" and its one button is `open`
   * ("Open rev N", the revision trip), dead with its reason while it cannot go; no button where the screen cannot go.
   */
  elsewhere?: {
    pinnedOn: string
    viewPin?: () => void
    open?: { label: string; run: () => void; disabledReason: string | null }
  }
  /** False: with no pin here, the line offers no Place Pin at all (a file that takes no pin for this Issue, PK21 A). */
  placeOffered?: boolean
  /**
   * The model on show waits for its index of faces and edges, on a 3D screen (show-cad-indexing-progress design
   * Decision 4; AUTHORING C7): the viewer engine's own sentence for the pin, while the index is made or once that has
   * failed (`indexingReason` with `INDEXING_TOOLS.pin`). While set, the foot shows it in place of the pin line and of
   * every pin action: where the pin is cannot be read from a model with no index, and nothing can act on it. The
   * screen gives the sentence; the foot holds no copy of the words.
   */
  waitingReason?: string | null
  cancelRemove: () => void
  confirmRemove: () => Promise<'removed' | 'failed' | 'unresolved' | null>
  retryRemove: () => Promise<'removed' | 'failed' | 'unresolved' | null>
  repin: () => Promise<unknown> | void
}

/**
 * Whether the Issue has a pin line here: its pin is on this file, or was
 * just removed from it, unless the card says otherwise (`lineShown`). An
 * Issue never pinned here has none in the viewer. While the model on show
 * waits for its index (`waitingReason`) every opened Issue has one, which
 * says so.
 */
export function hasPinLine(controller: IssuePinFootPort) {
  // The wait for the model's index is said on the line, whatever the line would read.
  if (controller.waitingReason) return true
  if (controller.elsewhere) return true
  return controller.lineShown ?? (controller.pinned || controller.removal.phase === 'removed')
}
