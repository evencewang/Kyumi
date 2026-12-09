/**
 * The 3D issue list (card 5.2a; D7, 14.1, 32.2 R10A, R4-2A, Z1B, Z1b A,
 * 39 R1A): reads one bucket's three sets, draws them with the lab's
 * `renderIssueList` into the element the host gives it (the side card's body
 * slot, card 4.4), and tells the viewer which heads show and in what order
 * (`commands.pins.show`), so `]` and `[` step through the shown pinned tiles
 * and skip the fold and "Pinned on rev N" (38.6A).
 *
 * A pinned-here tile turns the model to its pin and opens the Issue (13.3); an
 * older revision's tile, a fold tile and an "On 2D" tile open the Issue with no
 * turn (Z1b A, 39 R6A, 49 8A). The Place Pin menu's filters (the lab's
 * `filters` event, 2.31) leave the hidden heads' tiles out, and "Attached to"
 * hides the fold (38.8A) and the "On 2D" row (58.8 A).
 *
 * Card 5.2b: on a revision's 3D list a fourth read, `pin_scope=on_drawing`
 * (3.11e), feeds the "On 2D" row below "Not pinned" (47.4, 49 8A). It is never
 * sent for a project file (CC32; the host says so with `onDrawing: false`), and
 * a refusal of it (422, field `pin_scope`) empties the row quietly.
 *
 * No React; the host creates it with the viewer (subscribing at creation, as
 * 2.31 asks) and passes the package's `renderIssueList` from its lazy chunk.
 */
import type { IssueProjectionWire } from '@/features/_shared'
import type { IssueListData, IssueListHandlers, Viewer } from '@kyumi-ai/cad-engine'
// The engine's one wording for what waits for the index (AUTHORING C7), from the path that loads no engine code.
import { INDEXING_TOOLS, indexingReason } from '@kyumi-ai/cad-engine/indexing-reasons'

import type { CadIssueBucketCounts, CadIssueListQuery, CadIssueListRuntime, CadIssueListSet } from './issue-list-runtime-client'
import {
  composeIssueList,
  rowsOpenedBySearch,
  tileSet,
  type CadIssueBucket,
  type CadIssueListSets,
  type CadIssueListTileSet,
  type CadPlacePinFilters,
} from './lib/issue-list-data'
import { pinRowOf, type CadPinScope } from './lib/pin-view'
import type { RevisionStop } from './revision-trip'

type RenderIssueList = (el: HTMLElement, list: IssueListData, handlers: IssueListHandlers) => () => void
type ViewerLike = Pick<Viewer, 'on' | 'commands'>

export interface CadIssueListOptions {
  runtime: CadIssueListRuntime
  scope: CadPinScope
  /** The package's `renderIssueList` (the host imports it with the viewer's lazy chunk). */
  render: RenderIssueList
  /** The app opens the Issue in the card; `set` says where its tile was. */
  onOpenIssue: (issueId: string, set: CadIssueListTileSet) => void
  /** A tile's trash (5.5: the app's confirm, then delete). */
  onDelete?: (issueId: string) => void
  /** Current issue-write access; checked when drawing and when invoking deletion. */
  canDelete?: () => boolean
  /** The opened issue's "Open rev N" (5.6). */
  onOpenRevision?: (issueId: string, revision: number) => void
  /** Each new list, for the head chip, tabs and fold chip (5.2c) and the rest of the card. */
  onChange?: (state: CadIssueListState) => void
  /**
   * The Place Pin menu's filters, held by the host for the viewer's whole life (the pin wiring 5.11): the lab's
   * `filters` event has no replay, so the host subscribes once at `createViewer` and a list made later (another file
   * version in the same viewer) starts from the last one. Without it the list subscribes to the event itself at
   * `attach`.
   */
  filters?: {
    current(): CadPlacePinFilters | null
    subscribe(listener: () => void): () => void
  }
  /**
   * The fold as it stands when this list is made (the pin wiring 5.11, 59.1 B: the fold closes again only when the
   * viewer opens, so a file switch in the same viewer keeps it); closed when absent. `onFoldChange` hears each turn.
   */
  foldOpen?: boolean
  onFoldChange?: (open: boolean) => void
  /**
   * Card 5.2b: read the "On 2D" set (`pin_scope=on_drawing`, 3.11e). Only a revision's 3D list has one (the exact part
   * and revision); false for a project file (CC32), where the row never shows.
   */
  onDrawing?: boolean
  /** The "On 2D" row as it stands when this list is made, kept by the host as the fold is (59.1 B); closed when absent. */
  onDrawingOpen?: boolean
  onOnDrawingChange?: (open: boolean) => void
  /** The bucket and the search, Kind and Severity to start from (the host's tabs and filters, kept across files). */
  bucket?: CadIssueBucket
  query?: CadIssueListQuery
  /**
   * The older tiles' word (card 4.12b; 2.9b, PK3 A): `'version'` for a project file ("Pinned on version N"), `'rev'`
   * (the default) for a file's revisions.
   */
  revisionWord?: IssueListData['revisionWord']
  /**
   * The viewer's indexing phase for this list's file (show-cad-indexing-progress design Decision 4; the host's indexing
   * store, handed on by the pins host): while it is not `none`, the model on screen is a view whose index of faces and
   * edges is not attached, so the fold's Place Pin arms nothing and a pinned tile turns to nothing. Each says the
   * engine's sentence through `onNotice` instead ("Place Pin …", "The pin …"; the failed one for `failed`), and the tile
   * still opens its Issue. Absent: `none`.
   */
  indexingPhase?: () => 'none' | 'indexing' | 'finishing' | 'failed'
  /** Says a line in the viewer for a press the list cannot act on (the host's notice lane). */
  onNotice?: (text: string) => void
  report?: (error: unknown) => void
}

export interface CadIssueListState {
  bucket: CadIssueBucket
  data: IssueListData
  /** The revision's tab counts (39 X1A): every Issue per bucket, pinned or not, unchanged by search; null until read. */
  counts: CadIssueBucketCounts | null
  /**
   * The side card head's chip (39 X1A, CC3): the selected tab's count, unchanged by search and filters; 0 hides the
   * chip and the rail bubble (4.4 review 1); null only before the first read. While a bucket reads again the last
   * number stays (4.4 review note 4).
   */
  headCount: number | null
  /** The bucket has Issues but search and filters hide them all: the app's no-match line shows. */
  noMatch: boolean
  loading: boolean
  /**
   * The shown bucket's sets have been read (false before the first answer and after a bucket switch, until its
   * answer): only then can an Issue be judged outside them (5.11 review fix 3).
   */
  read: boolean
  /**
   * Card 5.31 (R6-2): the last read failed or timed out, so the list on show is not the server's (on a revision trip
   * under load, empty): the card says so with a Retry (`reload`), never "No issues yet". A read that lands clears it.
   */
  failed: boolean
  /** Whether an Issue is in the list's sets as last read (pinned here, on an older revision, not pinned, or on 2D). */
  has(issueId: string): boolean
  /** Which of the list's sets, as last read, holds an Issue (the opened Issue's pin line, 5.2b), or null. */
  setOf(issueId: string): CadIssueListTileSet | null
  /**
   * The Issue as that same read answered it (5.2b review fix 1): its pin fields go with its set, so another person's
   * change that moves it between sets changes both at once.
   */
  issueOf(issueId: string): IssueProjectionWire | null
  /** An older revision's Issue: that revision and its model's file version, as last read (see `revisionStopOf`). */
  revisionStopOf(issueId: string): RevisionStop | null
}

export interface CadIssueList {
  /** Once, right after `createViewer`: the lab's `filters` has no replay (2.31). */
  attach(viewer: ViewerLike): void
  mount(el: HTMLElement): void
  unmount(): void
  setBucket(bucket: CadIssueBucket): Promise<void>
  setQuery(query: CadIssueListQuery): Promise<void>
  setFoldOpen(open: boolean): void
  /** The "On 2D" row (card 5.2b), as `setFoldOpen`. */
  setOnDrawingOpen(open: boolean): void
  setOpenId(issueId: string | null): void
  /**
   * Where an older revision's tile was pinned (5.6): its revision and the file version of that revision's model, for
   * the opened Issue's "Open rev N"; a project file's older version (3.11d's `pinned_on_version`) with the word
   * 'version'; null for a tile that is not in the older-revision set.
   */
  revisionStopOf(issueId: string): RevisionStop | null
  /** The Issue behind a tile as the last read answered it (the host opens it in the card), or null. */
  issueOf(issueId: string): IssueProjectionWire | null
  /** Reads the bucket again (after an issue event, a publish or a delete). */
  reload(): Promise<void>
  /**
   * The Issue is deleted (S14, with 5.24): its tile goes at once, before the list reads again, and no read that was
   * already out when it went brings it back (a delete is final). The shown bucket's count drops with it.
   */
  drop(issueId: string): void
  /**
   * The viewer's pins changed (a `replace` or an `upsert`, card 4.12b): the tiles are drawn again as they are, so each
   * names its spot as the viewer now re-finds it (`targetOf`, 2.16f, CC83 A). Also on the viewer's `pinmarks`, so row 3
   * shows the marks it answers now (`markOf`, card 5.16). Nothing before the viewer is attached.
   */
  redraw(): void
  state(): CadIssueListState
  dispose(): void
}

const SETS: readonly [CadIssueListSet, keyof CadIssueListSets][] = [
  ['pinned', 'pinned'],
  ['older_revision', 'olderRevision'],
  ['unpinned', 'unpinned'],
]
/** Every set the list holds, the "On 2D" set last (its tiles come after the fold's, 49 8A). */
const HELD: readonly [keyof CadIssueListSets, CadIssueListTileSet][] = [
  ['pinned', 'pinned'], ['olderRevision', 'olderRevision'], ['unpinned', 'unpinned'], ['onDrawing', 'onDrawing'],
]
const NO_SETS: CadIssueListSets = { pinned: [], olderRevision: [], unpinned: [], onDrawing: [] }

/**
 * The server's refusal of the on-drawing set (3.11e: 422 `validation_error`, field `pin_scope`, on a 2D read, a
 * project file, a drawing, or a read without an exact file): the row is empty there, so it is not reported.
 */
function onDrawingRefused(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const { code, details } = error as { code?: unknown; details?: unknown }
  return code === 'validation_error' && Boolean(details) && typeof details === 'object'
    && (details as { field?: unknown }).field === 'pin_scope'
}

export function createCadIssueList(options: CadIssueListOptions): CadIssueList {
  const { runtime, scope } = options
  const report = options.report ?? ((error: unknown) => (globalThis.reportError ?? console.error)(error))
  const lifetime = new AbortController()
  const alive = () => !lifetime.signal.aborted
  const releases: Array<() => void> = []
  let viewer: ViewerLike | null = null
  let el: HTMLElement | null = null
  let teardown: (() => void) | null = null
  let bucket: CadIssueBucket = options.bucket ?? 'open'
  let query: CadIssueListQuery = { ...options.query }
  let sets: CadIssueListSets = NO_SETS
  let counts: CadIssueBucketCounts | null = null
  let filters: CadPlacePinFilters | null = options.filters?.current() ?? null
  // The fold is closed every time the viewer opens (39 R2A, 59.1 B): the host keeps it for the viewer's life.
  let foldOpen = Boolean(options.foldOpen)
  // The "On 2D" row, the same (card 5.2b).
  let onDrawingOpen = Boolean(options.onDrawingOpen)
  // A new search (or a bucket shown under one) opens the rows holding its only matches once its answer lands (38 8A):
  // once per search, so a later reload (another person's change) leaves a row the person closed alone.
  let searchOpens = Boolean(options.query?.titleQuery)
  let openId: string | null = null
  let loading = false
  let read = false
  let failed = false
  let readSeq = 0
  // Deleted Issues (`drop`): never drawn again, whatever a read already out answers.
  const dropped = new Set<string>()
  const revisionWord = options.revisionWord
  let composed = composeIssueList({ bucket, sets, scope, revisionWord })

  const command = (run: (commands: Viewer['commands']) => void) => {
    if (!viewer || !alive()) return
    try { run(viewer.commands) } catch (error) { report(error) }
  }

  /** Whether the model on screen waits for its index, and whether that index failed; null when nothing waits. */
  const indexWaits = (): { failed: boolean } | null => {
    const phase = options.indexingPhase?.() ?? 'none'
    return phase === 'none' ? null : { failed: phase === 'failed' }
  }
  const say = (text: string) => {
    try { options.onNotice?.(text) } catch (error) { report(error) }
  }

  const handlers: IssueListHandlers = {
    open: (issueId) => {
      const set = tileSet(composed.data, issueId)
      if (!set) return
      // Only a pin here has a head to turn to (13.3; Z1b A); while the model waits for its index, the turn says so.
      if (set === 'pinned') {
        const waits = indexWaits()
        if (waits) say(indexingReason(INDEXING_TOOLS.pin, waits))
        else command((commands) => commands.pins.open(issueId))
      }
      try { options.onOpenIssue(issueId, set) } catch (error) { report(error) }
    },
    canDelete: () => alive() && options.canDelete?.() !== false,
    delete: (issueId) => { if (alive() && options.canDelete?.() !== false) { try { options.onDelete?.(issueId) } catch (error) { report(error) } } },
    // The fold's Place Pin arms placing for that Issue (39 R6A; 5.7 saves it); while the model waits for its index it
    // arms nothing and says so.
    placePin: (issueId) => {
      const waits = indexWaits()
      if (waits) say(indexingReason(INDEXING_TOOLS.placePin, waits))
      else command((commands) => commands.pins.startPlace({ issueId }))
    },
    openRevision: (issueId, revision) => { try { options.onOpenRevision?.(issueId, revision) } catch (error) { report(error) } },
    toggleFold: (open) => { list.setFoldOpen(open) },
    // Card 4.12b (2.16f, CC83 A, R4-8A fix 1): the tile's full spot names the entity the viewer re-finds in the open
    // model, as the lab's own list does. A viewer not yet attached or one that throws (reported) answers null, and the
    // tile names the saved entity.
    targetOf: (issueId) => {
      if (!viewer || !alive()) return null
      try {
        const target = viewer.commands.pins.targetOf(issueId)
        return typeof target === 'string' && target ? target : null
      } catch (error) {
        report(error)
        return null
      }
    },
    // Card 5.16 (2.57, CC146): the tile's row 3 ("Hidden by cut", "Part hidden", "Pin hidden" and the re-find note), as
    // the lab's own list draws it. Guarded as `targetOf`: null (the tile's own row 3) before the viewer is attached, or
    // when it throws (reported). Redrawn on the viewer's `pinmarks`.
    markOf: (issueId) => {
      if (!viewer || !alive()) return null
      try {
        const mark = viewer.commands.pins.markOf(issueId)
        return mark && typeof mark === 'object' ? mark : null
      } catch (error) {
        report(error)
        return null
      }
    },
    toggleOnDrawing: (open) => { list.setOnDrawingOpen(open) },
  }

  const stopIn = (held: CadIssueListSets, issueId: string): RevisionStop | null => {
    const issue = held.olderRevision.find((candidate) => candidate.id === issueId)
    // The pin's file version from its pin row when the server leaves the column null (a release's own model; 5.13
    // review fix 1): the API sets `pinned_file_version_id` only for a pin on a draft's file.
    const fileVersionId = issue ? issue.pinned_file_version_id ?? pinRowOf(issue)?.file_version_id ?? null : null
    if (!issue || !fileVersionId) return null
    // A part revision's pin (3.11b) names its revision; a project file's (3.11d) its version. The word is the list's
    // own (4.12b's `revisionWord`) when the host gives one, so the pin line reads as the tile does.
    const revision = issue.pinned_on_revision
    const number = typeof revision === 'number' ? revision : issue.pinned_on_version
    if (typeof number !== 'number') return null
    return {
      revision: number, fileVersionId, word: options.revisionWord ?? (typeof revision === 'number' ? 'rev' : 'version'),
      // The Issue's own revision node: rev N reads the carried Issue under it (R189; 5.11b review fix 1).
      issueNodeId: issue.release_node_id ?? null,
    }
  }

  const state = (): CadIssueListState => {
    // The sets as read now: the state is a snapshot.
    const held = sets
    const setOf = (issueId: string) => HELD.find(([key]) => (held[key] ?? []).some((issue) => issue.id === issueId))?.[1]
      ?? null
    const issueOf = (issueId: string) => {
      for (const [key] of HELD) {
        const issue = (held[key] ?? []).find((candidate) => candidate.id === issueId)
        if (issue) return issue
      }
      return null
    }
    return {
      bucket, data: composed.data, counts, headCount: counts ? counts[bucket] : null,
      // 5.31 review (P4): a list with no answer of its own (loading, or its read failed) hides nothing by search.
      noMatch: read && !failed && composed.noMatch, loading,
      read, failed, has: (issueId) => setOf(issueId) !== null, setOf, issueOf,
      revisionStopOf: (issueId) => stopIn(held, issueId),
    }
  }

  const render = () => {
    if (!el) return
    try {
      const next = options.render(el, composed.data, handlers)
      teardown = next
    } catch (error) {
      report(error)
    }
  }

  const draw = () => {
    if (!alive()) return
    composed = composeIssueList({
      bucket, sets, scope, filters, foldOpen, onDrawingOpen, openId, bucketTotal: counts ? counts[bucket] : null,
      revisionWord,
    })
    // Heads, `]` `[` and the menu's count follow the pinned tiles as shown.
    command((commands) => commands.pins.show(composed.order))
    render()
    try { options.onChange?.(state()) } catch (error) { report(error) }
  }

  const readAll = async (set: CadIssueListSet, forBucket: CadIssueBucket) => {
    const threads: IssueProjectionWire[] = []
    let cursor: string | null = null
    let bucketCounts: CadIssueBucketCounts | null = null
    do {
      const page = await runtime.readSet({ set, bucket: forBucket, query, cursor, signal: lifetime.signal })
      threads.push(...page.threads)
      bucketCounts = page.bucket_counts ?? bucketCounts
      cursor = page.next_cursor
    } while (cursor && alive())
    return { threads, bucketCounts }
  }

  /**
   * The "On 2D" set (card 5.2b), read beside the other three: never without the host's word (a project file, CC32);
   * the server's refusal empties the row quietly; any other failure is reported and keeps the row as last read, so
   * the other three sets still draw.
   */
  const readOnDrawing = async (forBucket: CadIssueBucket): Promise<readonly IssueProjectionWire[] | null> => {
    if (!options.onDrawing) return []
    try {
      return (await readAll('on_drawing', forBucket)).threads
    } catch (error) {
      if (!alive()) return null
      if (onDrawingRefused(error)) return []
      report(error)
      return null
    }
  }

  /** A new search's answer: the rows holding its only matches open (38 8A; 5.2b), each told to the host. */
  const openRowsForSearch = () => {
    if (!searchOpens) return
    searchOpens = false
    if (!query.titleQuery) return
    const opens = rowsOpenedBySearch(composeIssueList({ bucket, sets, scope, filters }).data)
    if (opens.fold && !foldOpen) {
      foldOpen = true
      try { options.onFoldChange?.(true) } catch (error) { report(error) }
    }
    if (opens.onDrawing && !onDrawingOpen) {
      onDrawingOpen = true
      try { options.onOnDrawingChange?.(true) } catch (error) { report(error) }
    }
  }

  const reload = async () => {
    const seq = ++readSeq
    const forBucket = bucket
    loading = true
    // A retry shows "Loading issues…" until its answer, as the first read does (M5).
    if (failed) {
      failed = false
      draw()
    }
    try {
      const [answers, onDrawing] = await Promise.all([
        Promise.all(SETS.map(([set]) => readAll(set, forBucket))),
        readOnDrawing(forBucket),
      ])
      if (!alive() || seq !== readSeq) return
      const kept = (threads: readonly IssueProjectionWire[]) => (
        dropped.size ? threads.filter((issue) => !dropped.has(issue.id)) : threads
      )
      sets = {
        ...Object.fromEntries(SETS.map(([, key], index) => [key, kept(answers[index]!.threads)])) as unknown as CadIssueListSets,
        onDrawing: onDrawing ? kept(onDrawing) : sets.onDrawing,
      }
      counts = answers.find((answer) => answer.bucketCounts)?.bucketCounts ?? counts
      read = true
      failed = false
    } catch (error) {
      // 5.31 (R6-2): a read that fails or times out leaves the list as it was and says so; a later read clears it.
      if (alive() && seq === readSeq) {
        failed = true
        loading = false
        draw()
      }
      throw error
    } finally {
      if (seq === readSeq) loading = false
    }
    openRowsForSearch()
    draw()
  }

  const list: CadIssueList = {
    attach: (next) => {
      if (!alive() || viewer) return
      viewer = next
      const guard = (subscribe: () => () => void) => {
        try { releases.push(subscribe()) } catch (error) { report(error) }
      }
      // A pin opened from its head selects its tile.
      guard(() => next.on('pinopen', (event) => { list.setOpenId(event.issueId) }))
      guard(() => next.on('pinclose', () => { list.setOpenId(null) }))
      // A pin's row 3 changed (a cut, a hidden part or pin, a model, a re-find; card 5.16, 2.57): the tiles only, no
      // read. No replay is needed: `markOf` is read on every draw, so the draw below already shows earlier changes.
      guard(() => next.on('pinmarks', () => { list.redraw() }))
      // The Place Pin menu's filters (2.31): from the host's store when it keeps one, else from the event.
      const store = options.filters
      if (store) {
        guard(() => store.subscribe(() => {
          filters = store.current()
          draw()
        }))
      } else {
        guard(() => next.on('filters', (event) => {
          filters = { filteredOutIds: [...event.filteredOutIds], attachedToActive: Boolean(event.attachedToActive) }
          draw()
        }))
      }
      draw()
    },
    mount: (next) => {
      el = next
      draw()
    },
    unmount: () => {
      try { teardown?.() } catch (error) { report(error) }
      teardown = null
      el = null
    },
    setBucket: async (next) => {
      if (next === bucket) return
      bucket = next
      // Each bucket has its own fold, closed when it shows (pins board 4, "Closed tab: its own fold"); its "On 2D" row
      // too (5.2b). Under a search, the new bucket's rows open on its only matches.
      if (foldOpen) {
        foldOpen = false
        try { options.onFoldChange?.(false) } catch (error) { report(error) }
      }
      if (onDrawingOpen) {
        onDrawingOpen = false
        try { options.onOnDrawingChange?.(false) } catch (error) { report(error) }
      }
      searchOpens = Boolean(query.titleQuery)
      sets = NO_SETS
      read = false
      draw()
      await reload()
    },
    setQuery: async (next) => {
      if ((next.titleQuery ?? '') !== (query.titleQuery ?? '')) searchOpens = Boolean(next.titleQuery)
      query = { ...next }
      await reload()
    },
    setFoldOpen: (open) => {
      if (open === foldOpen) return
      foldOpen = open
      try { options.onFoldChange?.(open) } catch (error) { report(error) }
      draw()
    },
    setOnDrawingOpen: (open) => {
      if (open === onDrawingOpen) return
      onDrawingOpen = open
      try { options.onOnDrawingChange?.(open) } catch (error) { report(error) }
      draw()
    },
    setOpenId: (issueId) => {
      if (issueId === openId) return
      openId = issueId
      draw()
    },
    reload,
    drop: (issueId) => {
      if (!alive()) return
      dropped.add(issueId)
      let held = false
      const next: CadIssueListSets = { ...sets }
      for (const [key] of HELD) {
        const rows = sets[key] ?? []
        if (!rows.some((issue) => issue.id === issueId)) continue
        held = true
        next[key] = rows.filter((issue) => issue.id !== issueId)
      }
      if (!held) return
      sets = next
      if (counts && counts[bucket] > 0) counts = { ...counts, [bucket]: counts[bucket] - 1 }
      if (openId === issueId) openId = null
      draw()
    },
    redraw: () => {
      if (!alive() || !viewer) return
      render()
    },
    revisionStopOf: (issueId) => stopIn(sets, issueId),
    issueOf: (issueId) => {
      for (const [key] of HELD) {
        const issue = (sets[key] ?? []).find((candidate) => candidate.id === issueId)
        if (issue) return issue
      }
      return null
    },
    state,
    dispose: () => {
      if (!alive()) return
      list.unmount()
      lifetime.abort()
      for (const release of releases.splice(0)) {
        try { release() } catch (error) { report(error) }
      }
      viewer = null
    },
  }
  return list
}
