import type { PinView } from '@kyumi-ai/cad-engine'

import type { IssueProjectionWire } from '@/features/_shared'
import {
  openRevisionLabel,
  pinnedOnRevisionWords,
  pinRowOf,
  type CadIssueListState,
  type RevisionStop,
} from '@/features/cad-viewer-pins'

import { pinElsewhereLine } from '../snapshot-collaboration/lib/pin-elsewhere'
import type { IssuePinFootPort } from './pin-line'

/**
 * The opened Issue's pin line on a 3D screen with the lab viewer's list (D7; cards 5.4, 5.7, 5.6 wired by 5.11 and
 * 5.11b, 5.2b). Where the Issue's pin is decides the one line it reads, never two:
 * - on this model: "Pinned on this model" with the lab's own Pin actions (Move spot, Reset head; 2.37);
 * - on an older revision's model: "Pinned on rev N" with "Open rev N", the revision trip (39 P4A, pins board 3);
 * - off this model (5.2b; 49 8A, PK21 A): on this revision's drawing ("On 2D", "Pinned on the drawing", View pin) or,
 *   from the fold, on a draft's model or another drawing ("Pinned on the draft model", "Pinned on the drawing"), with
 *   no Place Pin;
 * - nowhere (the "Not pinned" fold with no pin at all, or a pin just removed in menu C): "No pin on this file" with
 *   Place Pin, which arms the lab's placing for that Issue; its click saves at once (39 R6A, pins board 5).
 * Until the list of the model on screen has read, nothing is known and the app's own line stands.
 */
export type LabPinLine =
  | { kind: 'here'; pin: PinView | null }
  | { kind: 'older'; stop: RevisionStop }
  | { kind: 'offModel'; set: 'onDrawing' | 'unpinned'; pinnedOn: string }
  | { kind: 'none' }

/** What the line reads from the host's pins (the host pins of the lab viewer, `host-pins.ts`). */
export interface LabPinLineHost {
  pinOf(issueId: string): PinView | null
  startMove(issueId: string): boolean
  resetHead(issueId: string): boolean
  placePin(issueId: string): boolean
}

export function labPinLine(input: {
  host: LabPinLineHost
  issueId: string
  /** The list as last read, and the file version it is for. */
  list: CadIssueListState | null
  listFileVersionId: string | null
  /** The file version whose pins the viewer shows. */
  shownFileVersionId: string | null
  /** Its pin was removed here (menu C's Remove pin): the Issue stays open with no pin on this file (47.5). */
  removedHere: boolean
  /** The opened Issue as the card holds it, when the list's own read of it is missing. */
  selected?: IssueProjectionWire | null
}): LabPinLine | null {
  const pin = input.host.pinOf(input.issueId)
  if (pin) return { kind: 'here', pin }
  if (input.removedHere) return { kind: 'none' }
  const { list } = input
  // Card 5.31 (R6-2): the list's read failed (a revision trip on a loaded API), so it cannot say. The Issue as the card
  // holds it still can: a pin on the model on screen keeps its "Pinned on this model" line, never no line at all.
  if (list?.failed && !list.read && input.selected && input.shownFileVersionId
    && input.listFileVersionId === input.shownFileVersionId
    && pinRowOf(input.selected)?.file_version_id === input.shownFileVersionId) return { kind: 'here', pin: null }
  // Only the list of the model on screen says where the pin is: while the next file loads, its list is not yet it.
  if (!list?.read || !input.listFileVersionId || input.listFileVersionId !== input.shownFileVersionId) return null
  const set = list.setOf(input.issueId)
  if (set === 'pinned') return { kind: 'here', pin: null }
  if (set === 'olderRevision') {
    const stop = list.revisionStopOf(input.issueId)
    return stop ? { kind: 'older', stop } : null
  }
  if (set === 'onDrawing' || set === 'unpinned') {
    // The set and the Issue's pin fields from the same read (5.2b review fix 1).
    const read = list.issueOf(input.issueId) ?? input.selected ?? null
    const pinnedOn = read ? pinElsewhereLine(set, read) : null
    if (pinnedOn) return { kind: 'offModel', set, pinnedOn }
    return set === 'unpinned' ? { kind: 'none' } : null
  }
  return null
}

/**
 * The pin foot's port on 3D: the app's own controller (`base`: removal, reasons) with the lab's line over it. The
 * lab's Pin actions stand in for the app's rows on every 3D line (no Move marker, Move anchor or Remove pin; Fable
 * visual H1).
 */
export function labPinFootPort<Port extends IssuePinFootPort>(base: Port, line: LabPinLine | null, input: {
  host: LabPinLineHost
  issueId: string
  /** Why Place Pin is dead (the Issue closed or archived, no write access), or null. */
  placeDisabledReason: string | null
  /**
   * False when this file takes no pin for the Issue at all (5.11b review fix 1, PK21 A): an Issue of another revision
   * (a trip's carried Issue on rev N) reads "No pin on this file" with no Place Pin. True by default.
   */
  placeOffered?: boolean
  /** View pin for a pin off this model, when that view opens here (5.2b: the drawing through the head's toggle). */
  viewOffModelPin?: () => void
  /** "Open rev N": the host's trip, or absent where it cannot go (with `openRevisionDisabledReason`). */
  openRevision?: (stop: RevisionStop) => void
  openRevisionDisabledReason?: (stop: RevisionStop) => string | null
}): Port {
  const { host, issueId } = input
  const pin = line?.kind === 'here' ? line.pin : null
  const labActions: NonNullable<IssuePinFootPort['labActions']> = {
    canMove: Boolean(pin?.canMove),
    headAtRest: !pin?.headOffset3d,
    startMove: () => { host.startMove(issueId) },
    resetHead: () => { host.resetHead(issueId) },
  }
  if (!line) return { ...base, labActions }
  if (line.kind === 'here') return { ...base, pinned: true, labActions }
  if (line.kind === 'none') {
    if (input.placeOffered === false) return { ...base, pinned: false, lineShown: true, labActions, placeOffered: false }
    return {
      ...base,
      pinned: false,
      lineShown: true,
      labActions,
      repinDisabledReason: input.placeDisabledReason,
      repin: () => { if (!input.placeDisabledReason) host.placePin(issueId) },
    }
  }
  if (line.kind === 'offModel') {
    return {
      ...base,
      pinned: false,
      labActions,
      elsewhere: { pinnedOn: line.pinnedOn, ...(input.viewOffModelPin ? { viewPin: input.viewOffModelPin } : {}) },
    }
  }
  const { stop } = line
  const open = input.openRevision
  const disabledReason = input.openRevisionDisabledReason?.(stop) ?? null
  return {
    ...base,
    pinned: false,
    labActions,
    elsewhere: {
      pinnedOn: pinnedOnRevisionWords(stop.revision, stop.word),
      // A screen with no way to load another revision (no route) says where the pin is, with no button.
      ...(open ? {
        open: {
          label: openRevisionLabel(stop.revision, stop.word),
          run: () => { if (!disabledReason) open(stop) },
          disabledReason,
        },
      } : {}),
    },
  }
}
