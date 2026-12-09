import type { QueryClient } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import {
  newDraftCommandIdentity,
  partWindowsKey,
  putDraftFileRuntime,
  putRevisionOneFileRuntime,
  type DraftCommandIdentity,
} from '@/features/drafts'
import { partTreeKey } from '@/features/_shared'

import { fileRefusal, UPLOAD_FAILED_LINE } from './lib/file-refusals'

export type MasterNodeTreeSlot = 'model' | 'drawing'

/**
 * Where a slot's file is written: one draft, or the node's own first
 * revision while it is open, which is Rev 1 only for a node born there
 * (R336).
 */
export type MasterNodeTreeSlotTargetRef =
  | { kind: 'draft'; draftId: string }
  | { kind: 'first-revision'; revisionNumber: number }

/**
 * Uploads one 2D/3D file for a slot and queues its processing (R166): a new
 * project file, or a new version of `versionOf` when it replaces that file
 * under the same name (R72, R186). The host owns the sequence; `processing`
 * settles with the kickoff, and rejects when it could not start.
 */
export type MasterNodeTreeSlotFileUploadPort = (input: {
  file: File
  versionOf: string | null
  signal?: AbortSignal
  onProgress?: (progress: { loaded: number; total: number; percent: number }) => void
}) => Promise<{ fileId: string; fileVersionId: string; processing?: Promise<unknown> }>

export interface MasterNodeTreeSlotUpload {
  fileName: string
  status: 'uploading' | 'saving' | 'failed'
  percent: number
  error: string | null
  retryable: boolean
}

interface SlotJob {
  key: string
  targetKey: string
  projectId: string
  partId: string
  partName: string
  slot: MasterNodeTreeSlot
  target: MasterNodeTreeSlotTargetRef
  file: File
  versionOf: string | null
  line: string | null
  fileVersionId: string | null
  identity: DraftCommandIdentity
  controller: AbortController | null
  upload: MasterNodeTreeSlotFileUploadPort
  state: MasterNodeTreeSlotUpload
}

export interface MasterNodeTreeSlotJobStart {
  projectId: string
  partId: string
  partName: string
  slot: MasterNodeTreeSlot
  target: MasterNodeTreeSlotTargetRef
  file: File
  versionOf: string | null
  line: string | null
  upload: MasterNodeTreeSlotFileUploadPort
}

/**
 * A processing start the client made (R166, item 2): on its way while Retry
 * runs, or failed with its one line when no job could be queued, which no
 * status read can show.
 */
export type MasterNodeTreeProcessingKickoff = { status: 'retrying' } | { status: 'failed'; line: string }

export const PROCESSING_START_FAILED_LINE = 'Processing could not start.'

export interface MasterNodeTreeSlotStoreSnapshot {
  uploads: ReadonlyMap<string, MasterNodeTreeSlotUpload>
  kickoffs: ReadonlyMap<string, MasterNodeTreeProcessingKickoff>
}

/** The outcome a Replace confirm waits for: landed, or the refusal it reads. */
export type MasterNodeTreeSlotJobOutcome =
  | { status: 'landed'; fileVersionId: string }
  | { status: 'failed'; line: string; retryable: boolean }
  | { status: 'stopped' }

export function slotTargetKey(partId: string, target: MasterNodeTreeSlotTargetRef): string {
  return target.kind === 'draft' ? `${partId}|draft:${target.draftId}` : `${partId}|rev1`
}

function jobKey(targetKey: string, slot: MasterNodeTreeSlot) {
  return `${targetKey}|${slot}`
}

/**
 * The 2D/3D slot uploads of one signed-in session (11-files fix, item 1): a
 * job belongs to the node, the draft or Revision 1, and the slot it was
 * started on, never to the card on screen. Leaving the node keeps it running
 * and its row waiting there; its writes and its retry always go where the
 * file was picked. A failure while its node is not shown is said once as a
 * toast; the row with its line and Retry is there on the way back.
 */
export class MasterNodeTreeSlotUploadStore {
  private readonly jobs = new Map<string, SlotJob>()
  private readonly listeners = new Set<() => void>()
  private readonly shown = new Map<string, Set<() => unknown>>()
  private snapshot: MasterNodeTreeSlotStoreSnapshot = { uploads: new Map(), kickoffs: new Map() }
  private readonly queryClient: QueryClient

  constructor(queryClient: QueryClient) {
    this.queryClient = queryClient
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot = () => this.snapshot

  /** A card showing the target: its refresh runs when a job there lands. */
  show(targetKey: string, refresh: () => unknown): () => void {
    const refreshes = this.shown.get(targetKey) ?? new Set()
    refreshes.add(refresh)
    this.shown.set(targetKey, refreshes)
    return () => {
      refreshes.delete(refresh)
      if (refreshes.size === 0) this.shown.delete(targetKey)
    }
  }

  start(input: MasterNodeTreeSlotJobStart): Promise<MasterNodeTreeSlotJobOutcome> {
    const targetKey = slotTargetKey(input.partId, input.target)
    const key = jobKey(targetKey, input.slot)
    this.jobs.get(key)?.controller?.abort()
    const job: SlotJob = {
      ...input,
      key,
      targetKey,
      fileVersionId: null,
      identity: newDraftCommandIdentity(),
      controller: null,
      state: { fileName: input.file.name, status: 'uploading', percent: 0, error: null, retryable: false },
    }
    this.jobs.set(key, job)
    return this.run(job)
  }

  /**
   * Sends a failed job again as it was. A changed replace line is a new
   * command, so it takes a new identity.
   */
  retry(targetKey: string, slot: MasterNodeTreeSlot, line?: string | null): Promise<MasterNodeTreeSlotJobOutcome> {
    const job = this.jobs.get(jobKey(targetKey, slot))
    if (!job || job.state.status !== 'failed') return Promise.resolve({ status: 'stopped' })
    if (line !== undefined && line !== job.line) {
      job.line = line
      job.identity = newDraftCommandIdentity()
    }
    return this.run(job)
  }

  /**
   * Stops a running job (item 4): the transfer and the write both abort. Once
   * the bytes are up, the file stays in the project's files, and that is said.
   */
  cancel(targetKey: string, slot: MasterNodeTreeSlot) {
    const job = this.jobs.get(jobKey(targetKey, slot))
    if (!job) return
    job.controller?.abort()
    this.drop(job)
    if (job.fileVersionId) {
      const place = job.target.kind === 'draft' ? 'the draft' : `Rev ${job.target.revisionNumber}`
      toast(`${job.file.name} is in the project's files, not on ${place}.`)
    }
  }

  /** Takes a failed job's row away; nothing more is sent. */
  dismiss(targetKey: string, slot: MasterNodeTreeSlot) {
    const job = this.jobs.get(jobKey(targetKey, slot))
    if (!job || job.controller) return
    this.drop(job)
  }

  private drop(job: SlotJob) {
    if (this.jobs.get(job.key) === job) this.jobs.delete(job.key)
    this.publish(job.key, null)
  }

  private current(job: SlotJob) {
    return this.jobs.get(job.key) === job
  }

  private patch(job: SlotJob, state: MasterNodeTreeSlotUpload) {
    job.state = state
    if (this.current(job)) this.publish(job.key, state)
  }

  /** Records a processing start's state for a file version, or clears it. */
  setKickoff(fileVersionId: string, kickoff: MasterNodeTreeProcessingKickoff | null) {
    const next = new Map(this.snapshot.kickoffs)
    if (kickoff) next.set(fileVersionId, kickoff)
    else next.delete(fileVersionId)
    this.snapshot = { ...this.snapshot, kickoffs: next }
    this.emit()
  }

  private publish(key: string, state: MasterNodeTreeSlotUpload | null) {
    const next = new Map(this.snapshot.uploads)
    if (state) next.set(key, state)
    else next.delete(key)
    this.snapshot = { ...this.snapshot, uploads: next }
    this.emit()
  }

  private emit() {
    for (const listener of this.listeners) listener()
  }

  private async run(job: SlotJob): Promise<MasterNodeTreeSlotJobOutcome> {
    const controller = new AbortController()
    job.controller = controller
    const fileName = job.file.name
    try {
      if (!job.fileVersionId) {
        this.patch(job, { fileName, status: 'uploading', percent: 0, error: null, retryable: false })
        const uploaded = await job.upload({
          file: job.file,
          versionOf: job.versionOf,
          signal: controller.signal,
          onProgress: (progress) => {
            if (!this.current(job) || controller.signal.aborted) return
            this.patch(job, { fileName, status: 'uploading', percent: progress.percent, error: null, retryable: false })
          },
        })
        job.fileVersionId = uploaded.fileVersionId
        const fileVersionId = uploaded.fileVersionId
        void uploaded.processing?.catch(() => {
          this.setKickoff(fileVersionId, { status: 'failed', line: PROCESSING_START_FAILED_LINE })
        })
      }
      if (!this.current(job) || controller.signal.aborted) return { status: 'stopped' }
      this.patch(job, { fileName, status: 'saving', percent: 100, error: null, retryable: false })
      if (job.target.kind === 'draft') {
        await putDraftFileRuntime({
          draftId: job.target.draftId,
          slot: job.slot,
          fileVersionId: job.fileVersionId,
          replacedLine: job.line,
          identity: job.identity,
          signal: controller.signal,
        })
      } else {
        await putRevisionOneFileRuntime({
          partId: job.partId,
          revisionNumber: job.target.revisionNumber,
          slot: job.slot,
          fileVersionId: job.fileVersionId,
          identity: job.identity,
          signal: controller.signal,
        })
      }
      if (!this.current(job)) return { status: 'stopped' }
      job.controller = null
      this.drop(job)
      await this.landed(job)
      return { status: 'landed', fileVersionId: job.fileVersionId }
    } catch (error) {
      if (!this.current(job) || controller.signal.aborted) return { status: 'stopped' }
      const refusal = fileRefusal(error, { unknown: UPLOAD_FAILED_LINE, validation: wrongTypeLine(fileName, job.slot) })
      job.controller = null
      this.patch(job, { fileName, status: 'failed', percent: 0, error: refusal.line, retryable: refusal.retryable })
      if (!this.shown.has(job.targetKey)) toast.error(`${fileName} was not added to ${job.partName}.`)
      return { status: 'failed', ...refusal }
    } finally {
      if (job.controller === controller) job.controller = null
    }
  }

  private async landed(job: SlotJob) {
    await Promise.all([
      this.queryClient.invalidateQueries({ queryKey: partWindowsKey(job.projectId, job.partId) }),
      this.queryClient.invalidateQueries({ queryKey: partTreeKey(job.partId) }),
    ])
    await Promise.all([...(this.shown.get(job.targetKey) ?? [])].map((refresh) => refresh()))
  }
}

/** The rows of one target in a snapshot, by slot. */
export function slotUploadsFor(
  snapshot: MasterNodeTreeSlotStoreSnapshot,
  targetKey: string,
): Partial<Record<MasterNodeTreeSlot, MasterNodeTreeSlotUpload>> {
  const uploads: Partial<Record<MasterNodeTreeSlot, MasterNodeTreeSlotUpload>> = {}
  for (const slot of ['model', 'drawing'] as const) {
    const upload = snapshot.uploads.get(jobKey(targetKey, slot))
    if (upload) uploads[slot] = upload
  }
  return uploads
}

const stores = new WeakMap<QueryClient, MasterNodeTreeSlotUploadStore>()

/** The session's store: one per query client, so a signed-in session keeps its jobs. */
export function masterNodeTreeSlotUploadStore(queryClient: QueryClient): MasterNodeTreeSlotUploadStore {
  let store = stores.get(queryClient)
  if (!store) {
    store = new MasterNodeTreeSlotUploadStore(queryClient)
    stores.set(queryClient, store)
  }
  return store
}

export function wrongTypeLine(fileName: string, slot: MasterNodeTreeSlot | undefined): string {
  if (slot === 'model') return `${fileName} is not a STEP file.`
  if (slot === 'drawing') return `${fileName} is not a PDF file.`
  return `${fileName} is not a STEP or PDF file.`
}
