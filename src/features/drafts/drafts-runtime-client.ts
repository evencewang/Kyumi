import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  readFileType,
  type CommandTransport,
  type TransportFailure,
  type WireFileType,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The drafts routes (contract §4.2, §4.3). Each reply is checked field by
 * field at run time and a reply that does not match is refused rather than
 * guessed at; each mapping reads the generated projection, so a field the
 * served schema renames or retypes fails the build.
 */

type Wire = components['schemas']

/** Someone released while the draft was open: it now goes to a later number (R41, R151). */
export interface DraftLineMoved {
  toRevision: number
  releasedRevision: number
  releasedBy: string | null
  releasedByName: string | null
  releasedAt: string | null
}

/** One open draft of a node (`DraftSummaryProjection`). */
export interface DraftSummary {
  id: string
  name: string | null
  fromRevision: number
  /** Null while more than one live draft sits on the node: the tag reads "next" (R40). */
  toRevision: number | null
  startedBy: string
  startedByName: string | null
  startedAt: string
  state: 'open' | 'in_review'
  fileCount: number
  lineMoved: DraftLineMoved | null
  /** The draft's last ask when it was sent back, else null: the Sent back window's door (R241). */
  sentBackRequestId: string | null
}

/** One file row of a draft (`DraftSlotFileProjection`): its own model or drawing, or a related row. */
export interface DraftFile {
  id: string
  slot: 'model' | 'drawing' | 'related'
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: WireFileType
  versionNumber: number
  addedAt: string
  addedBy: string
  /** Who added it, by the one name rule: null reads "Someone" (the Activity line, R176). */
  addedByName?: string | null
  /** The line typed in the Replace confirm; the Note step's seed (R37). */
  replacedLine: string | null
}

/** The from-revision's model or drawing a draft keeps by reference while its own slot is empty (R263). */
export interface DraftKeptFile {
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: WireFileType
  versionNumber: number
}

/** The from-revision's open issues and tasks, the Send step's "Still open" chips. */
export interface DraftStillOpen {
  issues: number
  tasks: number
}

/** `GET /drafts/{id}` and every draft file write's answer (`DraftProjection`). */
export interface DraftDetail extends DraftSummary {
  partId: string
  files: DraftFile[]
  keptModel: DraftKeptFile | null
  keptDrawing: DraftKeptFile | null
  pendingRequestId: string | null
  /** The replace lines joined, the Note step's seed (R37). */
  noteSeed: string
  /** The note last sent, kept for a send after a send back; empty before any send. */
  note: string
  stillOpen: DraftStillOpen
}

/** One model or drawing of an open Revision 1 (`RevisionOneFileProjection`). */
export interface RevisionOneFile {
  slot: 'model' | 'drawing'
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: WireFileType
  versionNumber: number
}

/** A Revision 1 file write's answer (`RevisionOneFilesProjection`). */
export interface RevisionOneFiles {
  partId: string
  releaseNodeId: string
  promotedCheckinId: string | null
  files: RevisionOneFile[]
}

export interface RevisionApproval {
  userId: string
  name: string | null
  approvedAt: string
}

/** One release of a node, with its record (`RevisionRecordProjection`, R82, R144). */
export interface RevisionRecord {
  releaseNodeId: string
  revisionNumber: number
  note: string | null
  /** Null on the wire since 20-uprev G1 for a release with no recorded time. */
  releasedAt: string | null
  releasedBy: string | null
  releasedByName: string | null
  approvedBy: RevisionApproval[]
  /** True for any release that carried no approver, Rev 1 and older releases included. */
  noApproval: boolean
  fromRevision: number | null
  filesEditable: boolean
}

/** `GET /parts/{id}/revisions`: releases newest first, then the open drafts, newest first. */
export interface PartRevisions {
  partId: string
  revisions: RevisionRecord[]
  drafts: DraftSummary[]
}

export interface DraftDeletion {
  draftId: string
  withdrawnRequestId: string | null
}

export interface DraftCommandIdentity {
  operationId: string
  idempotencyKey: string
}

export class DraftRuntimeError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'
  /** The envelope's details, as the transport read them (`stale_target`, `ask_ended`). */
  readonly details: unknown

  constructor(
    message: string,
    code: string,
    status: number | null = null,
    certainty: 'definite' | 'uncertain' = 'definite',
    details: unknown = null,
  ) {
    super(message)
    this.name = 'DraftRuntimeError'
    this.code = code
    this.status = status
    this.certainty = certainty
    this.details = details
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function failure(result: TransportFailure): DraftRuntimeError {
  return new DraftRuntimeError(result.message, result.code, result.status, result.certainty, result.details)
}

function invalidResponse(): never {
  throw new DraftRuntimeError('The drafts service returned an unexpected result.', 'invalid_response')
}

/** A command keeps one identity across its retries, so a retry is the same command. */
export function newDraftCommandIdentity(): DraftCommandIdentity {
  const operationId = crypto.randomUUID()
  return { operationId, idempotencyKey: operationId }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function string(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function whole(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= minimum
}

function nullableWhole(value: unknown, minimum: number): value is number | null {
  return value === null || whole(value, minimum)
}

/** Read by the up-rev client too: the request read and `stale_target` carry the same shape. */
export function readLineMoved(value: unknown): DraftLineMoved | null {
  if (value === null) return null
  if (!record(value)
    || !whole(value.to_revision, 2)
    || !whole(value.released_revision, 2)
    || !nullableString(value.released_by)
    // Optional in the schema so an older receipt replays; always sent (20-uprev G2).
    || !(value.released_by_name === undefined || nullableString(value.released_by_name))
    || !nullableString(value.released_at)) invalidResponse()
  const wire = value as Wire['LineMovedProjection']
  return {
    toRevision: wire.to_revision,
    releasedRevision: wire.released_revision,
    releasedBy: wire.released_by,
    releasedByName: wire.released_by_name ?? null,
    releasedAt: wire.released_at || null,
  }
}

function draftSummary(value: unknown): DraftSummary {
  if (!record(value)
    || !string(value.id)
    || !nullableString(value.name)
    || !whole(value.from_revision, 1)
    || !nullableWhole(value.to_revision, 2)
    || !string(value.started_by)
    || !nullableString(value.started_by_name)
    || !string(value.started_at)
    || (value.state !== 'open' && value.state !== 'in_review')
    || !whole(value.file_count, 0)
    || !('line_moved' in value)
    || !nullableString(value.sent_back_request_id)) invalidResponse()
  // A start and a rename answer the whole draft (`DraftProjection`); the
  // summary's fields are read from it.
  const wire = value as Wire['DraftSummaryProjection']
  return {
    id: wire.id,
    name: wire.name,
    fromRevision: wire.from_revision,
    toRevision: wire.to_revision,
    startedBy: wire.started_by,
    startedByName: wire.started_by_name,
    startedAt: wire.started_at,
    state: wire.state,
    fileCount: wire.file_count,
    lineMoved: readLineMoved(wire.line_moved),
    sentBackRequestId: wire.sent_back_request_id,
  }
}

/** Read by the up-rev client too: the request read lists the draft's rows in this shape. */
export function readDraftFile(value: unknown): DraftFile {
  if (!record(value)
    || !string(value.id)
    || (value.slot !== 'model' && value.slot !== 'drawing' && value.slot !== 'related')
    || !string(value.file_id)
    || !string(value.file_version_id)
    || !string(value.file_name)
    || !string(value.file_type)
    || !whole(value.version_number, 1)
    || !string(value.added_at)
    || !string(value.added_by)
    // The adder's name: a string or null (a read that predates it sends none).
    || !(value.added_by_name === undefined || nullableString(value.added_by_name))
    || !nullableString(value.replaced_line)) invalidResponse()
  const wire = value as Wire['DraftSlotFileProjection']
  return {
    id: wire.id,
    slot: wire.slot,
    fileId: wire.file_id,
    fileVersionId: wire.file_version_id,
    fileName: wire.file_name,
    fileType: readFileType(wire.file_type),
    versionNumber: wire.version_number,
    addedAt: wire.added_at,
    addedBy: wire.added_by,
    addedByName: wire.added_by_name ?? null,
    replacedLine: wire.replaced_line,
  }
}

export function readKeptFile(value: unknown): DraftKeptFile | null {
  if (value === null) return null
  if (!record(value)
    || !string(value.file_id)
    || !string(value.file_version_id)
    || !string(value.file_name)
    || !string(value.file_type)
    || !whole(value.version_number, 1)) invalidResponse()
  const wire = value as Wire['DraftInheritedFileProjection']
  return {
    fileId: wire.file_id,
    fileVersionId: wire.file_version_id,
    fileName: wire.file_name,
    fileType: readFileType(wire.file_type),
    versionNumber: wire.version_number,
  }
}

/** Read by the up-rev client too: the request read counts the same way. */
export function readStillOpen(value: unknown): DraftStillOpen {
  if (!record(value) || !whole(value.issues, 0) || !whole(value.tasks, 0)) invalidResponse()
  const wire = value as Wire['StillOpenProjection']
  return { issues: wire.issues, tasks: wire.tasks }
}

function draftDetail(value: unknown): DraftDetail {
  const summary = draftSummary(value)
  const fields = value as Record<string, unknown>
  if (!string(fields.part_id)
    || !Array.isArray(fields.files)
    || !('inherited_model' in fields)
    || !('inherited_drawing' in fields)
    || !nullableString(fields.pending_request_id)
    || typeof fields.note_seed !== 'string'
    || typeof fields.note !== 'string') invalidResponse()
  const wire = value as Wire['DraftProjection']
  return {
    ...summary,
    partId: wire.part_id,
    files: wire.files.map(readDraftFile),
    keptModel: readKeptFile(wire.inherited_model),
    keptDrawing: readKeptFile(wire.inherited_drawing),
    pendingRequestId: wire.pending_request_id,
    noteSeed: wire.note_seed,
    note: wire.note,
    stillOpen: readStillOpen(wire.still_open),
  }
}

function revisionOneFile(value: unknown): RevisionOneFile {
  if (!record(value)
    || (value.slot !== 'model' && value.slot !== 'drawing')
    || !string(value.file_id)
    || !string(value.file_version_id)
    || !string(value.file_name)
    || !string(value.file_type)
    || !whole(value.version_number, 1)) invalidResponse()
  const wire = value as Wire['RevisionOneFileProjection']
  return {
    slot: wire.slot,
    fileId: wire.file_id,
    fileVersionId: wire.file_version_id,
    fileName: wire.file_name,
    fileType: readFileType(wire.file_type),
    versionNumber: wire.version_number,
  }
}

function revisionOneFiles(value: unknown): RevisionOneFiles {
  if (!record(value)
    || !string(value.part_id)
    || !string(value.release_node_id)
    || !nullableString(value.promoted_checkin_id)
    || !Array.isArray(value.files)) invalidResponse()
  const wire = value as Wire['RevisionOneFilesProjection']
  return {
    partId: wire.part_id,
    releaseNodeId: wire.release_node_id,
    promotedCheckinId: wire.promoted_checkin_id,
    files: wire.files.map(revisionOneFile),
  }
}

function approval(value: unknown): RevisionApproval {
  if (!record(value)
    || !string(value.user_id)
    || !nullableString(value.name)
    || !string(value.approved_at)) invalidResponse()
  const wire = value as Wire['ApprovalProjection']
  return { userId: wire.user_id, name: wire.name, approvedAt: wire.approved_at }
}

function revisionRecord(value: unknown): RevisionRecord {
  if (!record(value)
    || !string(value.release_node_id)
    || !whole(value.revision_number, 1)
    || !nullableString(value.note)
    || !nullableString(value.released_at)
    || !nullableString(value.released_by)
    || !nullableString(value.released_by_name)
    || !Array.isArray(value.approved_by)
    || typeof value.no_approval !== 'boolean'
    || !nullableWhole(value.from_revision, 1)
    || typeof value.files_editable !== 'boolean') invalidResponse()
  const wire = value as Wire['RevisionRecordProjection']
  return {
    releaseNodeId: wire.release_node_id,
    revisionNumber: wire.revision_number,
    note: wire.note,
    releasedAt: wire.released_at || null,
    releasedBy: wire.released_by,
    releasedByName: wire.released_by_name,
    approvedBy: wire.approved_by.map(approval),
    noApproval: wire.no_approval,
    fromRevision: wire.from_revision,
    filesEditable: wire.files_editable,
  }
}

export async function fetchPartRevisionsRuntime(
  partId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<PartRevisions> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/parts/${encodeURIComponent(partId)}/revisions`,
    signal,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value)
    || !string(value.part_id)
    || !Array.isArray(value.revisions)
    || !Array.isArray(value.drafts)) invalidResponse()
  const wire = value as Wire['PartRevisionsProjection']
  return {
    partId: wire.part_id,
    revisions: wire.revisions.map(revisionRecord),
    drafts: wire.drafts.map(draftSummary),
  }
}

/** One draft with its files and the from-revision's model and drawing it keeps (R263). */
export async function fetchDraftRuntime(
  draftId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<DraftDetail> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/drafts/${encodeURIComponent(draftId)}`,
    signal,
  })
  if (!result.ok) throw failure(result)
  return draftDetail(result.data)
}

/**
 * Starts a draft from a picked base revision, aiming at a chosen number,
 * named at once, with no files (batch 03, Jimmy 7 and 8 Oct). Null takes the
 * server's default: the current revision, the latest plus one, no name.
 * Nothing is carried from the base; the server answers 422
 * `base_revision_invalid` and 409 `target_taken` (`details.latest`).
 */
export async function startDraftRuntime(
  input: {
    partId: string
    fromReleaseNodeId: string | null
    toRevision: number | null
    name: string | null
    identity: DraftCommandIdentity
  },
  transport: CommandTransport = defaultTransport(),
): Promise<DraftSummary> {
  const body: Wire['StartDraftCommand'] = {
    from_release_node_id: input.fromReleaseNodeId,
    to_revision: input.toRevision,
    name: input.name,
  }
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/parts/${encodeURIComponent(input.partId)}/drafts`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return draftSummary(result.data)
}

/** Names a draft; a blank name clears it (R105, R117). */
export async function renameDraftRuntime(
  input: { draftId: string; name: string | null; identity: DraftCommandIdentity },
  transport: CommandTransport = defaultTransport(),
): Promise<DraftSummary> {
  const result = await transport.request<unknown>({
    method: 'PATCH',
    path: `/drafts/${encodeURIComponent(input.draftId)}`,
    body: { name: input.name },
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return draftSummary(result.data)
}

/** Deletes a draft with its files; one in review has its ask withdrawn first (R30, R155). */
export async function deleteDraftRuntime(
  input: { draftId: string; identity: DraftCommandIdentity },
  transport: CommandTransport = defaultTransport(),
): Promise<DraftDeletion> {
  const result = await transport.request<unknown>({
    method: 'DELETE',
    path: `/drafts/${encodeURIComponent(input.draftId)}`,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  const value = result.data
  if (!record(value)
    || !string(value.draft_id)
    || !nullableString(value.withdrawn_request_id)) invalidResponse()
  const wire = value as Wire['DraftDeletionProjection']
  return { draftId: wire.draft_id, withdrawnRequestId: wire.withdrawn_request_id }
}

/**
 * Puts a file version in a draft's slot (R37, R50, R186): a model or drawing
 * replaces the draft's own, with the line typed in the Replace confirm; a
 * related one adds a row. 409 `draft_in_review` while the ask waits.
 */
export async function putDraftFileRuntime(
  input: {
    draftId: string
    slot: 'model' | 'drawing' | 'related'
    fileVersionId: string
    replacedLine: string | null
    identity: DraftCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<DraftDetail> {
  const body: Wire['PutDraftFileCommand'] = { file_version_id: input.fileVersionId }
  if (input.slot !== 'related') body.replaced_line = input.replacedLine
  const result = await transport.request<unknown>({
    method: 'PUT',
    path: `/drafts/${encodeURIComponent(input.draftId)}/files/${input.slot}`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw failure(result)
  return draftDetail(result.data)
}

/**
 * Puts a model or drawing on a node's open first revision (R223, R239, R336):
 * the version is its file's current one; 409 `revision_read_only` once that
 * revision is frozen. The number is the node's own first, which is 1 for
 * every node born before R336 and whatever it was born at since.
 */
export async function putRevisionOneFileRuntime(
  input: {
    partId: string
    revisionNumber: number
    slot: 'model' | 'drawing'
    fileVersionId: string
    identity: DraftCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<RevisionOneFiles> {
  const body: Wire['PutRevisionOneFileCommand'] = {
    slot: input.slot,
    file_version_id: input.fileVersionId,
  }
  const result = await transport.request<unknown>({
    method: 'POST',
    path: `/parts/${encodeURIComponent(input.partId)}/revisions/${input.revisionNumber}/files`,
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw failure(result)
  return revisionOneFiles(result.data)
}

/** Takes a row off a draft (R164); the file and its versions stay. */
export async function deleteDraftFileRuntime(
  input: { draftId: string; rowId: string; identity: DraftCommandIdentity },
  transport: CommandTransport = defaultTransport(),
): Promise<DraftDetail> {
  const result = await transport.request<unknown>({
    method: 'DELETE',
    path: `/drafts/${encodeURIComponent(input.draftId)}/files/${encodeURIComponent(input.rowId)}`,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return draftDetail(result.data)
}

/**
 * Takes a model or drawing off a node's open first revision (R223, R336); the
 * file and its versions stay. 409 `related_files_remain` for the last one
 * under related rows.
 */
export async function deleteRevisionOneFileRuntime(
  input: { partId: string; revisionNumber: number; fileId: string; identity: DraftCommandIdentity },
  transport: CommandTransport = defaultTransport(),
): Promise<RevisionOneFiles> {
  const result = await transport.request<unknown>({
    method: 'DELETE',
    path: `/parts/${encodeURIComponent(input.partId)}/revisions/${input.revisionNumber}/files/${encodeURIComponent(input.fileId)}`,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
  })
  if (!result.ok) throw failure(result)
  return revisionOneFiles(result.data)
}
