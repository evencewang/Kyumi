import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  readFileType,
  validRevisionTags,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import { PART_RELEASE_REASONS } from './types'

import type {
  StructureDraftState,
  StructureReadDefinition,
  StructureReadUsage,
  StructureRevisionFiles,
} from './lib/occurrences'
import type {
  Part,
  PartCommandIdentity,
  PartLaneNode,
  PartRevisionLane,
  PartMember,
  PartMemberRole,
  PartNode,
  PartPinnedChild,
  PartSummary,
} from './types'

const MEMBER_ROLES = new Set<PartMemberRole>(['drawing', 'model'])
const NODE_KINDS = new Set(['change', 'release'])
const STRUCTURE_SNAPSHOT_STATES = new Set(['captured', 'unavailable', 'initial_open', 'not_applicable'])
const CHANGE_PATHS = new Set(['fast', 'governed'])
const RELEASE_REASONS = new Set<string>(PART_RELEASE_REASONS)
const RELATED_CLASSIFICATIONS = new Set([
  'analysis', 'test', 'datasheet', 'photo', 'document', 'others',
])

export type ReleaseStructureSnapshot = components['schemas']['ReleaseStructureSnapshotProjection']

/** The one scoped, lazy historical graph read; no live-tree or pin inference. */
export async function fetchReleaseStructureSnapshotRuntime(
  partId: string,
  revisionNumber: number,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ReleaseStructureSnapshot> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/parts/${encodeURIComponent(partId)}/revisions/${revisionNumber}/structure`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const value = result.data
  if (!isRecord(value) || !isString(value.release_node_id) || !isString(value.root_part_id)) invalidResponse()
  if (value.state === 'initial_open') return value as ReleaseStructureSnapshot
  if (value.state === 'unavailable' && value.reason === 'legacy_uncaptured') return value as ReleaseStructureSnapshot
  if (value.state !== 'captured' || !isString(value.captured_at)
    || !Array.isArray(value.definitions) || !Array.isArray(value.usages)) invalidResponse()
  for (const definition of value.definitions) {
    if (!isRecord(definition) || !isString(definition.part_id)
      || !isString(definition.name) || !isNullableString(definition.part_number)
      || !['part', 'assembly'].includes(String(definition.kind))
      || typeof definition.deleted !== 'boolean') invalidResponse()
  }
  for (const usage of value.usages) {
    if (!isRecord(usage) || !isString(usage.usage_id)
      || !isString(usage.parent_assembly_part_id) || !isString(usage.child_part_id)
      || !Number.isInteger(usage.quantity) || (usage.quantity as number) < 1
      || (usage.quantity as number) > 2147483647
      || !Number.isInteger(usage.usage_row_version) || (usage.usage_row_version as number) < 1
      || !isNullableString(usage.occurrence_name)
      || !isNullableString(usage.reference_designator)
      || !Array.isArray(usage.local_transform)
      || !usage.local_transform.every((number: unknown) => typeof number === 'number' && Number.isFinite(number))
      || !Number.isInteger(usage.sort_order)) invalidResponse()
  }
  return value as ReleaseStructureSnapshot
}

export class PartRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'PartRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): PartRuntimeError {
  return new PartRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new PartRuntimeError(
    'The part service returned an unexpected result.',
    'invalid_response',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value))
}

function isNullableTimestamp(value: unknown): value is string | null {
  return value === null || isTimestamp(value)
}

const PART_KINDS = new Set(['part', 'assembly'])

function isRevisionNumber(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1
}

function isNullableRevisionNumber(value: unknown): value is number | null {
  return value === null || isRevisionNumber(value)
}

function member(value: unknown): PartMember {
  if (!isRecord(value)
    || !isString(value.file_id)
    || !MEMBER_ROLES.has(value.role as PartMemberRole)
    || !isString(value.file_name)
    || !isString(value.file_type)
    || !isNullableString(value.current_version_id)
    || !isNullableString(value.added_by)
    || !isString(value.added_at)) invalidResponse()
  return {
    fileId: value.file_id,
    role: value.role as PartMemberRole,
    fileName: value.file_name,
    fileType: readFileType(value.file_type),
    currentVersionId: value.current_version_id,
    addedBy: value.added_by,
    addedAt: value.added_at,
  }
}

function isNullableSizeBytes(value: unknown): value is number | null {
  return value === null
    || (typeof value === 'number' && Number.isInteger(value) && value >= 0)
}

function checkinFile(value: unknown) {
  if (!isRecord(value)
    || !isString(value.file_id)
    || !isString(value.file_version_id)
    || !MEMBER_ROLES.has(value.role as PartMemberRole)
    || !isString(value.content_hash)
    || !/^[0-9a-f]{64}$/.test(value.content_hash)
    || !isString(value.file_name)
    || !isString(value.file_type)
    || !Number.isInteger(value.version_number)
    || (value.version_number as number) < 1
    || !isString(value.mime_type)
    || !isTimestamp(value.created_at)
    || !isNullableTimestamp(value.file_deleted_at)) invalidResponse()
  // API-owned projection (#63): the persisted size and uploader identity for
  // this exact file version, straight from the check-in read. `can_download`
  // is projected only when the backend derives download authority — absent
  // reads as null (no capability), a contradictory value is a contract break.
  const sizeBytes = value.size_bytes === undefined ? null : value.size_bytes
  const uploadedBy = value.uploaded_by === undefined ? null : value.uploaded_by
  const uploaderName = value.uploader_name === undefined ? null : value.uploader_name
  const canDownload = value.can_download === undefined ? null : value.can_download
  if (!isNullableSizeBytes(sizeBytes)
    || !isNullableString(uploadedBy)
    || !isNullableString(uploaderName)
    || !(canDownload === null || typeof canDownload === 'boolean')) invalidResponse()
  return {
    fileId: value.file_id,
    fileVersionId: value.file_version_id,
    role: value.role as PartMemberRole,
    contentHash: value.content_hash,
    fileName: value.file_name,
    fileType: readFileType(value.file_type),
    versionNumber: value.version_number as number,
    mimeType: value.mime_type,
    createdAt: value.created_at,
    fileDeletedAt: value.file_deleted_at,
    sizeBytes,
    uploadedBy,
    uploaderName,
    canDownload,
  }
}

/** One active Related association of the exact Check-in (#64), API-projected. */
function relatedFile(value: unknown) {
  if (!isRecord(value)
    || !isString(value.association_id)
    || !isString(value.file_id)
    || !isString(value.file_version_id)
    || !RELATED_CLASSIFICATIONS.has(String(value.classification))
    || !isString(value.file_name)
    || !isString(value.file_type)
    || !Number.isInteger(value.version_number)
    || (value.version_number as number) < 1
    || !isString(value.mime_type)
    || !Number.isInteger(value.size_bytes)
    || (value.size_bytes as number) < 0
    || !isNullableString(value.uploaded_by)
    || !isNullableString(value.uploader_name)
    || !isString(value.associated_by)
    || !isTimestamp(value.associated_at)
    || !isString(value.associated_operation_id)
    || !isNullableTimestamp(value.file_deleted_at)
    || !(value.can_download === null || typeof value.can_download === 'boolean')) invalidResponse()
  return {
    associationId: value.association_id,
    fileId: value.file_id,
    fileVersionId: value.file_version_id,
    classification: value.classification as 'analysis' | 'test' | 'datasheet' | 'photo' | 'document' | 'others',
    fileName: value.file_name,
    fileType: readFileType(value.file_type),
    versionNumber: value.version_number as number,
    mimeType: value.mime_type,
    sizeBytes: value.size_bytes as number,
    uploadedBy: value.uploaded_by,
    uploaderName: value.uploader_name,
    associatedBy: value.associated_by,
    associatedAt: value.associated_at,
    associatedOperationId: value.associated_operation_id,
    fileDeletedAt: value.file_deleted_at,
    canDownload: value.can_download,
  }
}

function checkin(value: unknown) {
  if (!isRecord(value)
    || !isString(value.id)
    || !Number.isInteger(value.seq)
    || (value.seq as number) < 1
    || typeof value.note !== 'string'
    || !isString(value.checked_in_by)
    || !isNullableString(value.author_name)
    || !isString(value.checked_in_at)
    || !isNullableString(value.proposed_part_number)
    || (value.tags !== undefined && !validRevisionTags(value.tags))
    || !Array.isArray(value.files)
    || (value.related_files !== undefined && !Array.isArray(value.related_files))
    || !(value.review_summary === null || isRecord(value.review_summary))) invalidResponse()
  return {
    id: value.id,
    seq: value.seq as number,
    note: value.note,
    checkedInBy: value.checked_in_by,
    authorName: value.author_name,
    checkedInAt: value.checked_in_at,
    proposedPartNumber: value.proposed_part_number,
    tags: value.tags === undefined ? [] : value.tags,
    files: value.files.map(checkinFile),
    // The separate Related group (#64): active supplemental associations of
    // this exact Check-in, projected by the same read. Tolerated as absent on
    // an older API, decoded and validated when present.
    relatedFiles: Array.isArray(value.related_files)
      ? value.related_files.map(relatedFile)
      : [],
    reviewSummary: value.review_summary,
  }
}

function pinnedChild(value: unknown): PartPinnedChild {
  if (!isRecord(value)) invalidResponse()
  const usageId = value.usage_id === undefined ? null : value.usage_id
  const occurrenceName = value.occurrence_name === undefined ? null : value.occurrence_name
  const referenceDesignator = value.reference_designator === undefined
    ? null
    : value.reference_designator
  const localTransform = value.local_transform === undefined ? null : value.local_transform
  const sortOrder = value.sort_order === undefined ? null : value.sort_order
  const usageRowVersion = value.usage_row_version === undefined
    ? null
    : value.usage_row_version
  if (!isString(value.child_part_id)
    || !isString(value.child_name)
    || !PART_KINDS.has(String(value.child_kind))
    || !isNullableString(value.child_part_number)
    || !isString(value.child_release_node_id)
    || !isNullableRevisionNumber(value.child_revision_number)
    || !isNullableString(value.child_deleted_at)
    || !isNullableString(usageId)
    || !isNullableString(occurrenceName)
    || !isNullableString(referenceDesignator)
    || !(localTransform === null
      || (Array.isArray(localTransform)
        && localTransform.length === 16
        && localTransform.every((entry) => typeof entry === 'number' && Number.isFinite(entry))))
    || !(sortOrder === null || (Number.isInteger(sortOrder) && (sortOrder as number) >= 0))
    || !(usageRowVersion === null
      || (Number.isInteger(usageRowVersion) && (usageRowVersion as number) >= 1))) invalidResponse()
  return {
    childPartId: value.child_part_id,
    childName: value.child_name,
    childKind: value.child_kind as PartPinnedChild['childKind'],
    childPartNumber: value.child_part_number,
    childReleaseNodeId: value.child_release_node_id,
    childRevisionNumber: value.child_revision_number as number | null,
    childDeletedAt: value.child_deleted_at,
    usageId,
    occurrenceName,
    referenceDesignator,
    localTransform: localTransform as number[] | null,
    sortOrder: sortOrder as number | null,
    usageRowVersion: usageRowVersion as number | null,
  }
}

function node(value: unknown): PartNode {
  if (!isRecord(value)
    || !isString(value.id)
    || !NODE_KINDS.has(String(value.kind))
    || !isNullableString(value.parent_id)
    || !isNullableString(value.label)
    || !isString(value.state)
    || !STRUCTURE_SNAPSHOT_STATES.has(String(value.structure_snapshot_state))
    || !(value.path === null || CHANGE_PATHS.has(String(value.path)))
    || !isNullableString(value.based_on_release_id)
    || !isNullableRevisionNumber(value.revision_number)
    // Set-checked like every other enum in this file, rather than accepted as
    // any string and cast. A reason the client does not know must surface as a
    // contract break, not reach a label lookup and render blank.
    || !(value.release_reason === null || RELEASE_REASONS.has(String(value.release_reason)))
    || !Array.isArray(value.pinned_children)
    || !isNullableString(value.promoted_checkin_id)
    || !isNullableString(value.incorporates_node_id)
    || !isNullableString(value.released_at)
    || !isNullableString(value.released_by)
    || !isNullableString(value.archived_at)
    || !isNullableString(value.archive_reason)
    || !isNullableString(value.created_by)
    || !isNullableString(value.author_name)
    || !isString(value.created_at)
    || !isString(value.updated_at)
    || !Array.isArray(value.checkins)) invalidResponse()
  return {
    id: value.id,
    kind: value.kind as PartNode['kind'],
    parentId: value.parent_id,
    label: value.label,
    state: value.state,
    structureSnapshotState: value.structure_snapshot_state as PartNode['structureSnapshotState'],
    path: value.path as PartNode['path'],
    basedOnReleaseId: value.based_on_release_id,
    revisionNumber: value.revision_number as number | null,
    releaseReason: value.release_reason as PartNode['releaseReason'],
    pinnedChildren: value.pinned_children.map(pinnedChild),
    promotedCheckinId: value.promoted_checkin_id,
    incorporatesNodeId: value.incorporates_node_id,
    releasedAt: value.released_at,
    releasedBy: value.released_by,
    archivedAt: value.archived_at,
    archiveReason: value.archive_reason,
    createdBy: value.created_by,
    authorName: value.author_name,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    checkins: value.checkins.map(checkin),
  }
}

function partSummary(value: unknown, expectedProjectId?: string): PartSummary {
  if (!isRecord(value)
    || !isString(value.id)
    || !/^[1-9][0-9]{0,18}$/.test(String(value.identity_version ?? ''))
    || !isString(value.project_id)
    || (expectedProjectId && value.project_id !== expectedProjectId)
    || !isString(value.name)
    || !PART_KINDS.has(String(value.kind))
    || !isNullableString(value.parent_part_id)
    || !isNullableString(value.part_number)
    || !isNullableString(value.current_release_id)
    || !isNullableString(value.created_by)
    || !isString(value.created_at)
    || !isString(value.updated_at)
    || !Array.isArray(value.members)) invalidResponse()
  return {
    id: value.id,
    identityVersion: value.identity_version as string,
    projectId: value.project_id,
    name: value.name,
    kind: value.kind as PartSummary['kind'],
    parentPartId: value.parent_part_id,
    partNumber: value.part_number,
    currentReleaseId: value.current_release_id,
    createdBy: value.created_by,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    members: value.members.map(member),
  }
}

function part(value: unknown, expectedPartId: string): Part {
  const summary = partSummary(value)
  if (!isRecord(value)
    || summary.id !== expectedPartId
    || !(value.current_release === null || isRecord(value.current_release))
    || !Array.isArray(value.nodes)) invalidResponse()

  const release = value.current_release
  if (release && (!isString(release.id)
    || !isNullableString(release.label)
    || !isRevisionNumber(release.revision_number)
    || !isString(release.state)
    || !isString(release.released_at)
    || !isNullableString(release.released_by)
    || !isNullableString(release.promoted_checkin_id))) invalidResponse()

  return {
    ...summary,
    currentRelease: release ? {
      id: release.id as string,
      label: release.label as string | null,
      revisionNumber: release.revision_number as number,
      state: release.state as string,
      releasedAt: release.released_at as string,
      releasedBy: release.released_by as string | null,
      promotedCheckinId: release.promoted_checkin_id as string | null,
    } : null,
    nodes: value.nodes.map(node),
  }
}

export function newPartCommandIdentity(): PartCommandIdentity {
  const operationId = crypto.randomUUID()
  return { operationId, idempotencyKey: operationId }
}

export async function fetchPartRuntime(
  partId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<Part> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/parts/${encodeURIComponent(partId)}`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return part(result.data, partId)
}

export async function fetchProjectPartsRuntime(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<PartSummary[]> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(projectId)}/parts`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!Array.isArray(result.data)) invalidResponse()
  return result.data.map((value) => partSummary(value, projectId))
}

/**
 * Absent ⇒ unknown, a wrong shape ⇒ a rejected response.
 *
 * The distinction is a deployment one. A browser can be live against an API
 * that predates a field it learned to read, and refusing the whole tree over
 * one missing count trades a working structure panel for an error box. A
 * *present* count that is not a whole number ≥ 0 is a different thing — that is
 * the API contradicting itself, and it should be loud.
 */
function optionalCount(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || (value as number) < 0) return undefined
  return value as number
}

function laneNode(value: unknown): PartLaneNode {
  if (!isRecord(value)
    || !isString(value.id)
    || !isString(value.kind)
    || !isNullableString(value.parent_id)
    || !isNullableString(value.label)
    || !isNullableString(value.state)
    || !STRUCTURE_SNAPSHOT_STATES.has(String(value.structure_snapshot_state))
    || !isNullableRevisionNumber(value.revision_number)
    || !isNullableString(value.incorporates_node_id)
    || !isNullableString(value.promoted_checkin_id)
    || !isNullableString(value.archived_at)
    || !isString(value.created_at)
    || !Array.isArray(value.checkins)) invalidResponse()
  return {
    id: value.id,
    kind: value.kind as PartLaneNode['kind'],
    parentId: value.parent_id,
    label: value.label,
    state: value.state ?? '',
    structureSnapshotState: value.structure_snapshot_state as PartLaneNode['structureSnapshotState'],
    revisionNumber: value.revision_number as number | null,
    incorporatesNodeId: value.incorporates_node_id,
    promotedCheckinId: value.promoted_checkin_id,
    archivedAt: value.archived_at,
    createdAt: value.created_at,
    // Objects, not ids. `derivePartTreeEdges` types `checkins` optional, so a
    // flatter shape here would leave it undefined and silently drop every
    // check-in-to-release promotion edge with no type error anywhere.
    checkins: value.checkins.map((checkin) => {
      if (!isRecord(checkin) || !isString(checkin.id)) invalidResponse()
      return { id: checkin.id }
    }),
  }
}

function revisionLane(value: unknown): PartRevisionLane {
  if (!isRecord(value)
    || !isString(value.part_id)
    || !Array.isArray(value.nodes)) invalidResponse()
  return { partId: value.part_id, nodes: value.nodes.map(laneNode) }
}

const UUID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isUuid(value: unknown): value is string {
  return isString(value) && UUID_ID.test(value)
}

export interface StructureReadPin {
  releaseNodeId: string
  quantity: number
  usageId: string
  parentAssemblyPartId: string
  childPartId: string
  childReleaseNodeId: string
  occurrenceName: string | null
  referenceDesignator: string | null
  localTransform: number[]
  sortOrder: number
  usageRowVersion: number
}

interface ProductStructureReadBase {
  guestScope?: boolean
  roots?: { shareLinkId: string; partId: string; releaseNodeId: string | null; draftId: string | null }[]
  rootPartId: string
  structureVersion: string
  definitions: StructureReadDefinition[]
  usages: StructureReadUsage[]
  pins: StructureReadPin[]
}

/** The normalized authorized Product Structure read, camel-cased (change 4). */
export interface ProductStructureRead extends ProductStructureReadBase {
  revisions: PartRevisionLane[]
}

export interface ProductStructureReadWithoutRevisions
  extends ProductStructureReadBase {
  revisions: null
}

export interface ProductStructureReadOptions {
  includeRevisions?: boolean
}

function structureDefinition(value: unknown): StructureReadDefinition {
  if (!isRecord(value)
    || !isString(value.part_id)
    || !/^[1-9][0-9]{0,18}$/.test(String(value.identity_version ?? ''))
    || !PART_KINDS.has(String(value.kind))
    || !isString(value.name)
    || !isNullableString(value.part_number)
    || !isNullableString(value.current_release_id)
    || !isNullableRevisionNumber(value.revision_number)
    || !isNullableString(value.released_at)
    || typeof value.has_open_change !== 'boolean'
    || typeof value.archived !== 'boolean'
    || typeof value.unplaced !== 'boolean') invalidResponse()
  const memberFileCount = optionalCount(value.member_file_count)
  const productOccurrenceCount = optionalCount(value.product_occurrence_count)
  const directUsageCount = optionalCount(value.direct_usage_count)
  const distinctParentCount = optionalCount(value.distinct_parent_count)
  const productUsageStatus = value.product_usage_status === undefined
    ? null
    : value.product_usage_status
  const usedInUnplacedAssembly = value.used_in_unplaced_assembly === undefined
    ? null
    : value.used_in_unplaced_assembly
  const archiveEligible = value.archive_eligible === undefined
    ? false
    : value.archive_eligible
  const archiveBlockerCodes = value.archive_blocker_codes === undefined
    ? []
    : value.archive_blocker_codes
  const drafts = structureDrafts(value.drafts)
  const openBlockerCount = wholeCount(value.open_blocker_count)
  const openIssueCount = wholeCount(value.open_issue_count)
  const revisionFiles = structureRevisionFiles(value.revision_files)
  if (memberFileCount === undefined
    || productOccurrenceCount === undefined
    || directUsageCount === undefined
    || distinctParentCount === undefined
    || !(productUsageStatus === null
      || ['in_product', 'not_used_in_product', 'redacted'].includes(String(productUsageStatus)))
    || !(usedInUnplacedAssembly === null || typeof usedInUnplacedAssembly === 'boolean')
    || typeof archiveEligible !== 'boolean'
    || !Array.isArray(archiveBlockerCodes)
    || !archiveBlockerCodes.every((code) => isString(code))) invalidResponse()
  return {
    partId: value.part_id,
    identityVersion: value.identity_version as string,
    kind: value.kind as StructureReadDefinition['kind'],
    name: value.name,
    partNumber: value.part_number,
    currentReleaseId: value.current_release_id,
    revisionNumber: value.revision_number as number | null,
    releasedAt: value.released_at,
    hasOpenChange: value.has_open_change,
    memberFileCount,
    archived: value.archived,
    unplaced: value.unplaced,
    productUsageStatus: productUsageStatus as StructureReadDefinition['productUsageStatus'],
    productOccurrenceCount,
    directUsageCount,
    distinctParentCount,
    usedInUnplacedAssembly,
    archiveEligible,
    archiveBlockerCodes: archiveBlockerCodes as string[],
    drafts,
    openBlockerCount,
    openIssueCount,
    ...(revisionFiles ? { revisionFiles } : {}),
    ...(typeof value.files_editable === 'boolean' ? { filesEditable: value.files_editable } : {}),
  }
}

// Which files the node's current revision holds (01g), or the revision a place
// shows (01g-8): the stage's Open 3D and Open 2D. An older read without the
// field says nothing, and the stage keeps the open row a part's card always had.
function structureRevisionFiles(value: unknown): StructureRevisionFiles | null {
  if (value === undefined) return null
  if (!isRecord(value)
    || !(value.model === undefined || value.model === null
      || value.model === 'ready' || value.model === 'converting' || value.model === 'failed')
    || !(value.drawing === undefined || typeof value.drawing === 'boolean')) invalidResponse()
  return {
    model: (value.model ?? null) as StructureRevisionFiles['model'],
    drawing: value.drawing === true,
  }
}

// The card's status (20-uprev, R118, R327): the node's live drafts, each with
// its sent-back ask, and its open Blockers, and each place's. An older read
// without the drafts reads none.
function structureDrafts(value: unknown): StructureDraftState[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) invalidResponse()
  return value.map((draft) => {
    if (!isRecord(draft)
      || !isString(draft.id)
      || (draft.state !== 'open' && draft.state !== 'in_review')
      || !isNullableString(draft.sent_back_request_id)
      || (draft.to_revision !== undefined && draft.to_revision !== null
        && (typeof draft.to_revision !== 'number' || !Number.isInteger(draft.to_revision)))) invalidResponse()
    return {
      id: draft.id,
      state: draft.state,
      sentBackRequestId: draft.sent_back_request_id,
      ...(typeof draft.to_revision === 'number' ? { toRevision: draft.to_revision } : {}),
    }
  })
}

/** A count the server sends: absent reads 0, anything but a whole one refuses. */
function wholeCount(value: unknown): number {
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) invalidResponse()
  return value
}

function structureUsage(value: unknown): StructureReadUsage {
  // UUID-shaped, not merely strings: usage ids become row keys and URL
  // segments, and the codec's serializer refuses anything else.
  if (!isRecord(value)
    || !isUuid(value.usage_id)
    || !isUuid(value.parent_assembly_part_id)
    || !isUuid(value.child_part_id)
    || !Number.isInteger(value.quantity)
    || (value.quantity as number) < 1
    || (value.quantity as number) > 2147483647
    || !isNullableString(value.occurrence_name)
    || !isNullableString(value.reference_designator)
    || !Array.isArray(value.local_transform)
    || value.local_transform.length !== 16
    || !value.local_transform.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
    || !Number.isInteger(value.sort_order)
    || !Number.isInteger(value.row_version)
    || !(value.pinned_release_node_id === null || isUuid(value.pinned_release_node_id))
    || !(value.shown_release_node_id === null || isUuid(value.shown_release_node_id))
    || !isNullableRevisionNumber(value.shown_revision_number)) invalidResponse()
  const shownRevisionFiles = structureRevisionFiles(value.shown_revision_files)
  return {
    usageId: value.usage_id,
    quantity: value.quantity as number,
    parentAssemblyPartId: value.parent_assembly_part_id,
    childPartId: value.child_part_id,
    occurrenceName: value.occurrence_name,
    referenceDesignator: value.reference_designator,
    localTransform: value.local_transform as number[],
    sortOrder: value.sort_order as number,
    rowVersion: value.row_version as number,
    pinnedReleaseNodeId: value.pinned_release_node_id as string | null,
    shownReleaseNodeId: value.shown_release_node_id as string | null,
    shownRevisionNumber: value.shown_revision_number as number | null,
    openBlockerCount: wholeCount(value.open_blocker_count),
    openIssueCount: wholeCount(value.open_issue_count),
    ...(shownRevisionFiles ? { shownRevisionFiles } : {}),
  }
}

function structurePin(value: unknown): StructureReadPin {
  if (!isRecord(value)
    || !Number.isInteger(value.quantity)
    || (value.quantity as number) < 1
    || (value.quantity as number) > 2147483647
    || !isUuid(value.release_node_id)
    || !isUuid(value.usage_id)
    || !isUuid(value.parent_assembly_part_id)
    || !isUuid(value.child_part_id)
    || !isUuid(value.child_release_node_id)
    || !isNullableString(value.occurrence_name)
    || !isNullableString(value.reference_designator)
    || !Array.isArray(value.local_transform)
    || value.local_transform.length !== 16
    || !value.local_transform.every(
      (entry) => typeof entry === 'number' && Number.isFinite(entry),
    )
    || !Number.isInteger(value.sort_order)
    || !Number.isInteger(value.usage_row_version)) invalidResponse()
  return {
    releaseNodeId: value.release_node_id,
    quantity: value.quantity as number,
    usageId: value.usage_id,
    parentAssemblyPartId: value.parent_assembly_part_id,
    childPartId: value.child_part_id,
    childReleaseNodeId: value.child_release_node_id,
    occurrenceName: value.occurrence_name,
    referenceDesignator: value.reference_designator,
    localTransform: value.local_transform as number[],
    sortOrder: value.sort_order as number,
    usageRowVersion: value.usage_row_version as number,
  }
}

export function fetchProductStructureRuntime(
  projectId: string,
  signal?: AbortSignal,
  transport?: CommandTransport,
  options?: ProductStructureReadOptions & { includeRevisions?: true },
): Promise<ProductStructureRead>
export function fetchProductStructureRuntime(
  projectId: string,
  signal: AbortSignal | undefined,
  transport: CommandTransport | undefined,
  options: ProductStructureReadOptions & { includeRevisions: false },
): Promise<ProductStructureReadWithoutRevisions>

export async function fetchProductStructureRuntime(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
  options: ProductStructureReadOptions = {},
): Promise<ProductStructureRead | ProductStructureReadWithoutRevisions> {
  const includeRevisions = options.includeRevisions !== false
  const result = await transport.request<unknown>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(projectId)}/product-structure${
      includeRevisions ? '?include=revisions' : ''
    }`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data)
    || !isString(result.data.root_part_id)
    || !isString(result.data.structure_version)
    || !Array.isArray(result.data.definitions)
    || !Array.isArray(result.data.usages)
    || !Array.isArray(result.data.pins)) invalidResponse()
  // This request always asks for revisions, so a response without them is
  // broken rather than old, and degrading would smear one bad response into N
  // per-Part "History unavailable" lanes.
  if (includeRevisions && !Array.isArray(result.data.revisions)) invalidResponse()
  if (!includeRevisions
    && result.data.revisions != null
    && !Array.isArray(result.data.revisions)) invalidResponse()
  const roots = result.data.guest_scope === true ? result.data.roots : undefined
  if (roots !== undefined && (!Array.isArray(roots) || !roots.every((root) => (
    isRecord(root) && isString(root.share_link_id) && isString(root.part_id)
      && (root.release_node_id === null || isString(root.release_node_id))
      && (root.draft_id === null || isString(root.draft_id))
  )))) invalidResponse()
  if (result.data.guest_scope === true && (!Array.isArray(roots) || roots.length === 0)) invalidResponse()
  return {
    ...(result.data.guest_scope === true ? {
      guestScope: true,
      roots: (roots as Record<string, unknown>[]).map((root) => ({
        shareLinkId: root.share_link_id as string,
        partId: root.part_id as string,
        releaseNodeId: root.release_node_id as string | null,
        draftId: root.draft_id as string | null,
      })),
    } : {}),
    rootPartId: result.data.root_part_id,
    structureVersion: result.data.structure_version,
    definitions: result.data.definitions.map(structureDefinition),
    usages: result.data.usages.map(structureUsage),
    pins: result.data.pins.map(structurePin),
    revisions: Array.isArray(result.data.revisions)
      ? result.data.revisions.map(revisionLane)
      : null,
  }
}
