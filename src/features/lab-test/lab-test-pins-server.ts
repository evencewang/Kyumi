// The lab test page's stand-in for the pin and list routes (card 5.11, `?pins=app`; 25 R2A: no server on the test
// page). It answers as the app's routes do (3.11a to 3.11c, 3.11e): Issues as `IssueProjectionWire` with their `pin_3d`
// row (or their 2D `pin` row on the revision's drawing, card 5.2b), the pinned, older-revision, on-drawing and unpinned
// sets with the bucket counts (the on-drawing set refused without an exact revision, as 3.11e's 422), the pin command
// with its version check and carry rule, the pin and Issue deletes, and `issue.changed.v1` on a stream, so the app's
// own pins service, list and draft controllers run on it unchanged. `as(person)` makes a write as someone else (another
// tab, another person), for the timing and two-person checks.

import type {
  DomainEventEnvelopeV1,
  IssueProjectionWire,
} from '@/features/_shared'
import type { CadIssueListRuntime, CadPinsRuntime } from '@/features/cad-viewer-pins'
import type { PinView, Severity } from '@kyumi-ai/cad-engine'

import type { LabTestTile } from './lab-test-services'

/** The signed-out test page's own person (the pins' `actorId`). */
export const LAB_TEST_ACTOR = 'lab-test-user'
/** Their name on the Issues they raise (the tile's raiser and the head's initials). */
export const LAB_TEST_PERSON = 'Lab Tester'
/** The part and release the stand-in's Issues belong to (their events name it). */
export const LAB_TEST_PART = 'lab-test-part'
export const LAB_TEST_RELEASE = 'lab-test-release'
const WIRE: Record<Severity, 'crit' | 'maj' | 'min'> = { critical: 'crit', major: 'maj', minor: 'min' }
/** The revision's drawing, where an "On 2D" Issue's 2D pin sits (card 5.2b). */
export const LAB_TEST_DRAWING = 'lab-test-drawing'
/** The route's carried keys (D7): a write of only these keeps the spot. */
const CARRIED = new Set(['labelOffset', 'headOffset3d', 'drawings'])

export interface LabTestPinsServer {
  /** The file version the pins sit on (the fixture's model). */
  readonly fileVersionId: string
  /**
   * The revision trip's two models (card 5.11b): this file version's revision, and an older revision's model (its own
   * file version and revision node) whose pins the newer list reads as "Pinned on rev N" (3.11b `older_revision`).
   * As the API answers (R189; 5.11b review fix 1), an exact read answers the Issues of its own revision node only.
   */
  readonly revisions: {
    home: number
    older: { fileVersionId: string; revision: number; releaseNodeId: string } | null
  }
  /**
   * The Issues, seeded from the harness's pins and tiles (the page's own shapes); versions start at "1". `older`: this
   * revision's Issues whose pin sits on the older revision's model (carried, R189); `olderOwn`: the older revision's own
   * Issues, pinned on its model (5.11b).
   */
  seed(input: {
    pinned?: readonly PinView[]; unpinned?: readonly LabTestTile[]; onDrawing?: readonly LabTestTile[]
    older?: readonly PinView[]; olderOwn?: readonly PinView[]
  }): void
  issues(): IssueProjectionWire[]
  /** A New issue with its pin (the publication route, `POST .../pins`), as the viewing person. */
  publish(fields: { title: string; severity: Severity; kind: string; spot: Record<string, unknown> }): IssueProjectionWire
  /** The same writes, made by someone else: the stream says so with their name. A move goes to the file version its
   * pin is on (or `on`). */
  as(person: { id: string; name: string }): {
    move(issueId: string, position: Record<string, unknown>, on?: string): IssueProjectionWire
    comment(issueId: string): IssueProjectionWire
    removePin(issueId: string): IssueProjectionWire
    /** A 2D pin on the revision's drawing, for an Issue with no pin (card 5.2b): it moves to the "On 2D" row. */
    pinOnDrawing(issueId: string): IssueProjectionWire
  }
  /**
   * The routes as seen from one of the models (`on`, this file version by default; 5.11b). `exact`: the list is a
   * revision's (part and revision known); without it the on-drawing set is refused (3.11e).
   */
  runtimes: {
    pins(options?: { on?: string; releaseNodeId?: string | null }): CadPinsRuntime
    list(options?: { exact?: boolean; on?: string; releaseNodeId?: string | null }): CadIssueListRuntime
  }
}

export function createLabTestPinsServer(
  fileVersionId: string,
  names: Map<string, string> = new Map(),
  revisions: LabTestPinsServer['revisions'] = { home: 1, older: null },
): LabTestPinsServer {
  const issues = new Map<string, IssueProjectionWire>()
  const streams = new Set<Parameters<CadPinsRuntime['subscribe']>[0]>()
  let clock = 0
  let ids = 0
  // Card 5.33: a new Issue's number is above every seeded one (a reload seeds `lab-test-issue-N` again), never a held id.
  const numberOf = (id: string) => Number(/^lab-test-issue-(\d+)$/.exec(id)?.[1] ?? 0)
  const nextId = () => {
    let id = `lab-test-issue-${++ids}`
    while (issues.has(id)) id = `lab-test-issue-${++ids}`
    return id
  }
  let events = 0
  const version = () => `v${++clock}`
  const now = () => new Date(Date.UTC(2026, 8, 30, 10, 0, clock)).toISOString()

  const pinRow = (issue: IssueProjectionWire, on = fileVersionId) => (issue.annotations ?? []).find((row) => row.shape === 'pin_3d'
    && row.file_version_id === on) ?? null
  /** Where an Issue's pin is, if anywhere (one pin per Issue). */
  const pinnedOn = (issue: IssueProjectionWire) => (issue.annotations ?? []).find((row) => row.shape === 'pin_3d')?.file_version_id ?? null
  // A 2D pin on the revision's drawing (3.11e: a `pin` row with a severity); a pin on this model wins.
  const onDrawing = (issue: IssueProjectionWire) => !pinRow(issue) && (issue.annotations ?? []).some((row) => (
    row.shape === 'pin' && row.severity != null && row.file_version_id === LAB_TEST_DRAWING))
  const drawingPin = (issue: IssueProjectionWire, createdBy: string) => {
    const at = now()
    return {
      ...issue, updated_at: version(), pin_target: 'drawing', pinned_file_version_id: null, pin_draft_label: null,
      annotations: [...(issue.annotations ?? []), {
        id: `drawing-pin-${issue.id}`, thread_id: issue.id, shape: 'pin', file_version_id: LAB_TEST_DRAWING,
        page_number: 1, x_percent: 42, y_percent: 37, severity: issue.severity, geometry: {}, created_at: at,
        created_by: createdBy, updated_at: at,
      }],
    } as unknown as IssueProjectionWire
  }

  const wire = (input: {
    id: string; title: string; kind: string; severity: Severity; raiser: string; createdBy: string
    status?: string; spot?: Record<string, unknown> | null; version?: string; on?: string; node?: string
  }): IssueProjectionWire => {
    const at = now()
    const on = input.on ?? fileVersionId
    return {
      id: input.id, project_id: 'lab-test', part_id: LAB_TEST_PART, release_node_id: input.node ?? LAB_TEST_RELEASE,
      title: input.title, body: '', thread_type: input.kind, severity: WIRE[input.severity], severity_source: 'issue',
      status: input.status ?? 'open', archived_at: null, created_at: at, updated_at: input.version ?? version(),
      created_by: input.createdBy, author: null, author_display_name: input.raiser,
      participants: [...names].map(([user_id, name]) => ({ user_id, name, kind: 'member', avatar_url: null })),
      // As the API answers (5.13 review fix 1): the column is set only for a pin on a draft's file, and the stand-in's
      // pins all sit on release files, so it stays null; the pin row names the file version.
      pin_target: input.spot ? 'model' : null, pinned_file_version_id: null,
      message_count: 0, task_counts: { open: 0, completed: 0, scrapped: 0 }, attachments: [],
      annotations: input.spot ? [{
        id: `pin-${input.id}`, thread_id: input.id, shape: 'pin_3d', file_version_id: on, page_number: 1,
        severity: WIRE[input.severity], geometry: input.spot, created_at: at, created_by: input.createdBy, updated_at: at,
      }] : [],
    } as unknown as IssueProjectionWire
  }

  const emit = (issueId: string, kind: string, actorId: string, operationId: string) => {
    const event: DomainEventEnvelopeV1 = {
      event_id: `lab-test-event-${++events}`, dedupe_id: `lab-test-${events}`, event_type: 'issue.changed.v1',
      event_version: 1, delivery_scope: 'project', project_id: 'lab-test', organization_id: 'lab-test',
      subject_user_id: null, aggregate_type: 'thread', aggregate_id: issueId, aggregate_revision: clock,
      actor: { kind: 'interactive_user', id: actorId } as DomainEventEnvelopeV1['actor'], operation_id: operationId,
      occurred_at: now(), committed_at: now(), cursor: `c${events}`, schema_version: 1,
      payload: { thread_id: issueId, kind, part_id: LAB_TEST_PART, release_node_id: LAB_TEST_RELEASE },
    }
    // The stream answers after the command, as the server's does.
    setTimeout(() => { for (const handlers of [...streams]) handlers.onEvent(event) }, 0)
  }

  const refused = (message: string, code: string) => Object.assign(new Error(message), { code })

  const writePin = (issueId: string, position: Record<string, unknown>, expected: string | null, on = fileVersionId) => {
    const issue = issues.get(issueId)
    if (!issue) throw refused('Resource not found.', 'resource_not_found')
    if (expected !== null && issue.updated_at !== expected) {
      throw refused('The issue changed before this update could be applied.', 'thread_stale')
    }
    const row = pinRow(issue, on)
    const keys = Object.keys(position)
    const markerOnly = row && keys.length > 0 && !keys.includes('position') && keys.every((key) => CARRIED.has(key))
    const carried = row && !markerOnly
      ? Object.fromEntries([...CARRIED].filter((key) => !(key in position) && key in (row.geometry as object))
        .map((key) => [key, (row.geometry as Record<string, unknown>)[key]]))
      : {}
    const geometry = markerOnly ? { ...(row.geometry as object), ...position } : { ...carried, ...position }
    const kind = !row ? 'pin_placed' : markerOnly && 'drawings' in position ? 'pin_drawings' : 'pin_moved'
    const next = {
      ...issue, updated_at: version(), pin_target: 'model', pinned_file_version_id: null,
      // One pin per Issue: a pin placed on this model takes the place of one on the other.
      annotations: row
        ? issue.annotations!.map((each) => each === row ? { ...each, geometry, updated_at: now() } : each)
        : [...(issue.annotations ?? []).filter((each) => each.shape !== 'pin_3d'), wire({ id: issueId, title: '',
          kind: 'finding', severity: 'major', raiser: '', createdBy: LAB_TEST_ACTOR, spot: geometry, on }).annotations![0]!],
    } as IssueProjectionWire
    issues.set(issueId, next)
    return { next, kind }
  }

  const bucketOf = (issue: IssueProjectionWire) => issue.archived_at ? 'archived'
    : issue.status === 'open' || issue.status === 'in_progress' ? 'open' : 'closed'

  // Card 5.2b (3.11e): the Issues pinned on the revision's drawing, in the server's order (58.7), with the tab counts.
  /** An exact read answers the Issues of its own revision node only (R189); none given: every Issue (a file read). */
  const ofNode = (releaseNodeId: string | null | undefined) => (issue: IssueProjectionWire) =>
    !releaseNodeId || issue.release_node_id === releaseNodeId

  const onDrawingAnswer = (bucket: string, title: string, releaseNodeId?: string | null) => {
    const all = [...issues.values()].filter(ofNode(releaseNodeId))
    const count = (which: string) => all.filter((issue) => bucketOf(issue) === which).length
    return {
      threads: all.filter((issue) => bucketOf(issue) === bucket && onDrawing(issue)
        && (!title || issue.title.toLowerCase().includes(title)))
        .sort((left, right) => Number(right.thread_type === 'blocker') - Number(left.thread_type === 'blocker')
          || right.updated_at.localeCompare(left.updated_at, undefined, { numeric: true })),
      next_cursor: null,
      bucket_counts: { open: count('open'), closed: count('closed'), archived: count('archived') },
    }
  }

  const seedPin = (pin: PinView, on: string, node?: string) => {
    issues.set(pin.issueId, wire({
      ...(node ? { node } : {}),
      id: pin.issueId, title: pin.title, kind: pin.kind, severity: pin.severity, raiser: pin.raiser.name,
      createdBy: pin.canMove ? LAB_TEST_ACTOR : 'someone-else', status: pin.status === 'open' ? 'open' : 'closed', on,
      spot: {
        position: pin.position, normal: pin.normal, anchor: pin.anchor, headOffset3d: pin.headOffset3d ?? null,
        savedCut: pin.savedCut ?? null, labelOffset: { x: 0, y: 0 }, ...(pin.drawings ? { drawings: pin.drawings } : {}),
      },
    }))
  }

  const server: LabTestPinsServer = {
    fileVersionId,
    revisions,
    seed({ pinned = [], unpinned = [], onDrawing: drawn = [], older = [], olderOwn = [] }) {
      issues.clear()
      if (revisions.older) {
        for (const pin of older) seedPin(pin, revisions.older.fileVersionId)
        for (const pin of olderOwn) seedPin(pin, revisions.older.fileVersionId, revisions.older.releaseNodeId)
      }
      for (const pin of pinned) {
        issues.set(pin.issueId, wire({
          id: pin.issueId, title: pin.title, kind: pin.kind, severity: pin.severity, raiser: pin.raiser.name,
          createdBy: pin.canMove ? LAB_TEST_ACTOR : 'someone-else', status: pin.status === 'open' ? 'open' : 'closed',
          spot: {
            position: pin.position, normal: pin.normal, anchor: pin.anchor, headOffset3d: pin.headOffset3d ?? null,
            savedCut: pin.savedCut ?? null, labelOffset: { x: 0, y: 0 }, ...(pin.drawings ? { drawings: pin.drawings } : {}),
          },
        }))
      }
      for (const tile of unpinned) {
        issues.set(tile.issueId, wire({
          id: tile.issueId, title: tile.title, kind: tile.kind, severity: tile.severity, raiser: tile.raiser.name,
          createdBy: tile.canMove ? LAB_TEST_ACTOR : 'someone-else', spot: null,
        }))
      }
      for (const tile of drawn) {
        const createdBy = tile.canMove ? LAB_TEST_ACTOR : 'someone-else'
        issues.set(tile.issueId, drawingPin(wire({
          id: tile.issueId, title: tile.title, kind: tile.kind, severity: tile.severity, raiser: tile.raiser.name,
          createdBy, spot: null,
        }), createdBy))
      }
      ids = Math.max(ids, ...[...issues.keys()].map(numberOf))
      for (const handlers of [...streams]) handlers.onReconcile()
    },
    issues: () => [...issues.values()],
    publish({ title, severity, kind, spot }) {
      const id = nextId()
      const issue = wire({ id, title, kind, severity, raiser: names.get(LAB_TEST_ACTOR) ?? '', createdBy: LAB_TEST_ACTOR, spot })
      issues.set(id, issue)
      emit(id, 'pin_placed', LAB_TEST_ACTOR, `publish-${id}`)
      return issue
    },
    as(person) {
      names.set(person.id, person.name)
      const known = (issueId: string) => {
        const issue = issues.get(issueId)
        if (issue) issues.set(issueId, { ...issue, participants: [...names].map(([user_id, name]) => ({ user_id, name, kind: 'member', avatar_url: null })) } as IssueProjectionWire)
      }
      return {
        move(issueId, position, on) {
          known(issueId)
          const issue = issues.get(issueId)
          const { next, kind } = writePin(issueId, position, null, on ?? (issue && pinnedOn(issue)) ?? fileVersionId)
          emit(issueId, kind, person.id, `as-${person.id}-${clock}`)
          return next
        },
        removePin(issueId) {
          known(issueId)
          const issue = issues.get(issueId)!
          const next = { ...issue, updated_at: version(), annotations: [], pin_target: null, pinned_file_version_id: null } as IssueProjectionWire
          issues.set(issueId, next)
          emit(issueId, 'pin_removed', person.id, `as-${person.id}-${clock}`)
          return next
        },
        pinOnDrawing(issueId) {
          known(issueId)
          const next = drawingPin(issues.get(issueId)!, person.id)
          issues.set(issueId, next)
          emit(issueId, 'pin_placed', person.id, `as-${person.id}-${clock}`)
          return next
        },
        comment(issueId) {
          known(issueId)
          const issue = issues.get(issueId)!
          const next = { ...issue, updated_at: version(), message_count: (issue.message_count ?? 0) + 1 } as IssueProjectionWire
          issues.set(issueId, next)
          emit(issueId, 'commented', person.id, `as-${person.id}-${clock}`)
          return next
        },
      }
    },
    runtimes: {
      pins: ({ on = fileVersionId, releaseNodeId = null } = {}) => ({
        readPinned: async ({ bucket }) => ({
          threads: [...issues.values()].filter((issue) => pinRow(issue, on) && bucketOf(issue) === bucket
            && ofNode(releaseNodeId)(issue)),
          next_cursor: null,
        }),
        readIssue: async ({ issueId }) => {
          const issue = issues.get(issueId)
          if (!issue) throw refused('Resource not found.', 'resource_not_found')
          return issue
        },
        putPin: async ({ issueId, position, expectedVersion, operationId }) => {
          // A new pin for an Issue of another revision is refused, as the API refuses it (422; 5.11b review fix 1).
          const placing = issues.get(issueId)
          const fileNode = revisions.older?.fileVersionId === on ? revisions.older.releaseNodeId : LAB_TEST_RELEASE
          if (placing && revisions.older && !pinRow(placing, on) && placing.release_node_id !== fileNode) {
            throw refused('Place the pin on a file of this revision or on the model or drawing of one of its drafts.',
              'validation_error')
          }
          const { next, kind } = writePin(issueId, position, expectedVersion, on)
          emit(issueId, kind, LAB_TEST_ACTOR, operationId)
          return next
        },
        deleteIssue: async ({ issueId, operationId }) => {
          if (!issues.delete(issueId)) throw refused('Resource not found.', 'resource_not_found')
          emit(issueId, 'deleted', LAB_TEST_ACTOR, operationId)
        },
        deletePin: async ({ issueId, expectedVersion, operationId }) => {
          const issue = issues.get(issueId)
          if (!issue) throw refused('Resource not found.', 'resource_not_found')
          if (issue.updated_at !== expectedVersion) throw refused('The issue changed before this update could be applied.', 'thread_stale')
          const next = { ...issue, updated_at: version(), annotations: [], pin_target: null, pinned_file_version_id: null } as IssueProjectionWire
          issues.set(issueId, next)
          emit(issueId, 'pin_removed', LAB_TEST_ACTOR, operationId)
          return next
        },
        subscribe: (handlers) => {
          streams.add(handlers)
          return () => { streams.delete(handlers) }
        },
      }),
      list: ({ exact = false, on = fileVersionId, releaseNodeId = null } = {}) => ({
        readSet: async ({ set, bucket, query }) => {
          // Card 5.2b (3.11e): the on-drawing set needs an exact file of a revision (a project file has one view, CC32).
          if (set === 'on_drawing') {
            if (exact) return onDrawingAnswer(bucket, query.titleQuery?.toLowerCase() ?? '', releaseNodeId)
            throw Object.assign(refused('The on-drawing set needs an exact file of a revision.', 'validation_error'), {
              details: { field: 'pin_scope' },
            })
          }
          const title = query.titleQuery?.toLowerCase() ?? ''
          const all = [...issues.values()].filter(ofNode(releaseNodeId))
          // Card 5.2b: an Issue pinned on the revision's drawing is in no other set (the fold loses it, 3.11e).
          const inBucket = all.filter((issue) => bucketOf(issue) === bucket
            && (!title || issue.title.toLowerCase().includes(title)) && !onDrawing(issue))
          // The server's order (58.7): blockers first, then the most recently changed first.
          const ordered = inBucket.sort((left, right) => Number(right.thread_type === 'blocker') - Number(left.thread_type === 'blocker')
            || right.updated_at.localeCompare(left.updated_at, undefined, { numeric: true }))
          // Card 5.11b: a part's two revisions (the page's `&revision=N`): on the newer model an Issue pinned on the older
          // revision's is the older set's, with its revision (3.11b `pinned_on_revision`); on the older model an Issue
          // pinned on the newer one is in the fold (28.7A).
          const older = revisions.older && on === fileVersionId ? revisions.older : null
          const pinnedOlder = (issue: IssueProjectionWire) => Boolean(older && !pinRow(issue, on)
            && pinRow(issue, older.fileVersionId))
          // Card 4.12b: read as a project file (no revisions), an Issue whose pin sits on another version of the file is
          // the older set's (3.11d), not the fold's.
          const pinnedElsewhere = (issue: IssueProjectionWire) => !revisions.older && !pinRow(issue, on)
            && (issue.annotations ?? []).some((row) => row.shape === 'pin_3d')
          const inOlderSet = (issue: IssueProjectionWire) => pinnedOlder(issue) || pinnedElsewhere(issue)
          // As the API fills it (3.11d): the version number of the file version holding the pin. The stand-in's other
          // versions of a file end in their number (`lab-test-version-1`, `fv-2`); else the Issue's own number stands.
          const versionOf = (issue: IssueProjectionWire) => {
            const number = Number(/(\d+)$/.exec(pinnedOn(issue) ?? '')?.[1])
            return Number.isInteger(number) && number > 0 ? number : issue.pinned_on_version ?? null
          }
          return {
            threads: set === 'pinned' ? ordered.filter((issue) => pinRow(issue, on))
              : set === 'older_revision' ? ordered.filter(inOlderSet).map((issue) => (pinnedOlder(issue)
                ? { ...issue, pinned_on_revision: older!.revision } as IssueProjectionWire
                : { ...issue, pinned_on_version: versionOf(issue) } as IssueProjectionWire))
                : set === 'unpinned' ? ordered.filter((issue) => !pinRow(issue, on) && !inOlderSet(issue)) : [],
            next_cursor: null,
            bucket_counts: {
              open: all.filter((issue) => bucketOf(issue) === 'open').length,
              closed: all.filter((issue) => bucketOf(issue) === 'closed').length,
              archived: all.filter((issue) => bucketOf(issue) === 'archived').length,
            },
          }
        },
      }),
    },
  }
  return server
}
