/**
 * The app's pins service for the lab viewer (card 5.1; D7, R4-1A, 31.7A,
 * 31.8A, 39 M5A). It owns the shown file's pins on the server side of the
 * contract:
 *
 * - load: every Issue pinned on this file version, per bucket, pushed with
 *   `commands.pins.replace` (with each pin's `canMove`), and pushed again after
 *   every `model: ready`, since a new model starts with no pins (2.20 review);
 * - live: `issue.changed.v1` on the app's event stream refetches one Issue by
 *   its `thread_id` and `upsert`s or `remove`s its pin (31.7A, CC23); a gap
 *   or a resync reloads them all;
 * - move: `services.pins.move` saves a new spot with the expected version; a
 *   refusal because another person moved the pin first refetches it and
 *   rejects with a `Stale` carrying their name, for M5A's yellow line. A
 *   person moving a pin while another person's move arrives is told through
 *   `commands.pins.stale`.
 *
 * The host always passes this service's `services.pins` (CC69), so the lab
 * keeps the pins in memory only. No React here: the host's hook creates it
 * with the viewer and disposes it with the viewer.
 */
import type { DomainEventEnvelopeV1, IssueProjectionWire } from '@/features/_shared'
import type { Drawings, PinSpot, PinView, Stale, StrokeChange, Viewer, ViewerServices } from '@kyumi-ai/cad-engine'

import {
  issueWireSeverity,
  pinViewFromIssue,
  sameSpot,
  spotWire,
  type CadPinScope,
} from './lib/pin-view'

export type CadPinBucket = 'open' | 'closed' | 'archived'
type WireSeverity = NonNullable<ReturnType<typeof issueWireSeverity>>

/** The server calls the service makes; the app's live one is `createCadPinsRuntime`. */
export interface CadPinsRuntime {
  /** One page of the Issues pinned on the file version in one bucket (3.11b's `pin_scope=pinned`). */
  readPinned(input: {
    bucket: CadPinBucket
    cursor: string | null
    signal: AbortSignal
  }): Promise<{ threads: IssueProjectionWire[]; next_cursor: string | null }>
  /** One Issue (`GET /issues/{id}`). */
  /** `attachmentLimit` (1 to 100; 1 when absent): the delete question counts the Issue's images (CC98). */
  readIssue(input: { issueId: string; signal: AbortSignal; attachmentLimit?: number }): Promise<IssueProjectionWire>
  /** `PUT /issues/{id}/pin` on this file version. */
  putPin(input: {
    issueId: string
    position: Record<string, unknown>
    severity: WireSeverity
    expectedVersion: string
    operationId: string
    signal: AbortSignal
  }): Promise<IssueProjectionWire>
  /** `DELETE /issues/{id}`: the whole Issue goes, its pin, replies, tasks and images with it (card 5.5, 25 R9B). */
  deleteIssue?(input: { issueId: string; operationId: string; signal: AbortSignal }): Promise<void>
  /** `DELETE /issues/{id}/pin`: the Issue's pin goes, the Issue stays (card 5.4, 47.5 PK15). */
  deletePin(input: { issueId: string; expectedVersion: string; operationId: string; signal: AbortSignal }): Promise<IssueProjectionWire>
  /** The project's events; `onReconcile` after a gap, a resync or a fresh connection. Returns the unsubscribe. */
  subscribe(handlers: {
    onEvent: (event: DomainEventEnvelopeV1) => void
    onReconcile: () => void
  }): () => void
}

export interface CadPinsServiceOptions {
  scope: CadPinScope
  /** Events of other projects on the organisation stream are ignored. */
  projectId: string
  /**
   * The part whose file this is (5.11 review fix 4): an Issue event of another part (the payload's `part_id`) reads
   * nothing here, neither the host's list nor a pin. Without it every event of the project counts.
   */
  partId?: string | null
  runtime: CadPinsRuntime
  /**
   * The app's page-wide confirm (`useConfirm`, R4-3A): one confirm style on the screen for the tile's trash and the
   * issue's "…" Delete. Without it (or without the runtime's delete) a delete is refused and the Issue stays.
   */
  confirm?: (question: DeleteQuestion) => Promise<boolean>
  /** Live issue-write permission; checked again after the confirmation and its asynchronous read. */
  canDelete?: () => boolean
  /**
   * The viewer to tell of a delete made before `attach` (5.12): the list of a file whose model still loads can delete
   * an Issue while the previous model stays on screen (E2A), and the lab still says "Issue deleted: {title}.". Only
   * `commands.pins.deleted` goes to it; the pins are pushed only once attached.
   */
  viewerForDelete?: () => Pick<Viewer, 'commands'> | null
  /** An Issue was deleted here: the host reads its list again (5.5). */
  onIssueDeleted?: (issueId: string) => void
  /** An Issue's pin was removed and the Issue stays (it moves to the fold): the host reads its list again (5.4). */
  onPinRemoved?: (issueId: string) => void
  /**
   * An Issue of this project changed, as the stream says (5.2a note 3, the pin wiring 5.11): the host reads its list
   * again, so its tiles keep the server's order (58.7). This tab's own writes too; their pins are not read again.
   */
  onIssueChanged?: (issueId: string) => void
  /** The stream came back after a gap, a resync or a fresh connection: the pins are read again, and so is the list. */
  onReconcile?: () => void
  /**
   * Card 5.31 (R6-1): another person's pin drawn here for the first time, from the stream, once the service's own read
   * of it has landed. The host's list reads again if it does not hold that Issue: the list's read on the event may have
   * gone out, failed or answered before the pin (after a Back, on a loaded API), and a head must never show without its
   * tile.
   */
  onPinArrived?: (issueId: string) => void
  /** The pins as the service holds them changed (a load, an answer kept, a live refresh, a removal). */
  onPinsChanged?: () => void
  mintOperationId?: () => string
  /** Where a failure nobody awaits is reported (a live refetch, a throwing viewer command). */
  report?: (error: unknown) => void
  /**
   * A person's name by user id from the organisation's members (5.29, S13): M5A's line and "Undo skipped" name the
   * mover though they never posted on the Issue. A string or null once the members are read, a promise while the read
   * is out: the line never waits for it (S17); it says "Someone" and M5A's line is renamed when the name comes.
   */
  nameOf?: (userId: string) => string | null | Promise<string | null>
}

/**
 * The contract's `services.pins`, with both optional members the app brings: 2.32's `removePin` (menu C's "Remove pin"
 * removes the Issue's pin and keeps the Issue, 47.5 PK15) and 2.37's `saveHead` (a head drag, Reset head and Reset all
 * heads saved on the pin's version).
 */
export type CadPinsServices = ViewerServices['pins']
  & Required<Pick<ViewerServices['pins'], 'removePin' | 'saveHead'>>

/** The app's confirm, as `useConfirm` takes it. */
export interface DeleteQuestion {
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: 'destructive'
  /**
   * Card 5.31 (R5-6): what the question names, read while it is open (the app's confirm holds its lines and keeps its
   * button dead until the answer); null when the thing is gone, which closes the question.
   */
  load?: () => Promise<{ description?: string } | null>
  /** The line when `load` fails, with a Retry. */
  loadError?: string
}

/** Delete's words that need no read (R4-3A, 32.1 R9A): the question opens with them at once (5.31). */
const DELETE_ISSUE_WORDS = {
  title: 'Delete this issue?',
  confirmLabel: 'Delete issue',
  cancelLabel: 'Cancel',
  variant: 'destructive',
} as const satisfies DeleteQuestion

/** 5.31 (R5-6): the question's read failed; the words of Settings' member removal, the app's other confirm that reads. */
export const DELETE_READ_FAILED = 'Couldn’t check what goes with this issue. Try again.'

/**
 * Delete's question (R4-3A, 32.1 R9A; D7 "Delete"): the app's own words (`IssueDeleteConfirm.tsx`), "Delete this
 * issue?", the replies, tasks and images that go with it (D7, CC98) and "This can’t be undone.", Cancel and Delete
 * issue.
 */
export function deleteQuestion(issue: Pick<IssueProjectionWire, 'message_count' | 'task_counts' | 'attachments'>): DeleteQuestion {
  const replies = issue.message_count ?? 0
  const tasks = (issue.task_counts?.open ?? 0) + (issue.task_counts?.completed ?? 0) + (issue.task_counts?.scrapped ?? 0)
  const images = issue.attachments?.length ?? 0
  const parts = [
    replies ? `${replies} ${replies === 1 ? 'reply' : 'replies'}` : null,
    tasks ? `${tasks} ${tasks === 1 ? 'task' : 'tasks'}` : null,
    images ? `${images} ${images === 1 ? 'image' : 'images'}` : null,
  ].filter((part): part is string => Boolean(part))
  const listed = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]
  const single = parts.length === 1 && (replies || tasks || images) === 1
  const goes = listed ? `Its ${listed} ${single ? 'goes' : 'go'} with it. ` : ''
  return { ...DELETE_ISSUE_WORDS, description: `${goes}This can’t be undone.` }
}

export interface CadPinsService {
  /** The contract's `services.pins`, passed to `createViewer` (CC69: the host's own, so pins stay in memory). */
  services: CadPinsServices
  /**
   * Delete from the app's own UI (the host list's tile trash, the issue's "…" Delete): the same confirm, then the
   * Issue and its pin go, and the line says so. Resolves true when deleted.
   */
  deleteIssue(issueId: string): Promise<boolean>
  /**
   * Binds the viewer once, right after `createViewer`: every subscription the
   * service needs is made here, at creation, and released by `dispose` (2.31:
   * a late subscriber hears no replay). Starts the live events.
   */
  attach(viewer: Pick<Viewer, 'on' | 'commands'>): void
  /** Reads every pinned Issue on the file again and pushes them with `replace`. */
  load(): Promise<void>
  /** The pins as the viewer was last given them, in load order. */
  pins(): PinView[]
  /** One pin as the service holds it (its version and head offset included), or null. */
  pinOf(issueId: string): PinView | null
  /** A load has answered (its pins are the file's as read), for a host waiting on one pin (5.11b review fix 5). */
  loaded(): boolean
  /**
   * A write answered outside the service (5.3's Publish through the app's publication): its pin is kept as the answer
   * says, so `pinOf` has it before the stream's echo (5.11 review note). Returns the pin, or null with none here.
   * Nothing is drawn: the caller hands the pin to the viewer.
   */
  adopt(issue: IssueProjectionWire): PinView | null
  /**
   * The fold's Place Pin (39 R6A, card 5.7's save, pulled into the pin wiring so the fold's button is not a dead
   * end): the click's spot saved at once as the Issue's pin on this file, on the Issue's version as the server holds
   * it now (read first: the list's copy may be older). Resolves with the pin for `commitDraft`; the answer is kept.
   */
  placeOn(issueId: string, spot: PinSpot & { savedCut?: unknown; cameraState?: unknown }): Promise<PinView>
  dispose(): void
}

const BUCKETS: readonly CadPinBucket[] = ['open', 'closed', 'archived']
/** How many of this service's own write ids are remembered, to know their echo on the stream. */
const OWN_OPERATIONS = 64
/** How many versions of a pin's spot are kept to judge a refused move. */
const SPOT_HISTORY = 8
/** The kinds 3.11c reports for a pin write (CC23). */
const PIN_KINDS = new Set(['pin_placed', 'pin_moved', 'pin_drawings', 'pin_removed'])
/** The kinds that change where a pin is: the last person to do one is named by M5A's line. */
const SPOT_KINDS = new Set(['pin_placed', 'pin_moved'])
/**
 * The name M5A's line uses when the stream did not say who moved the pin.
 * PK3 provisional: no ruling or lab words cover an unknown mover.
 */
export const UNKNOWN_MOVER = 'Someone' // PK3 provisional

/** M5A's words (39 M5A; the lab's `staleLine`, viewer-surface.js). */
export const staleLine = (byName: string) => `${byName} moved this pin first. Move it again if you need to.`

/** The lab's line for an undo of a pin another person changed since (2.51; the lab's own words). */
export const undoSkippedLine = (byName: string) => `Undo skipped: ${byName} changed this pin since.`

/** How long M5A's "Someone" line waits for its name to be said in place (the lab's line shows for 4 s). */
const UNNAMED_LINE_MS = 6000

function staleError(byName: string): Stale {
  return Object.assign(new Error(staleLine(byName)), { byName })
}

const NO_DRAWINGS: Drawings = { v: 1, strokes: [] }

/** A pin's drawings as its row keeps them (`{v: 1, strokes}`), or none. */
function drawingsOf(issue: IssueProjectionWire): Drawings {
  const rows = (issue.annotations ?? []).filter((row) => row.shape === 'pin_3d')
  const geometry = rows.find((row) => row.file_version_id === issue.pinned_file_version_id)?.geometry ?? rows[0]?.geometry
  const drawings = geometry && typeof geometry === 'object' ? (geometry as { drawings?: unknown }).drawings : null
  if (!drawings || typeof drawings !== 'object' || !Array.isArray((drawings as Drawings).strokes)) return NO_DRAWINGS
  return drawings as Drawings
}

/** One stroke change applied, by stroke id: an added stroke replaces one with its id or goes last; a removal drops it. */
export function withChange(drawings: Drawings, change: StrokeChange): Drawings {
  if ('add' in change) {
    const strokes = drawings.strokes.filter((stroke) => stroke.id !== change.add.id)
    return { v: 1, strokes: [...strokes, change.add] }
  }
  return { v: 1, strokes: drawings.strokes.filter((stroke) => stroke.id !== change.remove) }
}

/** The app's own line for a pin removal that did not land (pin-words.ts), or the server's served words. */
const PIN_REMOVE_FAILED = 'Couldn’t remove the pin. Try again.'
const SERVED = new Set(['pin_invalid', 'thread_archived', 'thread_action_forbidden', 'resource_not_found', 'permission_denied'])
function removeLine(error: unknown): string {
  const code = codeOf(error)
  const message = error instanceof Error ? error.message.trim() : ''
  return code && SERVED.has(code) && message ? message : PIN_REMOVE_FAILED
}

function codeOf(error: unknown): string | null {
  return error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : null
}

/**
 * The pin command's version refusals: `thread_stale` (the Issue changed since
 * the version sent) and the severity check (`thread_conflict`,
 * `pin_severity_mismatch`), both answered by a fresh read.
 */
export function isPinVersionRefusal(error: unknown): boolean {
  const code = codeOf(error)
  if (code === 'thread_stale') return true
  if (code !== 'thread_conflict') return false
  const details = (error as { details?: unknown }).details
  return Boolean(details && typeof details === 'object'
    && (details as { reason?: unknown }).reason === 'pin_severity_mismatch')
}

/**
 * The Issue is gone, or no longer the caller's to read: the API's 404 `resource_not_found`, which its policy check sends
 * as `RESOURCE_NOT_FOUND` (5.12: a read of an Issue deleted meanwhile is gone, never a failure to report).
 */
function isGone(error: unknown): boolean {
  return codeOf(error)?.toLowerCase() === 'resource_not_found'
}

function eventThreadId(event: DomainEventEnvelopeV1): string | null {
  if (typeof event.payload.thread_id === 'string') return event.payload.thread_id
  return event.aggregate_type === 'thread' ? event.aggregate_id : null
}

/** Two head offsets the same (null: at rest). */
function sameHead(left: PinView['headOffset3d'], right: PinView['headOffset3d']): boolean {
  if (!left || !right) return !left && !right
  return left.x === right.x && left.y === right.y && left.z === right.z
}

/** Two pins drawn the same, whatever their versions (5.29: a resend whose fresh read carries someone else's change). */
function sameDrawn(left: PinView, right: PinView): boolean {
  return JSON.stringify({ ...left, version: '' }) === JSON.stringify({ ...right, version: '' })
}

function personName(issue: IssueProjectionWire, userId: string): string | null {
  const participant = issue.participants.find((entry) => entry.user_id === userId && entry.name?.trim())
  if (participant?.name) return participant.name.trim()
  if ((issue.created_by ?? issue.author?.id) === userId) {
    const author = (issue.author_display_name ?? issue.author?.full_name ?? '').trim()
    if (author) return author
  }
  return null
}

export function createCadPinsService(options: CadPinsServiceOptions): CadPinsService {
  const { scope, projectId, runtime } = options
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const mintId = options.mintOperationId ?? (() => crypto.randomUUID())
  /**
   * The ids of this service's own writes: the stream's echo of one of them (the `operation_id` of the command) is
   * this tab's own save, whose answer is already kept. It is never read again and upserted, so a later write queued
   * in the viewer is never undone by it (D2 "Versions"; the 2.37 review: the own tab knows its own head save).
   */
  const ownOperations = new Set<string>()
  const mint = () => {
    const id = mintId()
    ownOperations.add(id)
    while (ownOperations.size > OWN_OPERATIONS) ownOperations.delete(ownOperations.values().next().value!)
    return id
  }
  const lifetime = new AbortController()
  const releases: Array<() => void> = []
  /** Issues with a pin on this file version, by id, as last read. */
  const issues = new Map<string, IssueProjectionWire>()
  /** Their pins, in load order (a new pin goes last). */
  const views = new Map<string, PinView>()
  /**
   * Each pin's recent spots by Issue version: a refused move compares the pin
   * as it stands with the one the person moved from (the version the lab sent).
   */
  const spotsByVersion = new Map<string, Map<string, PinView>>()
  /** Who last moved or placed each pin's spot, from the stream (for M5A's name after a refused move). */
  const lastMover = new Map<string, string>()
  /** Who last moved each pin's head (a head drag or Reset head), for M5A's name after a refused head save. */
  const lastHeadMover = new Map<string, string>()
  /** The newest read per Issue: an older answer arriving later is dropped. */
  const readSeq = new Map<string, number>()
  let loadSeq = 0
  /**
   * The fresher answer wins (5.1c). One clock orders the reads and the changes: each Issue's held pin is stamped with
   * when it changed outside a load (a live read by when it started, a write's answer or a removal by when it came). A
   * load that lands keeps an Issue changed after it started as it is held; a read that started before the newest
   * landed load applies nothing, since that load read the Issue later. A refused save's re-read is stamped by when it
   * started too.
   */
  let clock = 0
  const changedAt = new Map<string, number>()
  /** When the newest load that landed started (5.1c): a live read older than it is older than the pins it pushed. */
  let landedLoadAt = 0
  /**
   * Issues whose delete the lab has asked for and the app has not answered:
   * their pin stays with the lab until the answer, so the lab can say
   * "Pin deleted: {title}." (4.8b review); a removal heard meanwhile waits.
   */
  const deleting = new Map<string, { removed: boolean }>()
  /**
   * Issues deleted through this service (the tile's trash, the "…" Delete, the lab's own trash): a delete is final, so a
   * late answer, read or load about one is never kept or drawn again (5.12, as the lab keeps its own since 5.12a).
   */
  const deletedHere = new Set<string>()
  let viewer: Pick<Viewer, 'on' | 'commands'> | null = null
  let openId: string | null = null
  let movingSpot = false
  let loadedOnce = false
  /**
   * The viewer and this person's writes (5.29, S11 and S18). When a pin was drawn while one of this person's writes on it
   * was out (a read of the pin as it stood before, a load's push), the viewer may show an older pin than the write's
   * answer; so may a resend, whose answer carries another person's change. That answer is then owed to the viewer.
   */
  const drawnAt = new Map<string, number>()
  let pushedAt = 0
  /** When this person's latest write on each pin went out (a move, a head save, a stroke). */
  const writtenAt = new Map<string, number>()
  const owed = new Set<string>()
  /** Versions a write of this person's was answered on (5.29): a read still giving one is older than that answer. */
  const superseded = new Map<string, Set<string>>()
  /**
   * M5A's line or "Undo skipped" said with "Someone" while the mover's name was unknown: renamed in place once it is
   * known (S17; CC184 through 2.67's `renameUndoSkipped`, 5.32).
   */
  let unnamed: {
    issueId: string
    movers: Map<string, string>
    /** The Issue's version the refusal read: an event whose read gives it is the mover's own. */
    version: string | null
    seen: boolean
    /** The line seen is "Undo skipped", not M5A's. */
    undo: boolean
    name: string | null
    release: () => void
  } | null = null

  const alive = () => !lifetime.signal.aborted
  const changed = () => {
    if (!alive()) return
    try { options.onPinsChanged?.() } catch (error) { report(error) }
  }

  /** A viewer command; a throwing viewer is reported and never breaks the service. */
  const command = (run: (commands: Viewer['commands']) => void) => {
    if (!viewer || !alive()) return
    try { run(viewer.commands) } catch (error) { report(error) }
  }

  /** `at`: when this state was read or answered (now when absent); a load's own pins are not stamped (5.1c). */
  const keep = (issue: IssueProjectionWire, at: number | 'load' = ++clock): PinView | null => {
    const view = pinViewFromIssue(issue, scope)
    // Deleted here: the answer is handed back as it is (the lab says nothing of it), never kept.
    if (deletedHere.has(issue.id)) return view
    if (at !== 'load') changedAt.set(issue.id, at)
    if (view) {
      issues.set(issue.id, issue)
      views.set(issue.id, view)
      const spots = spotsByVersion.get(issue.id) ?? new Map<string, PinView>()
      spots.delete(view.version)
      spots.set(view.version, view)
      while (spots.size > SPOT_HISTORY) spots.delete(spots.keys().next().value!)
      spotsByVersion.set(issue.id, spots)
    } else {
      issues.delete(issue.id)
      views.delete(issue.id)
    }
    changed()
    return view
  }

  const push = () => {
    pushedAt = ++clock
    command((commands) => commands.pins.replace([...views.values()]))
  }

  /** One of this person's writes on the pin goes out; returns when. */
  const writing = (issueId: string) => {
    const at = ++clock
    writtenAt.set(issueId, at)
    return at
  }

  /**
   * A write of this person's answered on `sentOn` (5.29). Its answer is kept, and any read still giving `sentOn` is
   * older. `owe`: the viewer lacks what the answer carries (a resend over another person's change, S11). So does it when
   * the pin was drawn or pushed while the write was out (S18). The answer is drawn at once, unless another write of this
   * person's on the pin has gone out by then (the lab sends a queued one a few promise turns after this answer): that
   * write's answer draws it, so the lab's queued change is never drawn over.
   */
  const answered = (answer: IssueProjectionWire, sentOn: string, began: number, owe = false): PinView | null => {
    if (!alive()) return pinViewFromIssue(answer, scope)
    const issueId = answer.id
    const older = superseded.get(issueId) ?? new Set<string>()
    if (sentOn !== answer.updated_at) older.add(sentOn)
    while (older.size > SPOT_HISTORY) older.delete(older.values().next().value!)
    superseded.set(issueId, older)
    const view = keep(answer)
    if (owe || (drawnAt.get(issueId) ?? 0) > began || pushedAt > began) owed.add(issueId)
    if (owed.has(issueId)) {
      setTimeout(() => {
        if (!alive() || !owed.has(issueId) || (writtenAt.get(issueId) ?? 0) > began) return
        owed.delete(issueId)
        const now = views.get(issueId)
        if (!now || deletedHere.has(issueId)) return
        drawnAt.set(issueId, ++clock)
        command((commands) => commands.pins.upsert(now))
      }, 0)
    }
    return view
  }

  const load = async () => {
    const seq = ++loadSeq
    const started = ++clock
    const signal = lifetime.signal
    const pages = await Promise.all(BUCKETS.map(async (bucket) => {
      const threads: IssueProjectionWire[] = []
      let cursor: string | null = null
      do {
        const page = await runtime.readPinned({ bucket, cursor, signal })
        threads.push(...page.threads)
        cursor = page.next_cursor
      } while (cursor && !signal.aborted)
      return threads
    }))
    if (!alive() || seq !== loadSeq) return
    landedLoadAt = started
    // An Issue changed here since this load started keeps its held pin, or stays without one (5.1c): the load's copy
    // is older. Load order otherwise; a held pin the load did not return goes last.
    const newer = (issueId: string) => (changedAt.get(issueId) ?? 0) > started
    const held = new Map([...views].filter(([issueId]) => newer(issueId)))
    const heldIssues = new Map([...issues].filter(([issueId]) => held.has(issueId)))
    issues.clear()
    views.clear()
    const restore = (issueId: string) => {
      const view = held.get(issueId)
      if (!view) return
      issues.set(issueId, heldIssues.get(issueId)!)
      views.set(issueId, view)
      held.delete(issueId)
    }
    for (const issue of pages.flat()) {
      if (newer(issue.id)) restore(issue.id)
      else keep(issue, 'load')
    }
    for (const issueId of [...held.keys()]) restore(issueId)
    loadedOnce = true
    push()
    changed()
  }

  const reload = () => { load().catch((error: unknown) => { if (alive()) report(error) }) }

  /** One Issue as the server holds it now, or null when it is gone; nothing is kept or drawn. */
  const readFresh = async (issueId: string): Promise<IssueProjectionWire | null> => {
    try {
      return await runtime.readIssue({ issueId, signal: lifetime.signal })
    } catch (error) {
      if (!isGone(error)) throw error
      return null
    }
  }

  /**
   * A fresh read applied: its pin kept and upserted, or removed when it has none here any more. Any read of the same
   * Issue still out is older than this one and is dropped.
   */
  const apply = (issueId: string, issue: IssueProjectionWire | null, at = ++clock) => {
    readSeq.set(issueId, (readSeq.get(issueId) ?? 0) + 1)
    if (!alive() || deletedHere.has(issueId) || at < landedLoadAt) return
    const had = views.has(issueId)
    const view = issue ? keep(issue, at) : null
    if (!issue) {
      changedAt.set(issueId, at)
      issues.delete(issueId)
      views.delete(issueId)
      if (had) changed()
    }
    const asked = deleting.get(issueId)
    // Drawn now as the service holds it: nothing is owed any more, and a write still out owes its answer (5.29).
    if (view || (had && !asked)) {
      drawnAt.set(issueId, ++clock)
      owed.delete(issueId)
    }
    if (view) command((commands) => commands.pins.upsert(view))
    else if (asked) asked.removed = had || asked.removed
    else if (had) command((commands) => commands.pins.remove(issueId))
  }

  /** One Issue read again; its pin upserted, or removed when it has none here any more. */
  const refresh = async (
    issueId: string,
    /** Runs on the fresh read before the viewer is told (a move in progress ends first). */
    beforeApply?: (issue: IssueProjectionWire | null) => void,
  ): Promise<IssueProjectionWire | null> => {
    const seq = (readSeq.get(issueId) ?? 0) + 1
    readSeq.set(issueId, seq)
    const started = ++clock
    const issue = await readFresh(issueId)
    if (!alive() || readSeq.get(issueId) !== seq) return issue
    // The event is still heard (who moved it; a move under way ends with M5A's line) ...
    beforeApply?.(issue)
    // ... but a read giving a version one of this person's writes was answered on is older than that answer, which is
    // held (and drawn, or owed to the viewer): nothing to draw and nothing to read again (5.29, S11) ...
    if (issue && superseded.get(issueId)?.has(issue.updated_at)) return issue
    // ... and it never draws an older pin over this person's own write or Remove pin that answered after it started
    // (D2 "Versions"; 5.1c): the Issue is read once more instead, so a later change by someone else still arrives.
    // `apply` skips a read older than the newest landed load.
    if (started >= landedLoadAt && started < (changedAt.get(issueId) ?? 0)) {
      void refresh(issueId).catch((error: unknown) => { if (alive()) report(error) })
      return issue
    }
    apply(issueId, issue, started)
    return issue
  }

  /**
   * The Issue is deleted: kept no more, and never again (`deletedHere`); the host reads its list again. One already
   * gone when asked counts too (someone else deleted it): its tile goes, and an opened Issue closes.
   */
  const forget = (issueId: string) => {
    deletedHere.add(issueId)
    const had = views.has(issueId)
    issues.delete(issueId)
    views.delete(issueId)
    spotsByVersion.delete(issueId)
    if (had) changed()
    if (alive()) {
      try { options.onIssueDeleted?.(issueId) } catch (error) { report(error) }
    }
  }

  /** The confirm, then `DELETE /issues/{id}`; true when the Issue is gone (one already gone counts). */
  const confirmAndDelete = async (issueId: string): Promise<{ deleted: boolean; title: string }> => {
    if (!alive() || options.canDelete?.() === false) return { deleted: false, title: '' }
    const signal = lifetime.signal
    const deleteIssue = runtime.deleteIssue?.bind(runtime)
    if (!options.confirm || !deleteIssue) return { deleted: false, title: '' }
    // Card 5.31 (R5-6): the question opens at once and reads inside (its Delete dead until the answer), so a slow read
    // never leaves the person with nothing on screen, and an Escape meanwhile closes it. The read is with its images
    // (100, the route's most), so the question names what goes (CC98). One already gone closes the question and counts
    // as deleted.
    let issue: IssueProjectionWire | null = issues.get(issueId) ?? null
    let gone = false
    const read = () => runtime.readIssue({ issueId, signal, attachmentLimit: 100 }).then((answer) => {
      issue = answer
      return answer
    }, (error: unknown) => {
      if (!isGone(error)) throw error
      gone = true
      return null
    })
    const held = issue
    let asked = false
    const yes = await options.confirm({
      ...DELETE_ISSUE_WORDS,
      // A confirm that does not read (a stand-in page's own) says what the held copy knows.
      ...(held ? { description: deleteQuestion(held).description } : {}),
      load: async () => {
        asked = true
        const answer = await read()
        return answer ? { description: deleteQuestion(answer).description } : null
      },
      loadError: DELETE_READ_FAILED,
    })
    // The question's read found it gone (the question closed itself): it counts as deleted, as before (5.12).
    if (gone) {
      forget(issueId)
      return { deleted: true, title: '' }
    }
    // A confirm that never read (a stand-in page's own): the Issue is read after the yes, as before 5.31. Gone by
    // then, it was deleted while the question was open: it counts as deleted, named as it was asked about.
    if (yes && !asked) {
      await read()
      if (gone) {
        forget(issueId)
        return { deleted: true, title: (held?.title ?? '').trim() }
      }
    }
    const title = ((issue as IssueProjectionWire | null)?.title ?? '').trim()
    if (!yes || !alive() || options.canDelete?.() === false) return { deleted: false, title }
    try {
      await deleteIssue({ issueId, operationId: mint(), signal })
    } catch (error) {
      if (!isGone(error)) throw error
    }
    forget(issueId)
    return { deleted: true, title }
  }

  /**
   * The lab's own list trash (R4-3A): the app's confirm, then the delete; the lab takes the pin away itself on a yes,
   * with its line. While the question is open, a removal heard on the stream waits (4.8b review).
   */
  const requestDelete: ViewerServices['pins']['requestDelete'] = async (issueId) => {
    const asked = { removed: false }
    deleting.set(issueId, asked)
    try {
      const { deleted } = await confirmAndDelete(issueId)
      if (deleted) {
        issues.delete(issueId)
        views.delete(issueId)
      } else if (asked.removed && alive()) {
        // Kept by the person, but gone from the server meanwhile (someone else deleted it).
        command((commands) => commands.pins.remove(issueId))
      }
      return deleted
    } finally {
      if (deleting.get(issueId) === asked) deleting.delete(issueId)
    }
  }

  /**
   * The app's own delete landed (5.12; 63.36 A, 59.2 A, 58.10 A): the lab runs its own delete path through
   * `commands.pins.deleted`, so its line says "Issue deleted: {title}." (L15, 39 M2A) and the Issue stays deleted in
   * that viewer (late answers and pushes about it say and draw nothing). The title always goes along: a fold or "Pinned
   * on rev N" tile has no pin to name it, and a quiet removal may have reached the lab first. An Issue gone before the
   * confirm has no title here ('') and the lab names it by its pin, or says nothing without one. A command that throws
   * is reported.
   */
  const sayDeleted = (issueId: string, title: string) => {
    if (!alive()) return
    const target = viewer ?? options.viewerForDelete?.() ?? null
    if (!target) return
    try { target.commands.pins.deleted(issueId, { title }) } catch (error) { report(error) }
  }

  /**
   * Delete from the app's own UI (the tile's trash, the opened Issue's "…" Delete): the app's confirm, then the Issue
   * goes, and the lab takes its pin away with its own line (5.12). Never for Archive: an archived Issue can be restored.
   */
  const deleteIssue = async (issueId: string): Promise<boolean> => {
    const asked = { removed: false }
    deleting.set(issueId, asked)
    try {
      const { deleted, title } = await confirmAndDelete(issueId)
      if (deleted) {
        sayDeleted(issueId, title)
      } else if (asked.removed && alive()) {
        // Kept by the person, but gone from the server meanwhile (someone else deleted it): quietly.
        command((commands) => commands.pins.remove(issueId))
      }
      return deleted
    } finally {
      if (deleting.get(issueId) === asked) deleting.delete(issueId)
    }
  }

  /**
   * Drawings on a pin (card 7.2; 28.2A, R3-11A, CC25): one stroke added or removed at a time, saved as the pin's whole
   * `drawings` through `PUT /issues/{id}/pin` with the version held (a drawings-only write keeps everything else,
   * D7's carry rule). A version refusal reads the pin again, applies the same stroke change to its drawings, merged by
   * stroke id, and sends once more; the server never merges. A second refusal, or any other, rejects (the lab's "Not
   * saved" with Retry, 39 M6A). Everyone who sees the Issue gets the strokes (`pin_drawings`, 5.1's live refresh).
   */
  const saveDrawings: ViewerServices['pins']['saveDrawings'] = async (issueId, change, expectedVersion) => {
    const signal = lifetime.signal
    const began = writing(issueId)
    // The pin as the viewer held it when the stroke went (5.29b): a resend over another person's change owes the answer.
    const before = spotsByVersion.get(issueId)?.get(expectedVersion) ?? null
    const current = issues.get(issueId) ?? await runtime.readIssue({ issueId, signal })
    const put = (issue: IssueProjectionWire, version: string) => {
      const severity = issueWireSeverity(issue)
      if (!severity) throw new Error('Choose the issue severity before placing a pin.')
      return runtime.putPin({
        issueId,
        position: { drawings: withChange(drawingsOf(issue), change) },
        severity,
        expectedVersion: version,
        operationId: mint(),
        signal,
      })
    }
    let answer: IssueProjectionWire
    let sentOn = expectedVersion
    let owe = false
    try {
      answer = await put(current, expectedVersion)
    } catch (error) {
      if (!isPinVersionRefusal(error)) throw error
      // Refetch, merge by stroke id, resend once (CC25). The fresh pin is not drawn: the viewer holds the stroke
      // being saved, which an upsert of the server's drawings would take away (D2 "Versions").
      const asked = ++clock
      const fresh = await readFresh(issueId)
      if (!fresh || !pinViewFromIssue(fresh, scope)) {
        apply(issueId, fresh, asked)
        throw error
      }
      // Another person's change the viewer may not show (their spot, head or strokes; a version never seen counts): the
      // answer, with the merged strokes, is drawn once the lab's queued strokes have gone (5.29b, the review's P4).
      const now = pinViewFromIssue(fresh, scope)
      owe = !before || !now || !sameDrawn(before, now)
      try {
        sentOn = fresh.updated_at
        answer = await put(fresh, fresh.updated_at)
      } catch (again) {
        // Refused again: the pin as it stands goes to the viewer, so its Retry sends on the fresh version (D2).
        if (isPinVersionRefusal(again)) await refresh(issueId).catch((reason: unknown) => { if (alive()) report(reason) })
        throw again
      }
    }
    const view = answered(answer, sentOn, began, owe)
    if (!view) throw new Error('Couldn’t place the pin. Try again.')
    return view
  }

  /**
   * A head drag, Reset head or Reset all heads (card 2.37, 5.4's gap; the pin wiring 5.11): `PUT /issues/{id}/pin` with
   * only `headOffset3d` on the version the viewer holds (a marker-only write keeps the spot, anchor, cut, camera and
   * drawings, D7's carry rule). The answer's version is kept here and returned for the viewer; it is upserted only when
   * the viewer may lack it (D2 "Versions"; 5.29, `answered`). A version refusal reads the pin again: when neither its
   * spot nor its head moved since the version the viewer held (a comment, a title or the severity moved the Issue's
   * version), the head goes once more on the fresh version, as CC80 does for a move; otherwise the pin as it stands is
   * drawn and the save refuses with a `Stale` naming the last mover (39 M5A), so the viewer puts the head back with M5A's
   * line. Heads save only here, never from the viewer's `pinmoved` or `pinheadsreset` events (2.37 review).
   */
  const saveHead: CadPinsServices['saveHead'] = async (issueId, headOffset3d, expectedVersion) => {
    const signal = lifetime.signal
    const began = writing(issueId)
    const before = spotsByVersion.get(issueId)?.get(expectedVersion) ?? null
    const current = issues.get(issueId) ?? await runtime.readIssue({ issueId, signal })
    const put = (issue: IssueProjectionWire, version: string) => {
      const severity = issueWireSeverity(issue)
      if (!severity) throw new Error('Choose the issue severity before placing a pin.')
      return runtime.putPin({
        issueId,
        position: { headOffset3d },
        severity,
        expectedVersion: version,
        operationId: mint(),
        signal,
      })
    }
    let answer: IssueProjectionWire
    let sentOn = expectedVersion
    // A resend over another person's change the viewer does not show (their drawings, the title): its answer is drawn.
    let owe = false
    try {
      answer = await put(current, expectedVersion)
    } catch (error) {
      if (!isPinVersionRefusal(error)) throw error
      const asked = ++clock
      const fresh = await readFresh(issueId)
      if (!fresh) {
        apply(issueId, null, asked)
        throw error
      }
      const now = pinViewFromIssue(fresh, scope)
      if (before && now && now.canMove && sameSpot(before, now) && sameHead(before.headOffset3d, now.headOffset3d)) {
        keep(fresh, asked)
        owe = !sameDrawn(before, now)
        sentOn = fresh.updated_at
        answer = await put(fresh, fresh.updated_at)
      } else {
        apply(issueId, fresh, asked)
        // The head moved: the line names who moved it; otherwise whoever moved the spot.
        const headMoved = !before || !now || !sameHead(before.headOffset3d, now.headOffset3d)
        throw staleError(moverName(issueId, fresh, headMoved && lastHeadMover.has(issueId) ? lastHeadMover : lastMover))
      }
    }
    const view = answered(answer, sentOn, began, owe)
    if (!view) throw new Error('Couldn’t place the pin. Try again.')
    return view
  }

  /**
   * Menu C's "Remove pin" (card 5.4, 47.5 PK15, lab 2.32): `DELETE /issues/{id}/pin` with the version held; the
   * Issue stays and moves to the fold. While it runs, a removal heard on the stream waits: the lab takes the pin away
   * itself once this resolves ("Pin removed: {title}."). A version refusal reads the Issue again: a pin still there is
   * removed once more on the fresh version (the person asked for it gone, wherever it now sits); one already gone is
   * what they asked for. Any other refusal rejects with the words for the lab's line.
   */
  const removePin = async (issueId: string): Promise<void> => {
    const signal = lifetime.signal
    const asked = { removed: false }
    deleting.set(issueId, asked)
    try {
      const held = issues.get(issueId) ?? await runtime.readIssue({ issueId, signal })
      const remove = (version: string) => runtime.deletePin({ issueId, expectedVersion: version, operationId: mint(), signal })
      try {
        await remove(held.updated_at)
      } catch (error) {
        if (!isPinVersionRefusal(error)) throw new Error(removeLine(error))
        const fresh = await runtime.readIssue({ issueId, signal })
        if (pinViewFromIssue(fresh, scope)) {
          try { await remove(fresh.updated_at) } catch (again) { throw new Error(removeLine(again)) }
        }
      }
      changedAt.set(issueId, ++clock)
      issues.delete(issueId)
      views.delete(issueId)
      changed()
      if (alive()) {
        try { options.onPinRemoved?.(issueId) } catch (error) { report(error) }
      }
    } finally {
      if (deleting.get(issueId) === asked) deleting.delete(issueId)
    }
  }

  /**
   * A person's name as known now (5.29, S13): the Issue's own people, then the organisation's members, whether or not
   * they ever posted on it; null when neither knows them; a promise while the members read is out.
   */
  const lookup = (issue: IssueProjectionWire | null, userId: string): string | null | Promise<string | null> => {
    const own = issue ? personName(issue, userId) : null
    if (own) return own
    if (!options.nameOf) return null
    try {
      const found = options.nameOf(userId)
      if (found == null || typeof found === 'string') return found?.trim() || null
      return Promise.resolve(found).then((name) => name?.trim() || null, () => null)
    } catch (error) {
      report(error)
      return null
    }
  }

  const stopWatching = () => {
    const watch = unnamed
    unnamed = null
    if (watch) {
      try { watch.release() } catch (error) { report(error) }
    }
  }

  /**
   * The name came: the line still showing "Someone" says it in place, M5A's through the lab's own `stale`, "Undo
   * skipped" through `renameUndoSkipped` (2.67 item 7, 5.32), which changes it only while it still shows.
   */
  const rename = (issueId: string, name: string) => {
    const watch = unnamed
    if (!watch || watch.issueId !== issueId || !alive()) return
    if (watch.seen && watch.undo) {
      stopWatching()
      command((commands) => { commands.pins.renameUndoSkipped(issueId, name) })
      return
    }
    // A new Move spot of that pin started under the line ("Move it again"): the lab's `stale` would end it. Nothing is
    // said (5.29b, the review's P5).
    if (movingSpot && openId === issueId) {
      stopWatching()
      return
    }
    if (!watch.seen) {
      watch.name = name
      return
    }
    stopWatching()
    command((commands) => commands.pins.stale(issueId, name))
  }

  /**
   * M5A's line is about to say "Someone" (S17): the lab's line is watched until the name comes, from `pending` (the
   * members read) or from the mover's own event (`movers`). The line said is M5A's or "Undo skipped" (an undo the mover
   * overtook); anything else on the line, or its time running out, ends the watch.
   */
  const watchLine = (
    issueId: string,
    movers: Map<string, string>,
    version: string | null,
    pending: Promise<string | null> | null,
  ) => {
    stopWatching()
    if (!viewer || !alive()) return
    const watch = { issueId, movers, version, seen: false, undo: false, name: null as string | null, release: () => {} }
    unnamed = watch
    let unsubscribe: (() => void) | null = null
    const timer = setTimeout(() => { if (unnamed === watch) stopWatching() }, UNNAMED_LINE_MS)
    watch.release = () => {
      clearTimeout(timer)
      unsubscribe?.()
    }
    try {
      unsubscribe = viewer.on('notice', (event) => {
        if (unnamed !== watch) return
        const undo = event.text === undoSkippedLine(UNKNOWN_MOVER)
        if (!watch.seen && event.shown && (undo || event.text === staleLine(UNKNOWN_MOVER))) {
          watch.seen = true
          watch.undo = undo
          if (watch.name) rename(issueId, watch.name)
          return
        }
        stopWatching()
      })
    } catch (error) {
      report(error)
      stopWatching()
      return
    }
    void pending?.then((name) => { if (name) rename(issueId, name) })
  }

  /**
   * M5A's and "Undo skipped"'s name, never waiting (S17): the last mover's name as known now, else "Someone", and then
   * the line is renamed once the members read or the mover's event names them. A mover nobody knows stays "Someone".
   */
  const moverName = (issueId: string, issue: IssueProjectionWire | null, movers = lastMover): string => {
    const mover = movers.get(issueId)
    const found = mover ? lookup(issue, mover) : null
    if (typeof found === 'string') return found
    if (!mover || found) watchLine(issueId, movers, issue?.updated_at ?? null, found)
    return UNKNOWN_MOVER
  }

  /**
   * A watched line's mover heard on the stream (`issue` the event's read; `mover` its actor): named now, or once the
   * members are read. The event of the change that refused the write reads the version the refusal read; it names the
   * mover even when the refusal already drew their spot, so the spot no longer moves (a head-only event does not).
   */
  const heardMover = (issueId: string, issue: IssueProjectionWire | null, mover: string | null, kind: 'spot' | 'head') => {
    const watch = unnamed
    if (!watch || watch.issueId !== issueId || !mover) return
    const movers = kind === 'spot' ? lastMover : lastHeadMover
    if (watch.movers !== movers) return
    const own = issue !== null && watch.version !== null && issue.updated_at === watch.version
    if (!own && movers.get(issueId) !== mover) return
    movers.set(issueId, mover)
    const found = lookup(issue, mover)
    if (typeof found === 'string') rename(issueId, found)
    else void found?.then((name) => { if (name) rename(issueId, name) })
  }

  const onEvent = (event: DomainEventEnvelopeV1) => {
    if (!alive() || event.event_type !== 'issue.changed.v1') return
    if (event.project_id != null && event.project_id !== projectId) return
    const issueId = eventThreadId(event)
    if (!issueId) return
    // Another part's Issue (a comment on another part's file) changes nothing here (5.11 review fix 4); a pin drawn
    // here is still read, whatever the payload says.
    const eventPart = typeof event.payload.part_id === 'string' ? event.payload.part_id : null
    if (options.partId && eventPart && eventPart !== options.partId && !views.has(issueId)) return
    // Every change on the part's Issues reads the host's list again, this tab's own included: the tiles keep the
    // server's order (58.7: the most recently changed first, as the MNT side card).
    try { options.onIssueChanged?.(issueId) } catch (error) { report(error) }
    // This tab's own write (its command's id): the answer is already kept; the pin is never read again and upserted.
    if (ownOperations.has(event.operation_id)) return
    const kind = typeof event.payload.kind === 'string' ? event.payload.kind : null
    // Someone else deleted it (S9 and S14, candidates-2): the pin goes as a read's 404 would take it (5.12's quiet
    // removal), without the read: reading a deleted Issue by id is a 404 nobody needs, logged once per delete in every
    // other tab. A delete is final, so no late read or load draws it again, and the host hears it as it hears this
    // tab's own: the tile goes at once and an Issue open in the card closes.
    if (kind === 'deleted') {
      if (deletedHere.has(issueId)) return
      apply(issueId, null)
      deletedHere.add(issueId)
      // A "Someone" line about it is never renamed now: the lab would say M5A for a pin that has gone (5.29b).
      if (unnamed?.issueId === issueId) stopWatching()
      spotsByVersion.delete(issueId)
      try { options.onIssueDeleted?.(issueId) } catch (error) { report(error) }
      return
    }
    const pinKind = kind !== null && PIN_KINDS.has(kind)
    // Another Issue's words, status or severity change nothing drawn here.
    if (!pinKind && !views.has(issueId)) return
    // The API reports a head-only write as `pin_moved` too: who moved the spot, and whether a Move spot under way
    // ends, is judged on the fresh read against the pin as held (5.11 review fix 1; CC80: a head is not the spot).
    const mover = kind !== null && SPOT_KINDS.has(kind) ? event.actor.id : null
    const foreignMove = mover !== null && mover !== scope.actorId
    // The person is moving this very pin while another person's move of its spot lands: their move ends first and
    // the line says who (39 M5A), then the pin is drawn where the other person put it. Another person's head drag is
    // drawn and the move goes on, on the fresh version.
    const interrupt = foreignMove && movingSpot && openId === issueId
    // The pin as held when the event came (a save of this tab's own answered meanwhile does not count as theirs).
    const held = views.get(issueId) ?? null
    refresh(issueId, (issue) => {
      const now = issue ? pinViewFromIssue(issue, scope) : null
      const spotMoved = !held || !now || !sameSpot(held, now)
      const headMoved = !held || !now || !sameHead(held.headOffset3d, now.headOffset3d)
      if (mover && headMoved) lastHeadMover.set(issueId, mover)
      if (mover && spotMoved) lastMover.set(issueId, mover)
      // A line still saying "Someone" gets the mover's name in place (5.29, S17).
      heardMover(issueId, issue, mover, 'spot')
      heardMover(issueId, issue, mover, 'head')
      if (!spotMoved) return
      if (interrupt) command((commands) => commands.pins.stale(issueId, moverName(issueId, issue)))
    }).then((issue) => {
      // A pin new to this model, now drawn (5.31, R6-1): its tile follows its head.
      if (!alive() || held || !issue || !views.has(issueId)) return
      try { options.onPinArrived?.(issueId) } catch (error) { report(error) }
    }).catch((error: unknown) => { if (alive()) report(error) })
  }

  const move: ViewerServices['pins']['move'] = async (issueId, spot: PinSpot, expectedVersion) => {
    const signal = lifetime.signal
    const began = writing(issueId)
    // The pin as the person moved it from: the lab sends the version it holds.
    const before = spotsByVersion.get(issueId)?.get(expectedVersion) ?? null
    let issue = issues.get(issueId) ?? await runtime.readIssue({ issueId, signal })
    const put = (version: string, current: IssueProjectionWire) => {
      const severity = issueWireSeverity(current)
      if (!severity) throw new Error('Choose the issue severity before placing a pin.')
      return runtime.putPin({
        issueId,
        position: spotWire(spot),
        severity,
        expectedVersion: version,
        operationId: mint(),
        signal,
      })
    }
    let answer: IssueProjectionWire
    let sentOn = expectedVersion
    // A resend over another person's change the viewer does not show (S11: their head drag): its answer is drawn.
    let owe = false
    try {
      answer = await put(expectedVersion, issue)
    } catch (error) {
      if (!isPinVersionRefusal(error)) throw error
      // Refused on its version: read the pin as it stands. It is drawn only when the move is refused: while the
      // move goes once more the viewer keeps the new spot, which an upsert of the old one would take back. The resend's
      // answer is drawn at once when the fresh read brought another person's change (5.29, S11).
      const asked = ++clock
      const fresh = await readFresh(issueId)
      if (!fresh) {
        apply(issueId, null, asked)
        throw error
      }
      issue = fresh
      const now = pinViewFromIssue(fresh, scope)
      // Nobody moved it (a comment, a title, the severity, or someone else's
      // head drag changed the Issue's version: a head is not the spot, CC80
      // and the 2.37 review): the move is sent once more on the fresh
      // version. A version this service never saw counts as moved: M5A's
      // line, and the person moves it again from where it now is.
      if (before && now && now.canMove && sameSpot(before, now)) {
        keep(fresh, asked)
        owe = !sameDrawn(before, now)
        sentOn = fresh.updated_at
        answer = await put(fresh.updated_at, fresh)
      } else {
        apply(issueId, fresh, asked)
        throw staleError(moverName(issueId, fresh))
      }
    }
    const view = answered(answer, sentOn, began, owe)
    // An answer with no pin on this file: the app's own line for a pin command that did not land (43.1A rung 3).
    if (!view) throw new Error('Couldn’t place the pin. Try again.')
    return view
  }

  const placeOn: CadPinsService['placeOn'] = async (issueId, spot) => {
    const signal = lifetime.signal
    const issue = await runtime.readIssue({ issueId, signal })
    const severity = issueWireSeverity(issue)
    if (!severity) throw new Error('Choose the issue severity before placing a pin.')
    const answer = await runtime.putPin({
      issueId,
      position: spotWire(spot),
      severity,
      expectedVersion: issue.updated_at,
      operationId: mint(),
      signal,
    })
    const view = alive() ? keep(answer) : pinViewFromIssue(answer, scope)
    if (!view) throw new Error('Couldn’t place the pin. Try again.')
    return view
  }

  const services: CadPinsServices = {
    move,
    removePin,
    saveDrawings,
    saveHead,
    requestDelete,
  }

  const attach: CadPinsService['attach'] = (next) => {
    if (!alive() || viewer) return
    viewer = next
    const guard = (subscribe: () => () => void) => {
      try { releases.push(subscribe()) } catch (error) { report(error) }
    }
    // Every load re-opens the lab's own store: the pins go again on each ready model.
    guard(() => next.on('model', (event) => { if (event.state === 'ready') push() }))
    guard(() => next.on('pinopen', (event) => { openId = event.issueId }))
    guard(() => next.on('pinclose', () => { openId = null }))
    guard(() => next.on('dirty', (event) => { movingSpot = event.kind === 'move-spot' }))
    guard(() => runtime.subscribe({
      onEvent,
      onReconcile: () => {
        reload()
        // The list's order may have moved during the gap too (5.11 review fix 4).
        if (alive()) {
          try { options.onReconcile?.() } catch (error) { report(error) }
        }
      },
    }))
    push()
  }

  return {
    services,
    deleteIssue,
    attach,
    load,
    pins: () => [...views.values()],
    pinOf: (issueId) => views.get(issueId) ?? null,
    loaded: () => loadedOnce,
    adopt: (issue) => (alive() ? keep(issue) : pinViewFromIssue(issue, scope)),
    placeOn,
    dispose: () => {
      if (!alive()) return
      lifetime.abort()
      for (const release of releases.splice(0)) {
        try { release() } catch (error) { report(error) }
      }
      stopWatching()
      viewer = null
    },
  }
}
