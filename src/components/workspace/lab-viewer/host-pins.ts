// The pin wiring on the lab viewer (card 5.11; D7, 49.4, 56, 58.11 A): the host's side of the lab's pins, one per
// open viewer, made with the instance and disposed with it, as the annotations and kept measurements are.
//
// - Per viewer, subscribed right after `createViewer` (2.31: the lab's `filters` event has no replay): the Place Pin
//   menu's filters, the model's state, and the Place Pin draft (card 5.3), whose `askDiscard` is the host's (C8; the
//   spot move and GD&T ask the app's confirm, carry 7). The "Not pinned" fold closes only when the viewer opens
//   (59.1 B): its state lives here, for the viewer's life.
// - Per file version the host loads (`open`): the pins service (5.1, 5.4, 5.5, 7.2, 2.37's `saveHead`) and the 3D
//   issue list (5.2a, 5.2c). The list reads and draws at once; the service's pins go to the viewer, and the list's
//   heads order with them, only once that file's model is on screen (a `model: ready` whose bundle is that file's),
//   and the previous file's service answers for the pins still drawn until then (E2A keeps the old model while the
//   next one loads). A view of the next file (`model: viewing`, its index still being made) takes the previous
//   file's model off the screen, so that file's service and list are dropped then, and nothing answers until `ready`.
// - `services`: the contract's `services.pins`, passed to `createViewer` once, answering through the service of the
//   model on screen.

import type { IssueProjectionWire } from '@/features/_shared'
import {
  createCadPinDraft,
  type CadPinDraft,
  type CadPinDraftSession,
} from '@/features/cad-viewer-pin-draft'
import {
  createCadIssueList,
  createCadIssueListRuntime,
  createCadPinsRuntime,
  createCadPinsService,
  pinViewFromIssue,
  type CadIssueBucket,
  type CadIssueList,
  type CadIssueListQuery,
  type CadIssueListRuntime,
  type CadIssueListState,
  type CadIssueListTileSet,
  type CadPinScope,
  type CadPinsRuntime,
  type CadPinsService,
  type CadPinsServices,
  type CadPlacePinFilters,
  type DeleteQuestion,
  type RevisionStop,
  withCarriedList,
  withCarriedPins,
} from '@/features/cad-viewer-pins'
import {
  annotationViewFromWire,
  createCadAnnotationsRuntime,
  type CadAnnotationsRuntime,
} from '@/features/cad-viewer-annotations'
import {
  calloutName,
  type AnnotationView,
  type IssueListData,
  type IssueListHandlers,
  type PinView,
  type Viewer,
} from '@kyumi-ai/cad-engine'
// The engine's one wording for what waits for the index (AUTHORING C7), from the path that loads no engine code.
import { INDEXING_TOOLS, indexingReason } from '@kyumi-ai/cad-engine/indexing-reasons'

import type { CadBundleIndexingPhase } from '@/features/cad-bundle'

import type { LabViewerPinScope } from './lab-viewer-context'

type RenderIssueList = (el: HTMLElement, list: IssueListData, handlers: IssueListHandlers) => () => void

/**
 * Leaving a spot move (L9; 5.3's `move-spot` through the app's confirm, Opus visual re-review M2, CC33): the title and
 * body are the lab's L9 words, the buttons PK12's pair.
 */
export const SPOT_MOVE_DISCARD_QUESTION = {
  title: 'Discard this spot move?',
  description: 'Continue keeps the pin where you are moving it. Discard puts it back.',
  confirmLabel: 'Discard',
  cancelLabel: 'Continue',
  variant: 'destructive',
} as const satisfies DeleteQuestion

/** A write with no model's pins on screen (a pin of a file this viewer no longer shows). */
const NO_PINS_HERE = 'This pin is not on the model shown.'

/** 63.37 B: a refused fold Place Pin, in the words of the lab's other pin failures (59.7 A, "Could not move the pin: …"). */
export const placePinFailedLine = (error: unknown) =>
  `Could not place the pin: ${(error instanceof Error ? error.message.trim() : '') || String(error)}`

/** What the screen around the stage reads (`useSyncExternalStore`): a new object on every change. */
export interface HostPinsSnapshot {
  /** The file version whose list the card shows (the last one opened), or null with no server pins. */
  fileVersionId: string | null
  /**
   * The file version whose pins the viewer shows (its model on screen), or null: while the next file loads this is
   * still the previous one (E2A), so a pin line judges "Pinned on this model" by the model actually shown.
   */
  shownFileVersionId: string | null
  list: CadIssueListState | null
  draft: CadPinDraftSession | null
  /** Bumped when a pin's facts change (canMove, head at rest), for the opened Issue's Pin actions. */
  pinsVersion: number
  /**
   * Bumped when the viewer's callouts may have changed (a save or removal, another person's change pushed, a model's
   * items drawn, a Length change), so the opened Issue's "Raised from" line reads its name again (5.13).
   */
  calloutsVersion: number
}

/** The units a callout's name is written in (Settings' Length; the lab's `calloutName`). */
export type CalloutUnits = 'mm' | 'cm' | 'm' | 'in'

/** The screen's answers to what the lab and the list ask (set by the takeover, read at each call). */
export interface HostPinsHandlers {
  /** A tile opened: its Issue as the list read it, and which set it was in (a pinned-here tile also turns). */
  onOpenIssue?: (issue: IssueProjectionWire | null, set: CadIssueListTileSet, issueId: string) => void
  /** The opened Issue's "Open rev N" (5.6). */
  onOpenRevision?: (issueId: string, revision: number) => void
  /** An Issue deleted here (the tile's trash): the screen closes it and reads its own list again. */
  onIssueDeleted?: (issueId: string) => void
  /** A pin removed here (menu C): the Issue stays and moves to the fold. */
  onPinRemoved?: (issueId: string) => void
  /** A pin placed on an Issue that had none here (the fold's Place Pin): the Issue stays open, now pinned. */
  onPinPlaced?: (issueId: string) => void
  /**
   * A delete from the app's own UI (the tile's trash, the opened Issue's "…" Delete) that the server refused or never
   * answered: the confirm has closed, so the screen says why in the app's own words (5.12; as a refused Archive, DF15).
   */
  onDeleteRefused?: (issueId: string, error: unknown) => void
  /** The New issue form's own discard question (C8): true when the draft may go. */
  askDraftDiscard?: () => Promise<boolean>
  /** The New issue form's Publish, for Enter over the viewer with the draft open (2.48's `host.submitDraft`; 5.14). */
  submitDraft?: () => void
}

export interface HostPins {
  /** The contract's `services.pins` (CC69: the host's own, so the lab keeps them in memory only). */
  services: CadPinsServices
  /** Once, right after `createViewer`. */
  attach(viewer: Viewer): void
  /** The file version the host loads now: its scope, or null for none (the viewer's pins stay in memory). */
  open(scope: LabViewerPinScope | null): void
  snapshot(): HostPinsSnapshot
  subscribe(listener: () => void): () => void
  setHandlers(handlers: HostPinsHandlers): void
  /** Where the list draws (the side card's content); null takes it away. */
  mountList(el: HTMLElement | null): void
  setBucket(bucket: CadIssueBucket): void
  setQuery(query: CadIssueListQuery): void
  reloadList(): void
  /**
   * Card 5.31 (R6-2): the list's Retry after a failed read: the list and the pins of the model on show are read again
   * (a revision trip whose reads failed turns to its pin once they land).
   */
  retry(): void
  /** The Place Pin draft (5.3). */
  draft: CadPinDraft
  /** Publish landed for the form opened on `sessionId`: the pin takes the draft's place and the list reads again. */
  published(issue: IssueProjectionWire, sessionId: number): PinView | null
  /** The pin of the model on screen as the service holds it, or null. */
  pinOf(issueId: string): PinView | null
  /** The Issue behind a tile of the list on show, as last read, or null. */
  issueOf(issueId: string): IssueProjectionWire | null
  /**
   * The opened Issue's Pin actions (5.4, 2.37): the lab's own Move spot and Reset head, refused without canMove. While
   * the model waits for its index each does nothing and says the engine's sentence for "The pin" (`indexingPhase`).
   */
  startMove(issueId: string): boolean
  resetHead(issueId: string): boolean
  /**
   * The opened fold Issue's Place Pin (5.7, 39 R6A): the lab's placing armed for that Issue (`startPlace`), whose click
   * saves at once (the fold's `pindraft`, `placeOn`); Stop placing or Escape before the click leaves it as it was.
   * False when no server pins are on screen, and while the model waits for its index, when it says the engine's
   * sentence for "Place Pin".
   */
  placePin(issueId: string): boolean
  /** An older revision's Issue on the list on show: that revision and its model's file version (5.6, "Open rev N"). */
  revisionStopOf(issueId: string): RevisionStop | null
  /**
   * The revision trip's arrival (5.11b; 39 P4A): once `fileVersionId`'s model is on screen with the Issue's pin, the
   * model turns to it (`pins.open`), after the lab's own fit of the new model. Once per call; null cancels (the way
   * back turns nothing, PK9 A).
   */
  turnOnArrival(target: { issueId: string; fileVersionId: string } | null): void
  /**
   * Delete from the app's own UI (the tile's trash, the opened Issue's "…" Delete): the app's one confirm, then the
   * Issue and its pin go and the lab says "Issue deleted: {title}." (5.5, 5.12). A refusal goes to `onDeleteRefused`.
   */
  deleteIssue(issueId: string): Promise<boolean>
  /**
   * The viewer's callouts may have changed (the host's annotations and settings tell it; 5.13): the snapshot's
   * `calloutsVersion` moves, so the "Raised from" line reads the name again.
   */
  calloutsChanged(): void
  /**
   * A callout loaded in the viewer, by the name the lab's own line gives it (`commands.annotations.nameOf`, 2.47): Raise
   * issue's title with Settings' Length. Null when it is not loaded (deleted, or not on this model; R4 8B), or with no
   * viewer.
   */
  calloutName(calloutId: string): string | null
  /** Lights a loaded callout as the Annotations list does (`commands.annotations.light`, 2.46). False when it cannot. */
  lightCallout(calloutId: string): boolean
  /**
   * A callout of another file version (another revision's model, R4 12A): that version's callouts read once through
   * the annotations route, the one with this id, or null. A version whose file was deleted since answers 404: null,
   * quietly (3.11f's note). Other failures reject.
   */
  calloutOn(fileVersionId: string, calloutId: string, signal?: AbortSignal): Promise<AnnotationView | null>
  /** A callout held as data, by the same name as the viewer gives it, in Settings' Length (`calloutName`, 2.47). */
  nameOfCallout(item: AnnotationView): string | null
  dispose(): void
}

export interface HostPinsOptions {
  /** The package's `renderIssueList`. */
  render: RenderIssueList
  /** The page's confirm (`useConfirm`), read at each question; none: every question keeps the work. */
  confirm: () => ((question: DeleteQuestion) => Promise<boolean>) | null
  /** PK12 A's question for an open GD&T bar. */
  gdtQuestion: DeleteQuestion
  /**
   * A line the lab cannot say itself: a refused fold Place Pin (63.37 B) as a failure, `'error'` (red, 39 M3B and
   * 59.7). "Issue deleted: {title}." is the lab's own line (`commands.pins.deleted`, 5.12). And, with no type, the
   * engine's sentence for a press that waits for the model's index (`indexingPhase`).
   */
  onNotice: (text: string, type?: 'error') => void
  /**
   * The viewer's indexing phase for the file it is on (show-cad-indexing-progress design Decision 4; the host's indexing
   * store): while it is not `none`, a view is on screen and its index of faces and edges is not attached, so nothing
   * here acts on a pin. Move spot, Reset head and Place Pin, the list's fold Place Pin and a pinned tile's turn each say
   * the engine's sentence instead (`indexingReason`, through `onNotice`); `failed` gives the failed one. Absent: `none`.
   */
  indexingPhase?: () => CadBundleIndexingPhase
  /** The model's file name, the New issue form's About. */
  fileName: () => string
  /** The file version a loaded bundle was read for. */
  fileVersionFor: (bundleId: string) => string | null
  /** Stand-ins for the server (tests and the lab test page); the app's routes otherwise. */
  pinsRuntime?: (scope: LabViewerPinScope) => CadPinsRuntime | null | undefined
  listRuntime?: (scope: LabViewerPinScope) => CadIssueListRuntime | null | undefined
  /** Where the list reads again after another person's change waits, so a burst reads once. */
  reloadDelayMs?: number
  /**
   * Runs `run` once the lab's own fit of a model that just arrived is done (showModel fits on its next frame), and
   * returns its cancel; two animation frames by default. Tests pass their own.
   */
  afterFit?: (run: () => void) => () => void
  /** Settings' Length now, for a callout named from data (`calloutName`); 'mm' when unset (the lab's default). */
  units?: () => CalloutUnits | null | undefined
  /** Stand-in for another file version's annotations route (tests); the app's route otherwise (5.13). */
  calloutsRuntime?: (fileVersionId: string, scope: LabViewerPinScope) => Pick<CadAnnotationsRuntime, 'list'>
  report?: (error: unknown) => void
  /** A person's name by user id from the organisation's members, for M5A's line and "Undo skipped" (5.29, S13). */
  nameOf?: (userId: string) => string | null | Promise<string | null>
}

/** Two animation frames: the lab fits a new model on the frame after its `ready` (main.js showModel). */
function afterTwoFrames(run: () => void): () => void {
  if (typeof requestAnimationFrame !== 'function') {
    const timer = setTimeout(run, 32)
    return () => clearTimeout(timer)
  }
  let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(run) })
  return () => cancelAnimationFrame(frame)
}

interface Entry {
  key: string
  scope: LabViewerPinScope
  cad: CadPinScope
  service: CadPinsService
  list: CadIssueList
}

const scopeKey = (scope: LabViewerPinScope) => JSON.stringify([
  scope.fileVersionId, scope.projectId, scope.organizationId, scope.actorId, scope.canWrite, scope.partId,
  scope.releaseNodeId, scope.draftId, scope.revisionNumber, scope.issueReleaseNodeId ?? null, scope.canCreateIssue,
])

export function createHostPins(options: HostPinsOptions): HostPins {
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const listeners = new Set<() => void>()
  const releases: Array<() => void> = []
  let disposed = false
  let viewer: Viewer | null = null
  // The file version whose model is on screen (its `ready` heard), null while a model loads.
  let readyFileVersion: string | null = null
  let shown: Entry | null = null
  let pending: Entry | null = null
  let handlers: HostPinsHandlers = {}
  let listEl: HTMLElement | null = null
  let bucket: CadIssueBucket = 'open'
  let query: CadIssueListQuery = {}
  // Closed each time the viewer opens (39 R2A, 59.1 B): a new host starts closed; a file switch keeps it. The "On 2D"
  // row the same (card 5.2b).
  let foldOpen = false
  let onDrawingOpen = false
  let pinsVersion = 0
  let calloutsVersion = 0
  let reloadTimer: ReturnType<typeof setTimeout> | null = null
  // The fold's Place Pin draft the lab holds now (5.11 review fix 2, CC72): set by its `pindraft`, gone with a `dirty`
  // that leaves 'pin-draft' (Escape, Discard, Stop placing) or with a newer draft. Its save's answer commits onto the
  // lab's draft only while that draft is still this one.
  let foldDraft: object | null = null
  // The revision trip's pending turn (turnOnArrival), and the scheduled turn once the lab's fit is done.
  let arrival: { issueId: string; fileVersionId: string } | null = null
  let cancelTurn: (() => void) | null = null
  // Issues deleted from this viewer (the tile's trash, the "…" Delete, the lab's own trash), for the viewer's life as
  // the lab keeps its own (5.12a): a late app line about one of them says nothing (5.12; the lab's lines are the lab's).
  // A delete still being asked or sent is held as its answer, so a line that arrives meanwhile waits for it.
  const deletedHere = new Set<string>()
  const deletesOut = new Map<string, Promise<boolean>>()
  const trackDelete = (issueId: string, run: Promise<boolean>): Promise<boolean> => {
    const answer = run.then((deleted) => {
      if (deleted) deletedHere.add(issueId)
      return deleted
    })
    const settled = answer.catch(() => false)
    deletesOut.set(issueId, settled)
    void settled.then(() => { if (deletesOut.get(issueId) === settled) deletesOut.delete(issueId) })
    return answer
  }
  /** Deleted here, or its delete still out and then answered yes; waits only while one is out. */
  const deletedMeanwhile = async (issueId: string): Promise<boolean> => {
    if (deletedHere.has(issueId)) return true
    const out = deletesOut.get(issueId)
    return out ? out : false
  }

  // The Place Pin menu's filters, heard once for the viewer's life (2.31, the 2.31 review: no replay).
  let filters: CadPlacePinFilters | null = null
  const filterListeners = new Set<() => void>()
  const filtersStore = {
    current: () => filters,
    subscribe(listener: () => void) {
      filterListeners.add(listener)
      return () => { filterListeners.delete(listener) }
    },
  }

  const newest = () => pending ?? shown

  let snapshot: HostPinsSnapshot = {
    fileVersionId: null, shownFileVersionId: null, list: null, draft: null, pinsVersion, calloutsVersion,
  }
  const notify = () => {
    if (disposed) return
    const entry = newest()
    snapshot = {
      fileVersionId: entry?.scope.fileVersionId ?? null,
      shownFileVersionId: shown?.scope.fileVersionId ?? null,
      list: entry?.list.state() ?? null,
      draft: draft.session(),
      pinsVersion,
      calloutsVersion,
    }
    for (const listener of [...listeners]) {
      try { listener() } catch (error) { report(error) }
    }
  }

  const ask = (question: DeleteQuestion): Promise<boolean> => {
    const confirm = options.confirm()
    if (!confirm) return Promise.resolve(false)
    return confirm(question)
  }

  /** Whether the model on screen waits for its index, and whether that index failed; null when nothing waits. */
  const indexWaits = (): { failed: boolean } | null => {
    const phase = options.indexingPhase?.() ?? 'none'
    return phase === 'none' ? null : { failed: phase === 'failed' }
  }
  /** Says a line in the viewer, as the refusals are said. */
  const say = (text: string) => {
    try { options.onNotice(text) } catch (error) { report(error) }
  }

  const draft = createCadPinDraft({
    canCreate: () => newest()?.scope.canCreateIssue ?? newest()?.scope.canWrite ?? false,
    fileVersionId: () => (shown ?? newest())?.scope.fileVersionId ?? '',
    fileName: options.fileName,
    toPinView: (issue) => {
      const entry = shown ?? newest()
      return entry ? pinViewFromIssue(issue, entry.cad) : null
    },
    // The form's own question (C8); with no form shown nothing is typed, so the draft may go.
    askDiscardQuestion: () => handlers.askDraftDiscard?.() ?? Promise.resolve(true),
    // Enter over the viewer runs the form's own Publish (5.14); with no form shown there is nothing to publish.
    submitForm: () => handlers.submitDraft?.(),
    askSpotMoveDiscard: () => ask(SPOT_MOVE_DISCARD_QUESTION),
    askGdtDiscard: () => ask(options.gdtQuestion),
    report,
  })
  releases.push(draft.subscribe(notify))

  const reloadList = (delay = 0) => {
    if (disposed) return
    if (reloadTimer !== null) clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      reloadTimer = null
      newest()?.list.reload().catch((error: unknown) => { if (!disposed) report(error) })
    }, delay)
  }

  // Card 5.31 (R6-1): another person's pins newly drawn here, whose tiles the list still has to show among the pinned
  // ones. Judged once the list has no read out or waiting (the event's own read may bring them), then read once more.
  const arrivals = new Set<string>()
  const checkArrivals = () => {
    const list = newest()?.list
    if (disposed || !list || !arrivals.size || reloadTimer !== null || list.state().loading) return
    const state = list.state()
    const missing = [...arrivals].some((issueId) => state.setOf(issueId) !== 'pinned')
    arrivals.clear()
    if (missing) reloadList()
  }

  const handler = <K extends keyof HostPinsHandlers>(name: K, run: (fn: NonNullable<HostPinsHandlers[K]>) => void) => {
    const fn = handlers[name]
    if (!fn) return
    try { run(fn as NonNullable<HostPinsHandlers[K]>) } catch (error) { report(error) }
  }

  // Titles of the pins handed to the viewer, so a pin taken away by the host closes its own menu C (2.38 carry).
  const titles = new Map<string, string>()
  const closePinMenu = (issueId: string) => {
    const title = titles.get(issueId)
    titles.delete(issueId)
    const root = viewer?.slots.sideCardBody.closest('.kcv')
    // Looked up by attribute inside this viewer's own root (an id lookup may find another viewer's menu first).
    const menu = root?.querySelector<HTMLElement>('[id="selection-context-menu"]')
    if (!viewer || !title || !menu || menu.hidden || menu.getAttribute('aria-label') !== title) return
    // Menu C only (its "Open issue" row): the lab's own Escape closes its open menu first (18.2B).
    if (!menu.querySelector('[data-action="open-issue"]')) return
    try { viewer.commands.escape() } catch (error) { report(error) }
  }

  /**
   * The viewer as the service sees it: its pushes pass through, a removal closing that pin's menu C first. After a
   * `replace` or an `upsert` the list on screen draws its tiles again, so each names its spot as the viewer re-finds it
   * now (`targetOf`, card 4.12b; a late load, a ready model, another person's move).
   */
  const serviceViewer = (target: Viewer): Pick<Viewer, 'on' | 'commands'> => {
    const pins = target.commands.pins
    const redraw = () => {
      try { shown?.list.redraw() } catch (error) { report(error) }
    }
    // 5.12: the lab's own delete path, its menu C closed first as for a removal.
    return {
      on: target.on.bind(target) as Viewer['on'],
      commands: {
        ...target.commands,
        pins: {
          ...pins,
          replace: (views: PinView[]) => {
            titles.clear()
            for (const view of views) titles.set(view.issueId, view.title)
            pins.replace(views)
            redraw()
          },
          upsert: (view: PinView) => {
            titles.set(view.issueId, view.title)
            pins.upsert(view)
            redraw()
          },
          remove: (issueId: string) => {
            closePinMenu(issueId)
            pins.remove(issueId)
          },
          deleted: (issueId: string, options?: { title?: string }) => {
            closePinMenu(issueId)
            pins.deleted(issueId, options)
          },
        },
      },
    }
  }

  const make = (scope: LabViewerPinScope): Entry => {
    const cad: CadPinScope = {
      fileVersionId: scope.fileVersionId,
      revisionNumber: scope.revisionNumber,
      actorId: scope.actorId,
      canWrite: scope.canWrite,
      canWriteIssues: scope.canCreateIssue ?? scope.canWrite,
    }
    const pinsRuntimeOf = (at: LabViewerPinScope) => options.pinsRuntime?.(at) ?? createCadPinsRuntime({
      projectId: at.projectId,
      fileVersionId: at.fileVersionId,
      partId: at.partId,
      releaseNodeId: at.releaseNodeId,
      draftId: at.draftId,
      userId: at.actorId,
      organizationId: at.organizationId,
      ...(at.transport ? { transport: at.transport } : {}),
    })
    const listRuntimeOf = (at: LabViewerPinScope) => options.listRuntime?.(at) ?? createCadIssueListRuntime({
      projectId: at.projectId,
      fileVersionId: at.fileVersionId,
      partId: at.partId,
      releaseNodeId: at.releaseNodeId,
      draftId: at.draftId,
      ...(at.transport ? { transport: at.transport } : {}),
    })
    // A revision trip's carried Issue belongs to another revision node (R189; 5.11b review fix 1): this model's pins
    // and pinned set also read it there, merged by id.
    const carried = scope.issueReleaseNodeId && scope.partId && scope.issueReleaseNodeId !== scope.releaseNodeId
      ? { ...scope, releaseNodeId: scope.issueReleaseNodeId, draftId: null, issueReleaseNodeId: null }
      : null
    const runtime = carried ? withCarriedPins(pinsRuntimeOf(scope), pinsRuntimeOf(carried)) : pinsRuntimeOf(scope)
    const listRuntime = carried ? withCarriedList(listRuntimeOf(scope), listRuntimeOf(carried)) : listRuntimeOf(scope)
    const service = createCadPinsService({
      scope: cad,
      projectId: scope.projectId,
      partId: scope.partId,
      runtime,
      confirm: ask,
      canDelete: () => !disposed && (newest()?.scope.canCreateIssue ?? newest()?.scope.canWrite ?? false),
      // A list whose model still loads deletes through the viewer on screen: the lab still says the line (5.12).
      viewerForDelete: () => (viewer && !disposed ? serviceViewer(viewer) : null),
      // Deleted here or by someone else (S14): the tile goes at once, then the list reads again.
      onIssueDeleted: (issueId) => {
        try { newest()?.list.drop(issueId) } catch (error) { report(error) }
        reloadList()
        handler('onIssueDeleted', (fn) => fn(issueId))
      },
      onPinRemoved: (issueId) => {
        reloadList()
        handler('onPinRemoved', (fn) => fn(issueId))
      },
      // Another person's change (or this person's in another tab): the list reads again, once per burst.
      onIssueChanged: () => reloadList(options.reloadDelayMs ?? 150),
      // After a gap in the stream the tiles' order may have moved too: read once (5.11 review fix 4).
      onReconcile: () => reloadList(),
      // Another person's new pin drawn here (5.31, R6-1): its tile comes with it among the pinned ones, whatever the
      // event's own read did (it failed, or answered first; an Issue raised first sits in the fold until then).
      onPinArrived: (issueId) => {
        arrivals.add(issueId)
        checkArrivals()
      },
      onPinsChanged: () => {
        pinsVersion += 1
        notify()
        // A load keeps each pin, then pushes them all: the turn waits until the push is done.
        if (arrival) queueMicrotask(turnIfArrived)
      },
      report,
      ...(options.nameOf ? { nameOf: options.nameOf } : {}),
    })
    const list: CadIssueList = createCadIssueList({
      runtime: listRuntime,
      scope: cad,
      render: options.render,
      onOpenIssue: (issueId, set) => handler('onOpenIssue', (fn) => fn(list.issueOf(issueId), set, issueId)),
      onDelete: (issueId) => { void deleteIssueOf(entry, issueId) },
      canDelete: () => !disposed && (newest()?.scope.canCreateIssue ?? newest()?.scope.canWrite ?? false),
      onOpenRevision: (issueId, revision) => handler('onOpenRevision', (fn) => fn(issueId, revision)),
      onChange: () => {
        if (newest() !== entry) return
        notify()
        checkArrivals()
      },
      filters: filtersStore,
      foldOpen,
      onFoldChange: (open) => { if (newest() === entry) foldOpen = open },
      // The "On 2D" row (5.2b; 3.11e): a revision's file only, never a project file (CC32). The lab viewer shows only
      // models, so this is always a 3D list.
      onDrawing: Boolean(scope.partId && scope.releaseNodeId),
      onDrawingOpen,
      onOnDrawingChange: (open) => { if (newest() === entry) onDrawingOpen = open },
      bucket,
      query,
      // A project file (no part and revision, read on the file alone, 3.11d) counts versions (4.12b, PK3 A).
      revisionWord: scope.partId && scope.releaseNodeId ? 'rev' : 'version',
      // While the model waits for its index, the fold's Place Pin and a pinned tile's turn say so (design Decision 4).
      ...(options.indexingPhase ? { indexingPhase: options.indexingPhase } : {}),
      onNotice: say,
      report,
    })
    const entry: Entry = { key: scopeKey(scope), scope, cad, service, list }
    return entry
  }

  const drop = (entry: Entry | null) => {
    if (!entry) return
    try { entry.list.dispose() } catch (error) { report(error) }
    try { entry.service.dispose() } catch (error) { report(error) }
  }

  /** The pending file's model is on screen: its service takes the viewer's pins, its list the heads' order. */
  const promote = () => {
    if (!pending || !viewer) return
    drop(shown)
    shown = pending
    pending = null
    shown.service.attach(serviceViewer(viewer))
    shown.list.attach(viewer)
    notify()
    turnIfArrived()
  }

  /**
   * The revision trip's turn (5.11b): the arrival's model on screen and its pin pushed to the viewer, then the turn
   * once the lab's fit of the new model is done. The host cancels it on the way back (a Back before rev N was ready
   * turns nothing on rev M, PK9 A).
   */
  function turnIfArrived() {
    const want = arrival
    if (!want || disposed || !viewer || !shown) return
    // Deleted in this viewer (5.12): no late load or push ever turns to it; the arrival ends.
    if (deletedHere.has(want.issueId)) {
      arrival = null
      return
    }
    if (shown.scope.fileVersionId !== want.fileVersionId || readyFileVersion !== want.fileVersionId) return
    if (!shown.service.pinOf(want.issueId)) {
      // The model is on screen and its pins have answered without the Issue's (removed or moved meanwhile): the
      // arrival ends, so a pin placed there later never turns the model (5.11b review fix 5).
      if (shown.service.loaded()) arrival = null
      return
    }
    arrival = null
    cancelTurn?.()
    const entry = shown
    const turnAfterFit = options.afterFit ?? afterTwoFrames
    cancelTurn = turnAfterFit(() => {
      cancelTurn = null
      // Still that model, still that pin: the person may have gone back meanwhile.
      if (disposed || shown !== entry || deletedHere.has(want.issueId) || !entry.service.pinOf(want.issueId)) return
      command((commands) => commands.pins.open(want.issueId))
    })
  }

  /**
   * The fold's Place Pin (39 R6A; 5.7's save): the placing click for an existing Issue saves at once, with no form;
   * the pin takes the draft's place with the lab's "Pin saved" line (CC66: the armed line stays until then). When that
   * draft went while the save was out (Escape, Stop placing) or a New issue draft took its place, the saved pin is
   * drawn with `upsert` and the lab's draft is left alone (5.11 review fix 2, CC72). A refusal takes the draft away
   * (only while it is still that one) and says "Could not place the pin: {error}" in red (63.37 B). An Issue deleted
   * from this viewer while the save was out (or whose delete is still out and then lands) gets neither: the lab has
   * ended its placing, and the line says "Issue deleted" (5.12, the 5.12a review's app half 3).
   */
  const placeOn = async (issueId: string, spot: Parameters<CadPinsService['placeOn']>[1], draftToken: object) => {
    // No server pins on screen (a screen with its own stand-ins, the lab test page): the draft is the screen's.
    const entry = shown
    if (!entry) return
    const ownDraft = () => {
      if (foldDraft !== draftToken) return false
      foldDraft = null
      return true
    }
    /** Deleted meanwhile: its draft (if still this one) goes quietly and nothing else is said or drawn. */
    const goneQuietly = () => {
      if (ownDraft()) command((commands) => commands.pins.cancelDraft())
    }
    try {
      const view = await entry.service.placeOn(issueId, spot)
      if (disposed || shown !== entry) return
      if (deletedHere.has(issueId)) {
        goneQuietly()
        return
      }
      titles.set(view.issueId, view.title)
      if (ownDraft()) command((commands) => commands.pins.commitDraft(view))
      else command((commands) => commands.pins.upsert(view))
      reloadList()
      handler('onPinPlaced', (fn) => fn(issueId))
    } catch (error) {
      if (disposed || shown !== entry) return
      // Deleted here, or its delete still being asked or sent: the refusal waits for that answer (5.12).
      if (deletedHere.has(issueId) || (deletesOut.has(issueId) && await deletedMeanwhile(issueId))) {
        if (!disposed && shown === entry) goneQuietly()
        return
      }
      // The same checks again after that wait.
      if (disposed || shown !== entry) return
      // Said on the line, and logged as the lab logs its own refused pin saves (not reported as an uncaught error).
      console.error(error)
      if (ownDraft()) command((commands) => commands.pins.cancelDraft())
      try { options.onNotice(placePinFailedLine(error), 'error') } catch (reason) { report(reason) }
    }
  }

  /**
   * The tile's trash and the opened Issue's "…" Delete, through the service of the list on show (5.5, 5.12): a refusal
   * the person made (not a dropped service's cancel) goes to the screen's `onDeleteRefused`, and is reported.
   */
  const deleteIssueOf = async (entry: Entry | null, issueId: string) => {
    if (!entry) return false
    try {
      return await trackDelete(issueId, entry.service.deleteIssue(issueId))
    } catch (error) {
      if (disposed) return false
      report(error)
      if (entry === shown || entry === pending) handler('onDeleteRefused', (fn) => fn(issueId, error))
      return false
    }
  }

  /** The service of the model on screen, for a write the viewer makes. */
  const onScreen = (): CadPinsService => {
    if (!shown || disposed) throw new Error(NO_PINS_HERE)
    return shown.service
  }
  const services: CadPinsServices = {
    move: async (issueId, spot, version) => onScreen().services.move(issueId, spot, version),
    saveDrawings: async (issueId, change, version) => onScreen().services.saveDrawings(issueId, change, version),
    saveHead: async (issueId, head, version) => onScreen().services.saveHead(issueId, head, version),
    removePin: async (issueId) => onScreen().services.removePin(issueId),
    // The lab's own trash says its line itself; the Issue counts as deleted here too.
    requestDelete: (issueId) => trackDelete(issueId, (async () => onScreen().services.requestDelete(issueId))()),
  }

  const command = (run: (commands: Viewer['commands']) => void) => {
    if (!viewer || disposed) return false
    try {
      run(viewer.commands)
      return true
    } catch (error) {
      report(error)
      return false
    }
  }

  return {
    services,
    draft,
    attach(next) {
      if (disposed || viewer) return
      viewer = next
      const guard = (subscribe: () => () => void) => {
        try { releases.push(subscribe()) } catch (error) { report(error) }
      }
      guard(() => next.on('filters', (event) => {
        filters = { filteredOutIds: [...event.filteredOutIds], attachedToActive: Boolean(event.attachedToActive) }
        for (const listener of [...filterListeners]) {
          try { listener() } catch (error) { report(error) }
        }
      }))
      guard(() => next.on('model', (event) => {
        if (event.state === 'ready') {
          readyFileVersion = event.bundleId ? options.fileVersionFor(event.bundleId) : null
          if (pending && readyFileVersion === pending.scope.fileVersionId) promote()
          else turnIfArrived()
        } else if (event.state === 'loading' || event.state === 'preparing') {
          readyFileVersion = null
          // A turn waiting for the fit of the model that is now being replaced goes with it.
          cancelTurn?.()
          cancelTurn = null
        } else if (event.state === 'viewing') {
          // A view of another file is on screen (open-cad-view-before-index design Decision 3): the previous file's
          // model is gone, so its pins service and list leave with it and nothing of that file shows or acts while the
          // new one is indexed. The new file's entry is promoted at its `ready`, as after any load. A view of the shown
          // file itself keeps its entry: the engine keeps nothing pushed until `ready`.
          const viewed = event.bundleId ? options.fileVersionFor(event.bundleId) : null
          if (viewed && shown && shown.scope.fileVersionId !== viewed) {
            drop(shown)
            shown = null
            notify()
          }
        }
      }))
      // The fold's Place Pin (a draft for an existing Issue): saved at once. The New issue drafts are the draft
      // controller's (5.3).
      guard(() => next.on('pindraft', (event) => {
        if (!(newest()?.scope.canCreateIssue ?? newest()?.scope.canWrite ?? false)) {
          command((commands) => commands.pins.stopPlace())
          return
        }
        if (!event.issueId) {
          foldDraft = null
          return
        }
        const token = {}
        foldDraft = token
        void placeOn(event.issueId, event.draft, token)
      }))
      guard(() => next.on('dirty', (event) => { if (event.kind !== 'pin-draft') foldDraft = null }))
      draft.attach(next)
    },
    open(scope) {
      if (disposed) return
      if (!(scope?.canCreateIssue ?? scope?.canWrite ?? false)) draft.cancel()
      if (!scope) {
        drop(pending)
        pending = null
        if (shown) {
          drop(shown)
          shown = null
          command((commands) => commands.pins.replace([]))
        }
        notify()
        return
      }
      const key = scopeKey(scope)
      if (newest()?.key === key) return
      drop(pending)
      pending = null
      shown?.list.unmount()
      const entry = make(scope)
      pending = entry
      if (listEl) entry.list.mount(listEl)
      entry.list.reload().catch((error: unknown) => { if (!disposed) report(error) })
      entry.service.load().catch((error: unknown) => { if (!disposed) report(error) })
      if (viewer && readyFileVersion === scope.fileVersionId) promote()
      notify()
    },
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setHandlers(next) { handlers = next },
    mountList(el) {
      if (listEl === el) return
      const entry = newest()
      if (listEl) entry?.list.unmount()
      listEl = el
      if (el) entry?.list.mount(el)
    },
    setBucket(next) {
      if (next === bucket) return
      bucket = next
      newest()?.list.setBucket(next).catch((error: unknown) => { if (!disposed) report(error) })
    },
    setQuery(next) {
      const same = (next.titleQuery ?? '') === (query.titleQuery ?? '')
        && (next.kinds ?? []).join() === (query.kinds ?? []).join()
        && (next.severities ?? []).join() === (query.severities ?? []).join()
      if (same) return
      query = { ...next }
      newest()?.list.setQuery(query).catch((error: unknown) => { if (!disposed) report(error) })
    },
    reloadList: () => reloadList(),
    retry() {
      if (disposed) return
      reloadList()
      const entry = shown ?? newest()
      entry?.service.load().catch((error: unknown) => { if (!disposed) report(error) })
    },
    published(issue, sessionId) {
      // The answer is kept in the service first, so the opened Issue's pin line has it before the echo (review note).
      const entry = shown ?? newest()
      entry?.service.adopt(issue)
      const view = draft.published(issue, sessionId)
      reloadList()
      return view
    },
    pinOf: (issueId) => shown?.service.pinOf(issueId) ?? null,
    issueOf: (issueId) => newest()?.list.issueOf(issueId) ?? null,
    startMove(issueId) {
      const waits = indexWaits()
      if (waits) {
        say(indexingReason(INDEXING_TOOLS.pin, waits))
        return false
      }
      if (!shown?.service.pinOf(issueId)?.canMove) return false
      return command((commands) => commands.pins.startMove(issueId))
    },
    resetHead(issueId) {
      const waits = indexWaits()
      if (waits) {
        say(indexingReason(INDEXING_TOOLS.pin, waits))
        return false
      }
      if (!shown?.service.pinOf(issueId)?.canMove) return false
      return command((commands) => commands.pins.resetHead(issueId))
    },
    placePin(issueId) {
      const waits = indexWaits()
      if (waits) {
        say(indexingReason(INDEXING_TOOLS.placePin, waits))
        return false
      }
      if (!shown) return false
      return command((commands) => commands.pins.startPlace({ issueId }))
    },
    revisionStopOf: (issueId) => newest()?.list.revisionStopOf(issueId) ?? null,
    turnOnArrival(target) {
      if (disposed) return
      cancelTurn?.()
      cancelTurn = null
      arrival = target ? { ...target } : null
      if (arrival) queueMicrotask(turnIfArrived)
    },
    deleteIssue: (issueId) => deleteIssueOf(newest(), issueId),
    calloutsChanged() {
      if (disposed) return
      calloutsVersion += 1
      notify()
    },
    calloutName(calloutId) {
      if (!viewer || disposed) return null
      try {
        const name = viewer.commands.annotations.nameOf(calloutId)
        return typeof name === 'string' && name.trim() ? name : null
      } catch (error) {
        report(error)
        return null
      }
    },
    lightCallout(calloutId) {
      if (!viewer || disposed) return false
      return command((commands) => commands.annotations.light(calloutId))
    },
    async calloutOn(fileVersionId, calloutId, signal) {
      const scope = newest()?.scope
      if (!scope || disposed) return null
      const runtime = options.calloutsRuntime?.(fileVersionId, scope) ?? createCadAnnotationsRuntime({
        projectId: scope.projectId,
        fileVersionId,
        userId: scope.actorId,
        organizationId: scope.organizationId,
        ...(scope.transport ? { transport: scope.transport } : {}),
      })
      try {
        const wires = await runtime.list({ ...(signal ? { signal } : {}) })
        const wire = wires.find((candidate) => candidate.id === calloutId)
        return wire ? annotationViewFromWire(wire) : null
      } catch (error) {
        // The revision's file was deleted since (the route answers 404): no line, and nothing to report (3.11f).
        if (error && typeof error === 'object' && (error as { status?: unknown }).status === 404) return null
        throw error
      }
    },
    nameOfCallout(item) {
      try {
        const name = calloutName(item, { units: options.units?.() ?? 'mm' })
        return typeof name === 'string' && name.trim() ? name : null
      } catch (error) {
        report(error)
        return null
      }
    },
    dispose() {
      if (disposed) return
      if (reloadTimer !== null) clearTimeout(reloadTimer)
      reloadTimer = null
      cancelTurn?.()
      cancelTurn = null
      arrival = null
      drop(pending)
      drop(shown)
      pending = null
      shown = null
      disposed = true
      for (const release of releases.splice(0)) {
        try { release() } catch (error) { report(error) }
      }
      draft.dispose()
      viewer = null
      listeners.clear()
      filterListeners.clear()
      titles.clear()
      deletedHere.clear()
      deletesOut.clear()
    },
  }
}
