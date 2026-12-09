/**
 * The 3D issue list's data (card 5.2a; D7 "The 3D issue list", 14.1, 32.2
 * R10A, R4-2A, Z1B, Z1b A, 39 R1A): the three sets 3.11b reads for one bucket,
 * put in the order `renderIssueList` draws and `commands.pins.show` steps
 * through. Framework-free.
 *
 * In each bucket: the Issues pinned on this file version; then those pinned on
 * an older revision, "Pinned on rev N", with no head here (after every
 * pinned-here tile, CC67; "Pinned on version N" on a project file, 4.12b);
 * then one fold row holding the bucket's Issues with no pin on this file;
 * then (card 5.2b; 47.4, 49 8A) the "On 2D" row below it, holding those
 * pinned on this revision's own drawing (58.9 A), its tiles reading "Pinned
 * on the drawing" with no spot and no head here.
 */
import type { IssueProjectionWire } from '@/features/_shared'
import type { IssueListData } from '@kyumi-ai/cad-engine'

import { issueTileFromIssue, olderRevisionView, pinViewFromIssue, type CadPinScope } from './pin-view'

export type CadIssueBucket = IssueListData['bucket']

/**
 * PK13 (Jimmy's): a bucket whose only Issues are unpinned. A (planned): the
 * fold alone, no empty line, so the host passes `emptyText: ''` (2.9 review).
 * B: the empty line above the fold (set this to false).
 */
export const PK13_FOLD_ALONE = true

/**
 * PK14 (Jimmy's; A needs no ruling, the lab hides its counts at zero): a fold
 * that search or filters empty hides its row. The lab's `renderIssueList`
 * draws no fold row for an empty set, so A is what it does; B ("Not pinned 0")
 * needs the renderer to draw an empty fold, a lab change, before this can be
 * set to false.
 */
export const PK14_EMPTY_FOLD_HIDES = true

/**
 * The empty lines (39 P5A): the lab's line on Open; on Closed and Archived the
 * app's line with "pinned" dropped (`ViewerIssueListContent.tsx:122`).
 */
export const EMPTY_TEXT: Record<CadIssueBucket, string> = {
  open: 'No issues yet. Press C to place a pin.',
  closed: 'No closed issues for this file.',
  archived: 'No archived issues for this file.',
}

/**
 * The Place Pin menu's filters (the lab's `filters` event, card 2.31): the
 * Issues whose heads it hides, and whether "Attached to" has a box unchecked.
 * Raised by is the menu's session filter in the app (R4-2A, CC67).
 */
export interface CadPlacePinFilters {
  filteredOutIds: readonly string[]
  attachedToActive: boolean
}

export interface CadIssueListSets {
  pinned: readonly IssueProjectionWire[]
  olderRevision: readonly IssueProjectionWire[]
  unpinned: readonly IssueProjectionWire[]
  /**
   * Card 5.2b (3.11e `on_drawing`): the Issues pinned on this revision's own drawing, the "On 2D" row; empty (or
   * absent) on a project file, where it is never read (CC32).
   */
  onDrawing?: readonly IssueProjectionWire[]
}

/** Which set a tile came from (a pinned-here tile turns the model to its pin, the others do not). */
export type CadIssueListTileSet = 'pinned' | 'olderRevision' | 'unpinned' | 'onDrawing'

export interface ComposeIssueListInput {
  bucket: CadIssueBucket
  sets: CadIssueListSets
  scope: CadPinScope
  filters?: CadPlacePinFilters | null
  foldOpen?: boolean
  /** The "On 2D" row's state (card 5.2b), kept by the host as the fold's is. */
  onDrawingOpen?: boolean
  openId?: string | null
  /**
   * Every Issue of the bucket, pinned or not, ignoring search and filters (3.11b's `bucket_counts`, 39 X1A); null
   * before the first read. The empty line shows only when it is zero (39 P5A).
   */
  bucketTotal?: number | null
  /**
   * The older tiles' word (card 4.12b; 2.9b, 3.11d, PK3 A, W18): `'version'` on a project file ("Pinned on version N",
   * its versions are counted, not revisions), `'rev'` otherwise ("Pinned on rev N"), the default.
   */
  revisionWord?: IssueListData['revisionWord']
}

export interface ComposedIssueList {
  data: IssueListData
  /**
   * The bucket has Issues but search and filters leave none to show: the app's own no-match line and Clear filters
   * go under the list (`IssueListNoMatch`, 43.1A rung 3), not the bucket's empty line.
   */
  noMatch: boolean
  /** The pinned-here tiles as shown, in order: `commands.pins.show(order)` (heads, `]` and `[`, the menu's count). */
  order: string[]
}

export function composeIssueList(input: ComposeIssueListInput): ComposedIssueList {
  const { bucket, sets, scope, filters = null } = input
  const hidden = new Set(filters?.filteredOutIds ?? [])
  // A tile in two sets is shown once, in the first (pinned here wins).
  const seen = new Set<string>()
  const once = <T extends { issueId: string }>(view: T | null): view is T => {
    if (!view || seen.has(view.issueId)) return false
    seen.add(view.issueId)
    return true
  }
  // The heads the Place Pin menu hides leave their tiles out (2.31).
  const pinned = sets.pinned.map((issue) => pinViewFromIssue(issue, scope)).filter(once)
    .filter((view) => !hidden.has(view.issueId))
  const olderRevision = sets.olderRevision.map((issue) => olderRevisionView(issue, scope)).filter(once)
  // "Attached to" is a pin-only filter: it hides the fold (38.8A) and the "On 2D" row with it (58.8 A).
  const unpinned = filters?.attachedToActive
    ? []
    : sets.unpinned.map((issue) => issueTileFromIssue(issue, scope)).filter(once)
  // The "On 2D" tiles (card 5.2b; 49 8A): no spot here, so plain tiles, and never a pin's `drawings` (its Drawing chip
  // would read against "Pinned on the drawing", the 2.41 review); they never reach `pins.show` or `pins.replace`.
  const onDrawing = filters?.attachedToActive
    ? []
    : (sets.onDrawing ?? []).map((issue) => issueTileFromIssue(issue, scope)).filter(once)
  const pinnedAny = pinned.length > 0 || olderRevision.length > 0
  const rowsAny = unpinned.length > 0 || onDrawing.length > 0
  const total = input.bucketTotal ?? null
  // 39 P5A: the line only when the bucket has no Issue at all; a bucket of unpinned Issues (or of Issues pinned on the
  // drawing) shows its rows alone (PK13 A); a bucket whose Issues search and filters hide shows the app's no-match line
  // instead.
  const emptyText = pinnedAny ? EMPTY_TEXT[bucket]
    : total !== null && total > 0 ? (PK13_FOLD_ALONE || !rowsAny ? '' : EMPTY_TEXT[bucket])
      : rowsAny && PK13_FOLD_ALONE ? '' : EMPTY_TEXT[bucket]
  const noMatch = total !== null && total > 0 && !pinnedAny && !rowsAny
  return {
    data: {
      bucket,
      pinned,
      olderRevision,
      unpinned,
      foldOpen: Boolean(input.foldOpen) && unpinned.length > 0,
      emptyText,
      openId: input.openId ?? null,
      revisionWord: input.revisionWord === 'version' ? 'version' : 'rev',
      onDrawing,
      onDrawingOpen: Boolean(input.onDrawingOpen) && onDrawing.length > 0,
    },
    order: pinned.map((view) => view.issueId),
    noMatch,
  }
}

/** Which set a tile came from: a pinned-here tile turns the model to its pin, the others do not (Z1b A, 39 R6A). */
export function tileSet(data: IssueListData, issueId: string): CadIssueListTileSet | null {
  if (data.pinned.some((view) => view.issueId === issueId)) return 'pinned'
  if (data.olderRevision.some((view) => view.issueId === issueId)) return 'olderRevision'
  if (data.unpinned.some((view) => view.issueId === issueId)) return 'unpinned'
  if (data.onDrawing?.some((view) => view.issueId === issueId)) return 'onDrawing'
  return null
}

/**
 * Card 5.2b (38 8A, 58.8 A): a search whose matches are only in the rows (none among the pinned-here or rev N tiles)
 * opens the rows that hold them, the fold and the "On 2D" row alike; a closed row would hide every match.
 */
export function rowsOpenedBySearch(data: IssueListData): { fold: boolean; onDrawing: boolean } {
  if (data.pinned.length > 0 || data.olderRevision.length > 0) return { fold: false, onDrawing: false }
  return { fold: data.unpinned.length > 0, onDrawing: (data.onDrawing?.length ?? 0) > 0 }
}
