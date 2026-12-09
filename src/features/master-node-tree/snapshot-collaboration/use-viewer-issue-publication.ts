import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react'

import {
  cancelIssueUploadStage,
  createIssueUploadStage,
  fetchIssueUploadStage,
  finalizeIssueUploadFile,
  ISSUE_UPLOAD_COMPOSER_MAX_BYTES,
  ISSUE_UPLOAD_COMPOSER_MAX_FILES,
  renewIssueUploadFileGrant,
  reserveIssueUploadFile,
  sha256Hex,
  validateIssueUploadFileMetadata,
  type IssueUploadFileWire,
  type IssueUploadGrantWire,
  type IssueUploadStageWire,
  type IssueUploadTargetWire,
  type ReserveIssueUploadFileWire,
} from '@/features/_shared'

import {
  claimPendingIssuePublicationSuccess,
  createPendingIssuePublicationRecord,
  listPendingIssuePublications,
  pendingIssuePublicationRevision,
  readPendingIssuePublication,
  removePendingIssuePublication,
  revisePendingIssuePublication,
  sameViewerIssuePublicationTarget,
  setPendingIssuePublication,
  subscribePendingIssuePublications,
  type PendingIssuePublicationRecord,
  type ViewerIssuePublicationComposer,
  type ViewerIssuePublicationPreparation,
  type ViewerIssuePublicationResult,
  type ViewerIssuePublicationTarget,
  type ViewerIssuePublishCommand,
} from './lib/pending-issue-publication-store'

export interface ViewerIssuePublicationStagePort {
  create: typeof createIssueUploadStage
  read: typeof fetchIssueUploadStage
  reserve: typeof reserveIssueUploadFile
  renew: typeof renewIssueUploadFileGrant
  finalize: typeof finalizeIssueUploadFile
  cancel: typeof cancelIssueUploadStage
}

export interface ViewerIssueProviderUploadInput {
  file: File
  stageId: string
  fileId: string
  grant: IssueUploadGrantWire
  signal?: AbortSignal
}

export interface ViewerIssuePublishInput {
  target: ViewerIssuePublicationTarget
  operationId: string
  command: ViewerIssuePublishCommand
  signal?: AbortSignal
}

export interface BeginViewerIssuePublicationInput {
  composer: ViewerIssuePublicationComposer
  geometry: Record<string, unknown>
  files: readonly File[]
  operationId?: string
  composerId?: string
}

export interface ViewerIssuePublicationControllerOptions {
  target: ViewerIssuePublicationTarget
  stage?: Partial<ViewerIssuePublicationStagePort>
  uploadProvider: (input: ViewerIssueProviderUploadInput) => Promise<void>
  publish: (input: ViewerIssuePublishInput) => Promise<ViewerIssuePublicationResult>
  mintOperationId?: () => string
  now?: () => number
  getActiveTarget?: () => ViewerIssuePublicationTarget | null
}

export interface ViewerIssuePublicationController {
  begin: (input: BeginViewerIssuePublicationInput) => PendingIssuePublicationRecord
  prepare: (operationId: string, signal?: AbortSignal) => Promise<PendingIssuePublicationRecord>
  publish: (operationId: string, signal?: AbortSignal) => Promise<ViewerIssuePublicationResult | null>
  replay: (operationId: string, signal?: AbortSignal) => Promise<ViewerIssuePublicationResult | null>
  cancel: (operationId: string, signal?: AbortSignal) => Promise<boolean>
  claimMatchingSuccess: () => ViewerIssuePublicationResult | null
  records: () => readonly PendingIssuePublicationRecord[]
}

const defaultStagePort: ViewerIssuePublicationStagePort = {
  create: createIssueUploadStage,
  read: fetchIssueUploadStage,
  reserve: reserveIssueUploadFile,
  renew: renewIssueUploadFileGrant,
  finalize: finalizeIssueUploadFile,
  cancel: cancelIssueUploadStage,
}

const flights = new Map<string, Promise<unknown>>()

class ActivePublicationTarget {
  #target: ViewerIssuePublicationTarget | null

  constructor(target: ViewerIssuePublicationTarget) {
    this.#target = target
  }

  read(): ViewerIssuePublicationTarget | null {
    return this.#target
  }

  set(target: ViewerIssuePublicationTarget | null): void {
    this.#target = target
  }
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalValue(item)]),
  )
}

function fingerprint(value: unknown): string {
  return JSON.stringify(canonicalValue(value))
}

function errorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : null
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The Issue could not be published.'
}

function uncertainPublish(error: unknown): boolean {
  return errorCode(error) === 'idempotency_conflict'
    || (Boolean(error) && typeof error === 'object'
      && (error as { certainty?: unknown }).certainty === 'uncertain')
}

function runJoined<T>(key: string, execute: () => Promise<T>): Promise<T> {
  const current = flights.get(key)
  if (current) return current as Promise<T>
  const running = execute().finally(() => {
    if (flights.get(key) === running) flights.delete(key)
  })
  flights.set(key, running)
  return running
}

function assertFiles(files: readonly File[]): void {
  if (files.length > ISSUE_UPLOAD_COMPOSER_MAX_FILES) {
    throw new Error('Add at most 10 images to an Issue.')
  }
  const bytes = files.reduce((total, file) => total + file.size, 0)
  if (bytes > ISSUE_UPLOAD_COMPOSER_MAX_BYTES) {
    throw new Error('Issue images must total 250 MiB or less.')
  }
  for (const file of files) {
    validateIssueUploadFileMetadata({
      file_name: file.name,
      content_type: file.type as ReserveIssueUploadFileWire['content_type'],
      size_bytes: file.size,
      checksum_sha256: '0'.repeat(64),
    })
  }
}

function stageTarget(target: ViewerIssuePublicationTarget): IssueUploadTargetWire {
  return {
    part_id: target.partId,
    revision_number: target.revisionNumber,
    draft_id: target.draftId,
    file_version_id: target.fileVersionId,
    dimension: target.dimension,
  }
}

function sameStageTarget(left: IssueUploadTargetWire, right: IssueUploadTargetWire): boolean {
  return left.part_id === right.part_id
    && left.revision_number === right.revision_number
    && (left.draft_id ?? null) === (right.draft_id ?? null)
    && left.file_version_id === right.file_version_id
    && left.dimension === right.dimension
}

function requireLiveRecord(
  scopedTarget: ViewerIssuePublicationTarget,
  operationId: string,
): PendingIssuePublicationRecord {
  const record = readPendingIssuePublication(
    scopedTarget.actorId,
    scopedTarget.organizationId,
    operationId,
  )
  if (!record) throw new Error('This pending Issue is not available in the current account.')
  if (!sameViewerIssuePublicationTarget(record.target, scopedTarget)) {
    throw new Error('Return to the exact file and revision before continuing this Issue.')
  }
  return record
}

function updateRecord(
  record: PendingIssuePublicationRecord,
  update: Parameters<typeof revisePendingIssuePublication>[1],
): PendingIssuePublicationRecord {
  const revised = revisePendingIssuePublication(record, update)
  setPendingIssuePublication(revised)
  return revised
}

function updatePreparation(
  record: PendingIssuePublicationRecord,
  update: Partial<ViewerIssuePublicationPreparation>,
): PendingIssuePublicationRecord {
  return updateRecord(record, {
    preparation: {
      ...record.preparation,
      ...update,
      files: update.files ?? record.preparation.files,
    },
  })
}

function replacePreparationFile(
  record: PendingIssuePublicationRecord,
  localId: string,
  update: Partial<PendingIssuePublicationRecord['preparation']['files'][number]>,
): PendingIssuePublicationRecord {
  return updatePreparation(record, {
    files: record.preparation.files.map((file) => (
      file.localId === localId ? { ...file, ...update } : file
    )),
  })
}

function freshGrant(grant: IssueUploadGrantWire | null | undefined, now: number): boolean {
  return Boolean(grant && Date.parse(grant.expires_at) > now)
}

function exactStageFile(
  files: readonly IssueUploadFileWire[],
  local: PendingIssuePublicationRecord['preparation']['files'][number],
  used: Set<string>,
): IssueUploadFileWire | null {
  if (local.stageFileId) {
    return files.find((file) => file.file_id === local.stageFileId
      && file.file_name === local.file.name
      && file.content_type === local.file.type
      && file.size_bytes === local.file.size
      && file.checksum_sha256 === local.checksumSha256) ?? null
  }
  return files.find((file) => !used.has(file.file_id)
    && file.file_name === local.file.name
    && file.content_type === local.file.type
    && file.size_bytes === local.file.size
    && file.checksum_sha256 === local.checksumSha256) ?? null
}

function requireUsableStageFile(file: IssueUploadFileWire): IssueUploadFileWire {
  if (file.state === 'cancelled' || file.state === 'adopted') {
    throw Object.assign(
      new Error('A staged image is no longer available. Start a new publication attempt.'),
      { code: 'issue_upload_terminal' },
    )
  }
  return file
}

function requireMatchingStageFile(
  remote: IssueUploadFileWire,
  local: PendingIssuePublicationRecord['preparation']['files'][number],
): IssueUploadFileWire {
  requireUsableStageFile(remote)
  if ((local.stageFileId && remote.file_id !== local.stageFileId)
    || remote.file_name !== local.file.name
    || remote.content_type !== local.file.type
    || remote.size_bytes !== local.file.size
    || remote.checksum_sha256 !== local.checksumSha256) {
    throw new Error('The staged image response did not match the selected file.')
  }
  return remote
}

function reconcileStage(
  record: PendingIssuePublicationRecord,
  stage: IssueUploadStageWire,
): PendingIssuePublicationRecord {
  if (stage.composer_id !== record.preparation.composerId
    || !sameStageTarget(stage.target, stageTarget(record.target))) {
    throw new Error('The upload stage no longer belongs to this Issue target.')
  }
  if (stage.state !== 'open') {
    throw Object.assign(
      new Error('The upload stage has ended. Start a new publication attempt.'),
      { code: 'issue_upload_terminal' },
    )
  }
  const used = new Set<string>()
  let current = updatePreparation(record, { stageId: stage.stage_id, stageState: stage.state })
  for (const local of current.preparation.files) {
    const remote = exactStageFile(stage.files ?? [], local, used)
    if (!remote) {
      if (!local.stageFileId) continue
      const error = Object.assign(
        new Error('The staged image could not be reconciled.'),
        { code: 'resource_not_found' },
      )
      replacePreparationFile(current, local.localId, {
        state: 'failed',
        error: error.message,
      })
      throw error
    }
    try {
      requireMatchingStageFile(remote, local)
    } catch (error) {
      replacePreparationFile(current, local.localId, {
        state: 'failed',
        error: errorMessage(error),
      })
      throw error
    }
    used.add(remote.file_id)
    current = replacePreparationFile(current, local.localId, {
      stageFileId: remote.file_id,
      state: remote.state === 'ready' ? 'ready' : 'reserved',
      error: null,
    })
  }
  return current
}

function immutableInputFingerprint(input: BeginViewerIssuePublicationInput): string {
  return fingerprint({
    composer: input.composer,
    geometry: input.geometry,
    files: input.files.map((file) => ({
      name: file.name,
      type: file.type,
      size: file.size,
      lastModified: file.lastModified,
    })),
  })
}

function composePublishRequest(record: PendingIssuePublicationRecord): ViewerIssuePublishCommand {
  const stagedIds = record.preparation.files
    .map((file) => file.stageFileId)
    .filter((id): id is string => Boolean(id))
    .sort()
  if (stagedIds.length !== record.preparation.files.length
    || new Set(stagedIds).size !== stagedIds.length
    || record.preparation.files.some((file) => file.state !== 'ready')) {
    throw new Error('Finish preparing every image before publishing.')
  }
  return {
    file_version_id: record.target.fileVersionId,
    draft_id: record.target.draftId,
    position: record.geometry,
    thread_type: record.composer.kind,
    title: record.composer.title,
    body: record.composer.body,
    severity: record.composer.severity,
    mentions: [...record.composer.mentions],
    upload_stage_id: record.preparation.stageId,
    staged_attachment_ids: stagedIds,
  }
}

export function createViewerIssuePublicationController(
  options: ViewerIssuePublicationControllerOptions,
): ViewerIssuePublicationController {
  const stagePort: ViewerIssuePublicationStagePort = { ...defaultStagePort, ...options.stage }
  const mint = options.mintOperationId ?? (() => crypto.randomUUID())
  const now = options.now ?? (() => Date.now())
  const activeTarget = options.getActiveTarget ?? (() => options.target)
  const requireActive = (): void => {
    const current = activeTarget()
    if (!current || !sameViewerIssuePublicationTarget(current, options.target)) {
      throw new Error('Return to the exact file and revision before continuing this Issue.')
    }
  }

  const begin = (input: BeginViewerIssuePublicationInput): PendingIssuePublicationRecord => {
    requireActive()
    assertFiles(input.files)
    const inputFingerprint = immutableInputFingerprint(input)
    const scoped = listPendingIssuePublications(
      options.target.actorId,
      options.target.organizationId,
    ).filter((record) => sameViewerIssuePublicationTarget(record.target, options.target))
    const blocking = scoped.find((record) => record.status !== 'definite_noncommit'
      && !(record.status === 'succeeded' && record.opened))
    if (blocking) {
      if (blocking.inputFingerprint === inputFingerprint) return blocking
      throw new Error('Resolve the existing publication before changing this Issue.')
    }

    const operationId = input.operationId ?? mint()
    const existing = readPendingIssuePublication(
      options.target.actorId,
      options.target.organizationId,
      operationId,
    )
    if (existing) {
      if (existing.inputFingerprint === inputFingerprint
        && sameViewerIssuePublicationTarget(existing.target, options.target)) return existing
      throw new Error('This publication identity already belongs to another request.')
    }

    const record = createPendingIssuePublicationRecord({
      operationId,
      inputFingerprint,
      target: options.target,
      composer: input.composer,
      geometry: input.geometry,
      preparation: {
        composerId: input.composerId ?? mint(),
        createOperationId: mint(),
        cancelOperationId: mint(),
        stageId: null,
        stageState: null,
        files: input.files.map((file, index) => ({
          localId: `${index}:${file.name}:${file.lastModified}`,
          file,
          checksumSha256: null,
          stageFileId: null,
          state: 'selected',
          reserveOperationId: mint(),
          renewOperationId: mint(),
          finalizeOperationId: mint(),
          error: null,
        })),
        uncertain: false,
        error: null,
      },
    })
    setPendingIssuePublication(record)
    return record
  }

  const prepare = (
    operationId: string,
    signal?: AbortSignal,
  ): Promise<PendingIssuePublicationRecord> => runJoined(
    `prepare:${options.target.actorId}:${options.target.organizationId}:${operationId}`,
    async () => {
      requireActive()
      let record = requireLiveRecord(options.target, operationId)
      if (record.status === 'ready' || record.status === 'publishing'
        || record.status === 'unresolved' || record.status === 'succeeded') return record
      if (record.status === 'definite_noncommit') {
        throw new Error('This attempt is finished. Start a new publication attempt.')
      }
      try {
        for (const file of record.preparation.files) {
          if (file.checksumSha256) continue
          record = replacePreparationFile(record, file.localId, {
            state: 'hashing',
            error: null,
          })
          const checksumSha256 = await sha256Hex(file.file)
          requireActive()
          record = requireLiveRecord(options.target, operationId)
          record = replacePreparationFile(record, file.localId, {
            checksumSha256,
            state: 'selected',
          })
        }

        if (record.preparation.files.length === 0) {
          const command = composePublishRequest(record)
          return updateRecord(record, {
            publishRequest: command,
            requestFingerprint: fingerprint(command),
            status: 'ready',
            error: null,
            preparation: { ...record.preparation, uncertain: false, error: null },
          })
        }

        let stage: IssueUploadStageWire
        if (record.preparation.stageId) {
          stage = await stagePort.read({ stageId: record.preparation.stageId, signal })
        } else {
          stage = await stagePort.create({
            projectId: record.target.projectId,
            operationId: record.preparation.createOperationId,
            composerId: record.preparation.composerId,
            target: stageTarget(record.target),
            signal,
          })
        }
        requireActive()
        record = reconcileStage(requireLiveRecord(options.target, operationId), stage)

        for (const selected of record.preparation.files) {
          let local = record.preparation.files.find((item) => item.localId === selected.localId)!
          if (local.state === 'ready') continue
          const metadata: ReserveIssueUploadFileWire = {
            file_name: local.file.name,
            content_type: local.file.type as ReserveIssueUploadFileWire['content_type'],
            size_bytes: local.file.size,
            checksum_sha256: local.checksumSha256!,
          }
          let remote: IssueUploadFileWire
          if (!local.stageFileId) {
            remote = requireMatchingStageFile(await stagePort.reserve({
              stageId: record.preparation.stageId!,
              operationId: local.reserveOperationId,
              metadata,
              signal,
            }), local)
            requireActive()
            record = requireLiveRecord(options.target, operationId)
            record = replacePreparationFile(record, local.localId, {
              stageFileId: remote.file_id,
              state: remote.state === 'ready' ? 'ready' : 'reserved',
              error: null,
            })
            local = record.preparation.files.find((item) => item.localId === selected.localId)!
          } else {
            const found = (stage.files ?? []).find((item) => item.file_id === local.stageFileId)
            if (!found) throw new Error('The staged image could not be reconciled.')
            remote = requireMatchingStageFile(found, local)
          }
          if (remote.state === 'ready') continue

          let grant = remote.upload_grant
          if (!freshGrant(grant, now())) {
            remote = requireMatchingStageFile(await stagePort.renew({
              stageId: record.preparation.stageId!,
              fileId: local.stageFileId!,
              operationId: local.renewOperationId,
              signal,
            }), local)
            requireActive()
            record = requireLiveRecord(options.target, operationId)
            record = replacePreparationFile(record, local.localId, {
              state: remote.state === 'ready' ? 'ready' : 'reserved',
              renewOperationId: mint(),
              error: null,
            })
            if (remote.state === 'ready') continue
            grant = remote.upload_grant
          }
          if (!grant) throw new Error('The image upload grant is unavailable.')

          record = requireLiveRecord(options.target, operationId)
          record = replacePreparationFile(record, local.localId, { state: 'uploading' })
          await options.uploadProvider({
            file: local.file,
            stageId: record.preparation.stageId!,
            fileId: local.stageFileId!,
            grant,
            signal,
          })
          requireActive()
          const finalized = requireMatchingStageFile(await stagePort.finalize({
            stageId: record.preparation.stageId!,
            fileId: local.stageFileId!,
            operationId: local.finalizeOperationId,
            signal,
          }), local)
          if (finalized.state !== 'ready') {
            throw new Error('The staged image did not become ready.')
          }
          requireActive()
          record = requireLiveRecord(options.target, operationId)
          record = replacePreparationFile(record, local.localId, {
            state: 'ready',
            error: null,
          })
        }

        record = requireLiveRecord(options.target, operationId)
        const command = composePublishRequest(record)
        return updateRecord(record, {
          publishRequest: command,
          requestFingerprint: fingerprint(command),
          status: 'ready',
          error: null,
          preparation: { ...record.preparation, uncertain: false, error: null },
        })
      } catch (error) {
        requireActive()
        record = requireLiveRecord(options.target, operationId)
        const code = errorCode(error)
        const uncertain = uncertainPublish(error)
        const terminalStage = code === 'issue_upload_terminal'
          || code === 'issue_upload_adopted'
          || code === 'resource_not_found'
          || record.preparation.stageState === 'cancelled'
          || record.preparation.stageState === 'expired'
          || record.preparation.stageState === 'adopted'
        const next = updateRecord(record, {
          status: terminalStage ? 'definite_noncommit' : 'preparing',
          error: errorMessage(error),
          preparation: {
            ...record.preparation,
            uncertain,
            error: errorMessage(error),
          },
        })
        const failed = next.preparation.files.find((file) => (
          file.state === 'hashing' || file.state === 'uploading'
        ))
        if (failed) replacePreparationFile(next, failed.localId, {
          state: 'failed',
          error: errorMessage(error),
        })
        throw error
      }
    },
  )

  const send = (
    operationId: string,
    allowPreparation: boolean,
    signal?: AbortSignal,
  ): Promise<ViewerIssuePublicationResult | null> => runJoined(
    `publish:${options.target.actorId}:${options.target.organizationId}:${operationId}`,
    async () => {
      requireActive()
      const cancelKey = `cancel:${options.target.actorId}:${options.target.organizationId}:${operationId}`
      if (flights.has(cancelKey)) {
        throw new Error('Wait for cancellation to finish before publishing this Issue.')
      }
      let record = requireLiveRecord(options.target, operationId)
      if (record.status === 'succeeded') {
        return claimPendingIssuePublicationSuccess(record, options.target)
      }
      if (allowPreparation && !record.publishRequest) {
        record = await prepare(operationId, signal)
      }
      if (!record.publishRequest || !record.requestFingerprint) {
        throw new Error('The immutable publication request is not ready.')
      }
      if (record.status !== 'ready' && record.status !== 'unresolved') {
        throw new Error('This publication cannot be sent from its current state.')
      }
      const wasUnresolved = record.status === 'unresolved'
      const command = record.publishRequest
      const requestFingerprint = record.requestFingerprint
      // Preparation can yield even when there are no attachments. Recheck
      // the complete captured scope at the final command boundary so a
      // same-tick account, organization, or viewer change cannot dispatch
      // this immutable request from its old context.
      requireActive()
      record = updateRecord(record, { status: 'publishing', error: null })
      try {
        const result = await options.publish({
          target: record.target,
          operationId: record.operationId,
          command,
          signal,
        })
        const current = readPendingIssuePublication(
          record.target.actorId,
          record.target.organizationId,
          record.operationId,
        )
        if (!current || current.requestFingerprint !== requestFingerprint) return null
        const succeeded = updateRecord(current, {
          status: 'succeeded',
          result,
          error: null,
        })
        const active = activeTarget()
        return active && sameViewerIssuePublicationTarget(active, succeeded.target)
          ? claimPendingIssuePublicationSuccess(succeeded, active)
          : null
      } catch (error) {
        const current = readPendingIssuePublication(
          record.target.actorId,
          record.target.organizationId,
          record.operationId,
        )
        if (current && current.requestFingerprint === requestFingerprint) {
          updateRecord(current, {
            // Once a response has been lost, a later replay refusal cannot
            // prove that the original command did not commit. Keep the one
            // immutable operation unresolved until a success or an
            // authoritative original-outcome proof arrives.
            status: wasUnresolved || uncertainPublish(error)
              ? 'unresolved'
              : 'definite_noncommit',
            error: errorMessage(error),
          })
        }
        throw error
      }
    },
  )

  const publish = (operationId: string, signal?: AbortSignal) => (
    send(operationId, true, signal)
  )

  const replay = (operationId: string, signal?: AbortSignal) => (
    send(operationId, false, signal)
  )

  const cancel = (operationId: string, signal?: AbortSignal): Promise<boolean> => runJoined(
    `cancel:${options.target.actorId}:${options.target.organizationId}:${operationId}`,
    async () => {
      requireActive()
      let record = requireLiveRecord(options.target, operationId)
      const prepareKey = `prepare:${options.target.actorId}:${options.target.organizationId}:${operationId}`
      const publishKey = `publish:${options.target.actorId}:${options.target.organizationId}:${operationId}`
      if (flights.has(prepareKey) || flights.has(publishKey)
        || record.preparation.uncertain) return false
      if (record.status === 'unresolved' || record.status === 'publishing'
        || record.status === 'succeeded') return false
      if (!record.preparation.stageId) {
        removePendingIssuePublication(record)
        return true
      }
      try {
        const stage = await stagePort.cancel({
          stageId: record.preparation.stageId,
          operationId: record.preparation.cancelOperationId,
          signal,
        })
        requireActive()
        record = requireLiveRecord(options.target, operationId)
        if (stage.composer_id !== record.preparation.composerId
          || !sameStageTarget(stage.target, stageTarget(record.target))) {
          throw new Error('The cancelled upload stage did not match this Issue target.')
        }
        if (stage.state !== 'cancelled' && stage.state !== 'expired') return false
        removePendingIssuePublication(record)
        return true
      } catch (error) {
        record = requireLiveRecord(options.target, operationId)
        updateRecord(record, { error: errorMessage(error) })
        return false
      }
    },
  )

  const claimMatchingSuccess = (): ViewerIssuePublicationResult | null => {
    const active = activeTarget()
    if (!active || !sameViewerIssuePublicationTarget(active, options.target)) return null
    const success = listPendingIssuePublications(
      options.target.actorId,
      options.target.organizationId,
    ).find((record) => record.status === 'succeeded'
      && !record.opened
      && sameViewerIssuePublicationTarget(record.target, options.target))
    return success ? claimPendingIssuePublicationSuccess(success, active) : null
  }

  const records = () => listPendingIssuePublications(
    options.target.actorId,
    options.target.organizationId,
  )

  return { begin, prepare, publish, replay, cancel, claimMatchingSuccess, records }
}

export function useViewerIssuePublication(
  options: ViewerIssuePublicationControllerOptions,
): ViewerIssuePublicationController & {
  pending: readonly PendingIssuePublicationRecord[]
} {
  const [active] = useState(() => new ActivePublicationTarget(options.target))
  useLayoutEffect(() => {
    active.set(options.target)
    return () => {
      active.set(null)
    }
  }, [active, options.target])
  const controller = useMemo(() => createViewerIssuePublicationController({
    ...options,
    getActiveTarget: () => active.read(),
  }), [active, options])
  useSyncExternalStore(
    subscribePendingIssuePublications,
    pendingIssuePublicationRevision,
    pendingIssuePublicationRevision,
  )
  const pending = controller.records()
  return { ...controller, pending }
}
