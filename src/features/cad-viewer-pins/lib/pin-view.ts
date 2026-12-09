/**
 * An Issue as the lab viewer draws its pin (D7, R4-1A): the Issue's
 * `pin_3d` row on the shown file version, read into the contract's
 * `PinView`. Framework-free, so every rule here is a plain test.
 */
import type { IssueProjectionWire } from '@/features/_shared'
import { initialsFor } from '@/lib/author-utils'
import type { IssueTile, PinAnchor, PinView, Severity, XYZ } from '@kyumi-ai/cad-engine'

/** Who and where the viewer shows pins for. */
export interface CadPinScope {
  /** The file version the model is (a pin sits on one file version, C7). */
  fileVersionId: string
  /** The shown revision's number (`PinView.revision`); 0 for a project file with none. */
  revisionNumber: number | null
  /** The signed-in person: the author of an Issue moves its pin (31.8A). */
  actorId: string
  /** Write access to the file: a writer moves any open Issue's pin (31.8A). */
  canWrite: boolean
  /** Issue-write access, separate from file editing; false also blocks an author's own pin. */
  canWriteIssues?: boolean
}

const WIRE_SEVERITY: Record<'crit' | 'maj' | 'min', Severity> = {
  crit: 'critical',
  maj: 'major',
  min: 'minor',
}
/**
 * A pin with no severity shows and lists as Major, as the lab reads a stored
 * pin with none (`pin-model.js` LEGACY_SEVERITY, 43.1A rung 2). D7: there is
 * no Not assessed severity.
 */
const LEGACY_SEVERITY: Severity = 'major'

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function xyz(value: unknown): XYZ | null {
  const point = record(value)
  if (!point) return null
  const { x, y, z } = point
  return typeof x === 'number' && Number.isFinite(x)
    && typeof y === 'number' && Number.isFinite(y)
    && typeof z === 'number' && Number.isFinite(z)
    ? { x, y, z }
    : null
}

/**
 * A GD&T callout's id as the pin keeps it (card 5.13, batch-1 R6 13A; 3.11f): the lab's ids and the API's are the
 * canonical lower-case uuid, and the pin routes refuse any other spelling with 422, which would fail a whole Publish
 * over the link (the 2.46 review). The app sends only this form and leaves any other out.
 */
const CALLOUT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** The callout id to send, or null (none, or not the canonical form: left out rather than refused). */
export function sendableCalloutId(value: unknown): string | null {
  return typeof value === 'string' && CALLOUT_ID.test(value) ? value : null
}

/**
 * The callout id a stored pin names (3.11f's app contract: absent, never null, on a pin with no link; read as a
 * string, since the store keeps whatever reached it). Compared as a string, as the lab counts it (2.46).
 */
function storedCalloutId(geometry: Record<string, unknown> | null): string | null {
  const value = geometry?.calloutId
  return typeof value === 'string' && value ? value : null
}

/**
 * The Issue's one pin row on this file version: the earliest `pin_3d`, by
 * creation then id, as the server's own pin filter names it.
 */
export function issuePinRow(issue: IssueProjectionWire, fileVersionId: string) {
  return (issue.annotations ?? [])
    .filter((row) => row.shape === 'pin_3d' && row.file_version_id === fileVersionId)
    .sort((left, right) => left.created_at === right.created_at
      ? left.id.localeCompare(right.id)
      : left.created_at.localeCompare(right.created_at))[0] ?? null
}

/** Open, closed or archived, as the viewer's buckets read (14.1). */
export function pinStatus(issue: Pick<IssueProjectionWire, 'status' | 'archived_at'>): PinView['status'] {
  if (issue.archived_at) return 'archived'
  return issue.status === 'open' || issue.status === 'in_progress' ? 'open' : 'closed'
}

/** The wire severity the pin command must send: the Issue's own (the server refuses another). */
export function issueWireSeverity(issue: Pick<IssueProjectionWire, 'severity' | 'pin_severity'>) {
  return issue.severity ?? issue.pin_severity ?? null
}

/**
 * Move spot, head drag and Reset head (31.8A, L43): the author or anyone with
 * write access to the file, and the Issue open. The server decides in the
 * end; this only hides what it would refuse.
 */
export function pinCanMove(issue: IssueProjectionWire, scope: Pick<CadPinScope, 'actorId' | 'canWrite' | 'canWriteIssues'>): boolean {
  if (scope.canWriteIssues === false) return false
  if (pinStatus(issue) !== 'open') return false
  const authorId = issue.created_by ?? issue.author?.id ?? null
  return scope.canWrite || (Boolean(scope.actorId) && authorId === scope.actorId)
}

/**
 * The Issue's pin on this file version as a `PinView`, or null when it has no
 * usable pin here (unpinned, pinned on another file, or a row with no spot).
 * A row with no lab anchor keeps `anchor: null` (CC51): the lab draws it in its
 * "missing" anchor state rather than dropping it.
 */
export function pinViewFromIssue(issue: IssueProjectionWire, scope: CadPinScope): PinView | null {
  return pinViewFromRow(issue, issuePinRow(issue, scope.fileVersionId), scope)
}

/**
 * Where an older tile's pin sits (3.11b, 3.11d): the revision a revision's read
 * names (`pinned_on_revision`), or on a project file the version of the file
 * (`pinned_on_version`), which the list passes as `pinnedOnRevision` with
 * `revisionWord: 'version'` (card 4.12b; 2.9b, PK3 A).
 */
function pinnedOn(issue: Pick<IssueProjectionWire, 'pinned_on_revision' | 'pinned_on_version'>): number | null {
  if (typeof issue.pinned_on_revision === 'number') return issue.pinned_on_revision
  return typeof issue.pinned_on_version === 'number' ? issue.pinned_on_version : null
}

/**
 * An Issue pinned on an older revision's model (3.11b `older_revision`, Z1b A),
 * or on an earlier version of a project file (3.11d): its pin row on that model,
 * for the tile's words; the tile reads "Pinned on rev N" ("Pinned on version N"
 * on a project file) and no head is drawn here, so it never moves here (a move
 * happens on rev N, card 5.6).
 */
export function olderRevisionView(issue: IssueProjectionWire, scope: CadPinScope): PinView | null {
  const rows = (issue.annotations ?? []).filter((row) => row.shape === 'pin_3d')
  const row = rows.find((candidate) => candidate.file_version_id === issue.pinned_file_version_id)
    ?? rows.sort((left, right) => left.created_at.localeCompare(right.created_at))[0]
    ?? null
  const view = pinViewFromRow(issue, row, scope)
  return view && pinnedOn(issue) !== null ? { ...view, canMove: false } : null
}

/**
 * A tile with no spot (D2 `IssueTile`): an Issue of the bucket with no pin on
 * this file, for the "Not pinned" fold (Z1B amended, 39 R1A).
 */
export function issueTileFromIssue(issue: IssueProjectionWire, scope: CadPinScope): IssueTile | null {
  const title = issue.title.trim()
  if (!title) return null
  const wireSeverity = issueWireSeverity(issue)
  const raiserName = (issue.author_display_name ?? issue.author?.full_name ?? '').trim()
  return {
    issueId: issue.id,
    version: issue.updated_at,
    kind: issue.thread_type,
    severity: wireSeverity ? WIRE_SEVERITY[wireSeverity] : LEGACY_SEVERITY,
    title,
    raiser: { name: raiserName, initials: initialsFor(raiserName) },
    status: pinStatus(issue),
    revision: scope.revisionNumber ?? 0,
    canMove: pinCanMove(issue, scope),
    description: issue.body,
    createdAt: issue.created_at,
  }
}

function pinViewFromRow(
  issue: IssueProjectionWire,
  row: ReturnType<typeof issuePinRow>,
  scope: CadPinScope,
): PinView | null {
  const geometry = record(row?.geometry)
  const position = xyz(geometry?.position)
  if (!row || !geometry || !position) return null
  const tile = issueTileFromIssue(issue, scope)
  if (!tile) return null
  const drawings = record(geometry.drawings)
  const cameraState = record(geometry.cameraState)
  const calloutId = storedCalloutId(geometry)
  const on = pinnedOn(issue)
  return {
    ...tile,
    ...(on !== null ? { pinnedOnRevision: on } : {}),
    position,
    normal: xyz(geometry.normal),
    anchor: record(geometry.anchor) as PinAnchor | null,
    headOffset3d: xyz(geometry.headOffset3d),
    savedCut: record(geometry.savedCut) as PinView['savedCut'],
    ...(drawings ? { drawings: drawings as unknown as NonNullable<PinView['drawings']> } : {}),
    ...(cameraState ? { cameraState: cameraState as unknown as NonNullable<PinView['cameraState']> } : {}),
    // The callout this Issue was raised from (5.13; 2.46): the lab counts the open pins that name it and draws its mark.
    ...(calloutId ? { calloutId } : {}),
  }
}

/**
 * The Issue's model pin row wherever it sits (5.13 review fix 1): the `pin_3d` row on `pinned_file_version_id` when the
 * server keeps that column (only for a pin on a draft's file), else the earliest `pin_3d` row, by creation then id. The
 * API leaves the column null for a pin on a release's own model and reads the pin row itself (its older-revision read,
 * 3.11b), so this is the row it reads.
 */
export function pinRowOf(issue: Pick<IssueProjectionWire, 'annotations' | 'pinned_file_version_id'>) {
  const rows = (issue.annotations ?? []).filter((row) => row.shape === 'pin_3d')
    .sort((left, right) => left.created_at === right.created_at
      ? left.id.localeCompare(right.id)
      : left.created_at.localeCompare(right.created_at))
  return rows.find((row) => row.file_version_id === issue.pinned_file_version_id) ?? rows[0] ?? null
}

/**
 * Where an Issue was raised from (card 5.13; batch-1 R6 13A): the callout its pin names and the file version the pin
 * sits on (its pin row's, `pinRowOf`), whose callouts hold it. Null for an Issue with no pin or no link.
 */
export function issueCalloutLink(
  issue: Pick<IssueProjectionWire, 'annotations' | 'pinned_file_version_id'>,
): { calloutId: string; fileVersionId: string } | null {
  const row = pinRowOf(issue)
  const fileVersionId = row?.file_version_id ?? null
  if (!row || !fileVersionId) return null
  const calloutId = storedCalloutId(record(row.geometry))
  return calloutId ? { calloutId, fileVersionId } : null
}

/** The pin command's `cameraState`: a camera the API keeps (`position.cameraState`, 3.11a). */
export interface PinCameraWire {
  position: XYZ
  target: XYZ
  up?: XYZ
  zoom?: number
}

/** The API's own bounds for a pin camera's numbers (`collaboration_catalog.py`, `vector` and `number`). */
const CAMERA_POINT_BOUND = 1e9
const CAMERA_ZOOM_MIN = 1e-6
const CAMERA_ZOOM_MAX = 1e6

function cameraPoint(value: unknown): XYZ | null {
  const point = xyz(value)
  return point && [point.x, point.y, point.z].every((axis) => Math.abs(axis) <= CAMERA_POINT_BOUND) ? point : null
}

/**
 * A pin's camera as the pin command takes it (card 5.21b; 3.11a, D7). Since 2.56 the package's `CameraState` always
 * has five keys (`up` and `zoom` may be null, and `projection`); the API keeps only `position`, `target`, `up` and
 * `zoom`, and refuses the whole pin with 422 "The pin camera is invalid." for any other key or a null `up` or `zoom`.
 * So: `position` and `target` as plain points, `up` only when set (and not zero), `zoom` only when set and in the API's
 * range, no `projection`. A camera with no usable position or target is null: the pin goes without one, as a pin placed
 * with no camera does. One helper for every write that carries a camera (the New issue draft, a spot, the app's pin).
 */
export function pinCameraWire(camera: unknown): PinCameraWire | null {
  const source = record(camera)
  if (!source) return null
  const position = cameraPoint(source.position)
  const target = cameraPoint(source.target)
  if (!position || !target) return null
  const up = cameraPoint(source.up)
  const zoom = source.zoom
  return {
    position,
    target,
    ...(up && (up.x !== 0 || up.y !== 0 || up.z !== 0) ? { up } : {}),
    ...(typeof zoom === 'number' && Number.isFinite(zoom) && zoom >= CAMERA_ZOOM_MIN && zoom <= CAMERA_ZOOM_MAX
      ? { zoom } : {}),
  }
}

/** The pin command's `position` body for a new spot (D7's carry rule: the server keeps the head and drawings). */
export function spotWire(spot: {
  position: XYZ
  normal: XYZ | null
  anchor: PinAnchor | null
  savedCut?: unknown
  cameraState?: unknown
  /**
   * A New issue's callout on a project file (5.13: its Publish places the pin through this command). A move leaves it
   * out and the server keeps the link (3.11f); a form that is not canonical is left out, never sent to be refused.
   */
  calloutId?: unknown
}): Record<string, unknown> {
  const calloutId = sendableCalloutId(spot.calloutId)
  // The lab's spot camera in the API's shape (5.21b): its `projection` and null `up` or `zoom` would refuse the pin.
  const cameraState = pinCameraWire(spot.cameraState)
  return {
    position: spot.position,
    normal: spot.normal,
    anchor: spot.anchor ?? null,
    savedCut: spot.savedCut ?? null,
    ...(cameraState ? { cameraState } : {}),
    ...(calloutId ? { calloutId } : {}),
  }
}

/** A value written with its keys sorted: the store (jsonb) does not keep the order they were sent in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const object = record(value)
  if (object) {
    return `{${Object.keys(object).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

/** True when two pins sit on the same spot: a refused move where nobody moved the pin is not M5A's case. */
export function sameSpot(
  left: { position: XYZ; normal: XYZ | null; anchor: PinAnchor | null },
  right: { position: XYZ; normal: XYZ | null; anchor: PinAnchor | null },
): boolean {
  return canonical([left.position, left.normal, left.anchor]) === canonical([right.position, right.normal, right.anchor])
}
