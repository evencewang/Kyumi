import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { sha256Hex, type CommandTransport } from '@/features/_shared'
import { useConfirm } from '@/hooks/use-confirm'
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard'
import type { ModelArtifactMetadata } from '@/lib/model-processing-adapter'
import { createQuickReviewRuntime, validateQuickReviewFiles, type QuickReviewRuntime } from './quick-review-runtime-client'
import { quickReviewVersion, type QuickReviewIdentity, type QuickReviewItem, type QuickReviewUploadAttempt, type QuickReviewUploadState } from './types'

export interface QuickReviewPorts {
  completeUpload: (input: { attempt: QuickReviewUploadAttempt; file: Blob; contentType: string }, transport: CommandTransport) => Promise<unknown>
  enqueue: (input: { fileVersionId: string; operationId: string; idempotencyKey: string }, transport: CommandTransport) => Promise<unknown>
  getArtifacts: (fileVersionId: string, signal: AbortSignal | undefined, transport: CommandTransport) => Promise<ModelArtifactMetadata[]>
}

export function useQuickReviewTool({ identity, runtime: injected, initialItemId, openAssigned, ...ports }: QuickReviewPorts & {
  identity: QuickReviewIdentity
  runtime?: QuickReviewRuntime
  initialItemId?: string
  openAssigned?: (item: QuickReviewItem) => void
}) {
  const runtime = useMemo(() => injected ?? createQuickReviewRuntime(identity), [injected, identity.userId, identity.organizationId]) // eslint-disable-line react-hooks/exhaustive-deps
  const queryClient = useQueryClient()
  const confirm = useConfirm()
  const [offset, setOffset] = useState(0)
  const [view, changeView] = useState<'unassigned' | 'assigned'>('unassigned')
  const [assignmentItem, setAssignmentItem] = useState<QuickReviewItem | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [upload, setUpload] = useState<QuickReviewUploadState | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const inFlight = useRef(false)
  const beforeClose = useRef<() => Promise<boolean>>(async () => true)
  const attemptRef = useRef<{ file: File; attempt: QuickReviewUploadAttempt; itemId: string | null; processingOperation: string } | null>(null)
  const prefix = ['quick-reviews', identity.organizationId, identity.userId]
  const assignedNavigation = useRef(openAssigned)
  useEffect(() => { assignedNavigation.current = openAssigned }, [openAssigned])
  useUnsavedChangesGuard(!!upload && upload.stage !== 'error')
  const list = useQuery({ queryKey: [...prefix, 'list', view, offset], queryFn: ({ signal }) => runtime.list(offset, signal, view === 'assigned' ? 'assigned' : undefined), retry: false, refetchInterval: 10_000 })
  const detail = useQuery({ queryKey: [...prefix, 'item', selectedId], enabled: !!selectedId,
    queryFn: ({ signal }) => runtime.get(selectedId!, signal), retry: false, refetchInterval: 3_000 })

  useEffect(() => {
    if (!initialItemId) return
    let current = true
    void runtime.open(initialItemId, crypto.randomUUID()).then((opened) => {
      if (!current) return
      if (opened.state === 'assigned' && assignedNavigation.current) assignedNavigation.current(opened)
      else { queryClient.setQueryData(['quick-reviews', identity.organizationId, identity.userId, 'item', initialItemId], opened); setSelectedId(initialItemId) }
    }).catch((caught) => { if (current) setError(caught instanceof Error ? caught : new Error('Quick Review is unavailable.')) })
    return () => { current = false }
  }, [initialItemId, runtime, queryClient, identity.organizationId, identity.userId])

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: prefix })
  }
  async function openItem(item: QuickReviewItem) {
    if (!item.capabilities.can_open) return
    setError(null)
    try {
      const opened = await runtime.open(item.id, crypto.randomUUID())
      if (opened.state === 'assigned' && openAssigned) { openAssigned(opened); return }
      queryClient.setQueryData([...prefix, 'item', item.id], opened)
      setSelectedId(item.id)
      void list.refetch()
    } catch (caught) { setError(caught instanceof Error ? caught : new Error('Quick Review is unavailable.')) }
  }
  async function closeViewer() {
    if (await beforeClose.current()) setSelectedId(null)
  }
  async function uploadFiles(files: File[]) {
    if (inFlight.current) return
    const page = list.data
    if (!page?.capabilities.can_create) return
    const invalid = validateQuickReviewFiles(files, page.limits.max_file_size_bytes)
    if (invalid) { setError(new Error(invalid)); return }
    const file = files[0]!
    if (attemptRef.current?.file !== file) {
      const operationId = crypto.randomUUID()
      attemptRef.current = { file, itemId: null, processingOperation: crypto.randomUUID(),
        attempt: { identity: { operationId, idempotencyKey: operationId }, reservation: null, transferAttempted: false } }
    }
    const work = attemptRef.current
    inFlight.current = true
    setError(null)
    setUpload({ file, stage: 'preparing' })
    try {
      if (!work.attempt.reservation) {
        const reserved = await runtime.reserve(file, await sha256Hex(file), work.attempt.identity.operationId)
        work.attempt.reservation = reserved.upload
        work.itemId = reserved.item.id
        void list.refetch()
      }
      setUpload({ file, stage: 'uploading' })
      await ports.completeUpload({ attempt: work.attempt, file, contentType: file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : 'application/step') }, runtime.transport)
      const finalized = await runtime.get(work.itemId!)
      const version = quickReviewVersion(finalized)
      if (!version) throw new Error('The uploaded file is not ready yet. Try again.')
      setUpload({ file, stage: 'processing' })
      await ports.enqueue({ fileVersionId: version.id, operationId: work.processingOperation, idempotencyKey: work.processingOperation }, runtime.transport)
      attemptRef.current = null
      setUpload(null)
      await refresh()
      await openItem(finalized)
    } catch (caught) {
      setUpload({ file, stage: 'error', error: caught instanceof Error ? caught.message : 'Upload failed. Try again.' })
    } finally { inFlight.current = false }
  }
  async function removeItem(item: QuickReviewItem) {
    if (!item.capabilities.can_delete || !await confirm({ title: 'Delete Quick Review?',
      description: `${item.file?.name ?? 'This pending upload'} and its saved comments will be deleted.`,
      confirmLabel: 'Delete review', variant: 'destructive' })) return
    try { await runtime.remove(item.id, crypto.randomUUID()); await refresh() }
    catch (caught) { setError(caught instanceof Error ? caught : new Error('Could not delete the review.')) }
  }
  function retry() {
    if (upload?.stage === 'error') void uploadFiles([upload.file])
    else { setError(null); void refresh() }
  }
  return { list, detail, runtime, identity, ports, selectedId, upload, error, beforeClose, view,
    setView: (next: typeof view) => { changeView(next); setOffset(0); setError(null) }, assignmentItem,
    beginAssignment: (item: QuickReviewItem) => { if (item.capabilities.can_assign) setAssignmentItem(item) },
    closeAssignment: () => setAssignmentItem(null),
    openItem, closeViewer, uploadFiles, removeItem, retry, setOffset, refresh }
}
export type QuickReviewTool = ReturnType<typeof useQuickReviewTool>
