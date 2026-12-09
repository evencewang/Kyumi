import type { components } from '@/features/_shared'

export type ViewerIssuePublishCommand = components['schemas']['PlacePinCommand']
export type ViewerIssuePublicationResult = components['schemas']['ThreadProjection']

export interface ViewerIssuePublicationTarget {
  actorId: string
  organizationId: string
  projectId: string
  partId: string
  releaseNodeId: string
  revisionNumber: number
  draftId: string | null
  fileVersionId: string
  dimension: '2d' | '3d'
  contextKey: string
  operationEpoch: number
  selectedIssueId: string | null
}

export interface ViewerIssuePublicationComposer {
  kind: ViewerIssuePublishCommand['thread_type']
  title: string
  body: string
  severity: ViewerIssuePublishCommand['severity']
  mentions: readonly string[]
}

export type ViewerIssuePreparationFileState =
  | 'selected'
  | 'hashing'
  | 'reserved'
  | 'uploading'
  | 'ready'
  | 'failed'

export interface ViewerIssuePreparationFile {
  localId: string
  file: File
  checksumSha256: string | null
  stageFileId: string | null
  state: ViewerIssuePreparationFileState
  reserveOperationId: string
  renewOperationId: string
  finalizeOperationId: string
  error: string | null
}

export interface ViewerIssuePublicationPreparation {
  composerId: string
  createOperationId: string
  cancelOperationId: string
  stageId: string | null
  stageState: 'open' | 'cancelled' | 'expired' | 'adopted' | null
  files: readonly ViewerIssuePreparationFile[]
  uncertain: boolean
  error: string | null
}

export type ViewerIssuePublicationStatus =
  | 'preparing'
  | 'ready'
  | 'publishing'
  | 'unresolved'
  | 'succeeded'
  | 'definite_noncommit'

export interface PendingIssuePublicationRecord {
  key: string
  operationId: string
  inputFingerprint: string
  target: Readonly<ViewerIssuePublicationTarget>
  composer: Readonly<ViewerIssuePublicationComposer>
  geometry: Readonly<Record<string, unknown>>
  preparation: Readonly<ViewerIssuePublicationPreparation>
  publishRequest: Readonly<ViewerIssuePublishCommand> | null
  requestFingerprint: string | null
  status: ViewerIssuePublicationStatus
  result: Readonly<ViewerIssuePublicationResult> | null
  error: string | null
  opened: boolean
}

type Listener = () => void

const records = new Map<string, PendingIssuePublicationRecord>()
const listeners = new Set<Listener>()
let revision = 0

function freezeValue<T>(value: T): T {
  if (!value || typeof value !== 'object') return value
  if (typeof File !== 'undefined' && value instanceof File) return value
  if (Object.isFrozen(value)) return value
  if (Array.isArray(value)) {
    for (const item of value) freezeValue(item)
    return Object.freeze(value) as T
  }
  for (const item of Object.values(value as Record<string, unknown>)) freezeValue(item)
  return Object.freeze(value)
}

function cloneJson<T>(value: T): T {
  return structuredClone(value)
}

function emit(): void {
  revision += 1
  for (const listener of listeners) listener()
}

export function pendingIssuePublicationKey(
  actorId: string,
  organizationId: string,
  operationId: string,
): string {
  return JSON.stringify([actorId, organizationId, operationId])
}

export function sameViewerIssuePublicationTarget(
  left: ViewerIssuePublicationTarget,
  right: ViewerIssuePublicationTarget,
): boolean {
  return left.actorId === right.actorId
    && left.organizationId === right.organizationId
    && left.projectId === right.projectId
    && left.partId === right.partId
    && left.releaseNodeId === right.releaseNodeId
    && left.revisionNumber === right.revisionNumber
    && left.draftId === right.draftId
    && left.fileVersionId === right.fileVersionId
    && left.dimension === right.dimension
    && left.contextKey === right.contextKey
    && left.operationEpoch === right.operationEpoch
    && left.selectedIssueId === right.selectedIssueId
}

export function createPendingIssuePublicationRecord(input: {
  operationId: string
  inputFingerprint: string
  target: ViewerIssuePublicationTarget
  composer: ViewerIssuePublicationComposer
  geometry: Record<string, unknown>
  preparation: ViewerIssuePublicationPreparation
}): PendingIssuePublicationRecord {
  return freezeValue({
    key: pendingIssuePublicationKey(
      input.target.actorId,
      input.target.organizationId,
      input.operationId,
    ),
    operationId: input.operationId,
    inputFingerprint: input.inputFingerprint,
    target: cloneJson(input.target),
    composer: cloneJson(input.composer),
    geometry: cloneJson(input.geometry),
    preparation: {
      ...input.preparation,
      files: input.preparation.files.map((file) => ({ ...file })),
    },
    publishRequest: null,
    requestFingerprint: null,
    status: 'preparing',
    result: null,
    error: null,
    opened: false,
  })
}

export function revisePendingIssuePublication(
  record: PendingIssuePublicationRecord,
  revision: Partial<Omit<PendingIssuePublicationRecord,
    'key' | 'operationId' | 'inputFingerprint' | 'target' | 'composer' | 'geometry'>>,
): PendingIssuePublicationRecord {
  return freezeValue({ ...record, ...revision })
}

export function setPendingIssuePublication(record: PendingIssuePublicationRecord): void {
  const current = records.get(record.key)
  if (current && (current.operationId !== record.operationId
    || current.inputFingerprint !== record.inputFingerprint)) {
    throw new Error('A pending publication identity cannot be replaced with another request.')
  }
  records.set(record.key, freezeValue(record))
  emit()
}

export function readPendingIssuePublication(
  actorId: string,
  organizationId: string,
  operationId: string,
): PendingIssuePublicationRecord | null {
  return records.get(pendingIssuePublicationKey(actorId, organizationId, operationId)) ?? null
}

export function listPendingIssuePublications(
  actorId: string,
  organizationId: string,
): readonly PendingIssuePublicationRecord[] {
  return [...records.values()].filter((record) => (
    record.target.actorId === actorId && record.target.organizationId === organizationId
  ))
}

export function removePendingIssuePublication(record: PendingIssuePublicationRecord): void {
  if (records.get(record.key) !== record) return
  records.delete(record.key)
  emit()
}

export function claimPendingIssuePublicationSuccess(
  record: PendingIssuePublicationRecord,
  activeTarget: ViewerIssuePublicationTarget,
): ViewerIssuePublicationResult | null {
  const current = records.get(record.key)
  if (!current || current.status !== 'succeeded' || current.opened || !current.result
    || !sameViewerIssuePublicationTarget(current.target, activeTarget)) return null
  records.set(current.key, revisePendingIssuePublication(current, { opened: true }))
  emit()
  return current.result
}

export function subscribePendingIssuePublications(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function pendingIssuePublicationRevision(): number {
  return revision
}

/** Clears only the in-memory app-session store, such as at app teardown. */
export function clearPendingIssuePublications(): void {
  if (records.size === 0) return
  records.clear()
  emit()
}
