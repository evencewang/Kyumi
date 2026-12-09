import { useCallback, useMemo, useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FILE_KIND_COPY } from '@/lib/ui-copy'
import { useAuth } from '@/hooks/use-auth'
import {
  invalidateProjectCommentTargets,
  isProjectPermissionDeniedError,
  projectPermissionErrorMessage,
} from '@/features/_shared'
import {
  closeCollaborationIssue,
  createProjectIssue,
  deleteCollaborationIssue,
  fetchProjectCollaboration,
  putCollaborationIssuePin,
  raiseRevisionIssue,
  reopenCollaborationIssue,
  saveCollaborationMarkup,
  type IssuePinSeverityWire,
  type ProjectIssueCommandWire,
  updateCollaborationIssue,
} from '@/features/_shared'
import { collaborationProjectionToDfmItems } from './collaboration-projection'
import {
  pendingPinMatchesSnapshotScope,
  type SnapshotDfmCommentScope,
  type SnapshotDfmScope,
} from './lib/dfm-scope'
import {
  usePendingDfmPinDraftStore,
  type PendingDfmPin,
  type PendingDfmPinCreatedResult,
} from './pending-pin-draft-store'
import type { ParsedAnnotation3d } from './use-annotations'
import {
  DEFAULT_DFM_PRIORITY,
  DFM_PRIORITY_SORT_VALUES,
  sortDfmItemsByPriority,
} from '@/lib/dfm-priority'
import type { AnnotationCategory, Annotation3dVector, DfmComment, DfmItem, IssuePriority } from '@/types'
import type { Json } from '@/types/database'
import { avatarColorFor, initialsFor } from '@/lib/author-utils'
import { uploadThreadAttachments } from '@/hooks/use-thread-attachments'
import { isCurrentAuthUser } from '@/lib/auth-identity'

export { getThreadAttachmentUrl, useAddThreadAttachments } from '@/hooks/use-thread-attachments'

function balloonLabel(pinNumber: number | null | undefined) {
  return `Balloon ${pinNumber ?? 0}`
}

type CreateThreadRpcArgs = {
  p_project_id: string
  p_file_version_id: string
  p_part_id?: string
  p_checkin_id?: string
  /** The snapshot's revision (21-issues-tasks F0): an item raised there lands on it by number. */
  p_release_node_id?: string
  p_revision_number?: number | null
  /** The draft shown over the revision; the server refuses the raise with `raise_on_revision`. */
  p_draft_id?: string | null
  p_review_session_id?: string | null
  p_thread_type?: ProjectIssueCommandWire['thread_type']
  p_title?: string
  p_body?: string
  p_message_body?: string | null
  p_message_type?: ProjectIssueCommandWire['message_type']
  p_annotation_page_number?: number
  p_annotation_shape?: ProjectIssueCommandWire['annotation_shape']
  p_annotation_x?: number | null
  p_annotation_y?: number | null
  p_annotation_geometry?: Json
  p_dfm_priority?: ProjectIssueCommandWire['priority']
  p_severity?: ProjectIssueCommandWire['severity']
  p_dfm_category?: ProjectIssueCommandWire['category']
  p_dfm_location_label?: string | null
  p_dfm_pin_number?: number | null
  p_dfm_workflow_status?: string
  p_operation_id?: string
}
type CreateThreadRpcResult = PendingDfmPinCreatedResult

function descriptionComment({
  id,
  body,
  timestamp,
  authorName = 'You',
  authorRoleLabel,
}: {
  id: string
  body: string
  timestamp: string
  authorName?: string
  authorRoleLabel?: string
}): DfmComment {
  return {
    id,
    authorName,
    authorInitials: initialsFor(authorName),
    authorColor: avatarColorFor(authorName),
    authorRoleLabel,
    body,
    timestamp,
    messageType: 'comment',
  }
}

interface UseDfmItemsOptions {
  reviewSessionId?: string
  excludeActiveReviewIds?: string[]
  excludeAllReviewSessions?: boolean
  fileVersionId?: string
  snapshotScope?: SnapshotDfmScope
}

export function useDfmItems(projectId: string | undefined, options: UseDfmItemsOptions = {}) {
  const {
    reviewSessionId,
    excludeActiveReviewIds,
    excludeAllReviewSessions,
    fileVersionId,
    snapshotScope,
  } = options
  const { user } = useAuth()
  const fileScope = snapshotScope ?? (fileVersionId ? { fileVersionId } : null)

  return useQuery({
    queryKey: excludeAllReviewSessions
      ? ['dfm-items', projectId, '__exclude_all_reviews__', fileScope, '__user__', user?.id ?? null]
      : excludeActiveReviewIds?.length
      ? ['dfm-items', projectId, '__exclude__', ...[...excludeActiveReviewIds].sort(), fileScope, '__user__', user?.id ?? null]
      : ['dfm-items', projectId, reviewSessionId ?? null, fileScope, '__user__', user?.id ?? null],
    enabled: !!projectId && !!user?.id,
    queryFn: async ({ signal }): Promise<DfmItem[]> => {
      const projection = await fetchProjectCollaboration({
        projectId: projectId!,
        fileVersionId: snapshotScope?.fileVersionId ?? fileVersionId,
        partId: snapshotScope?.partId,
        releaseNodeId: snapshotScope?.releaseNodeId,
        reviewSessionId,
        excludeReviewSessionIds: excludeActiveReviewIds,
        excludeAllReviewSessions,
        signal,
      })
      return collaborationProjectionToDfmItems(projection)
    },
  })
}

// ── Pending → DfmItem conversion (single source of truth) ───────

function pendingPinThreadIdentity(pin: PendingDfmPin) {
  const partId = pin.rpcInput.p_part_id
  const checkinId = pin.rpcInput.p_checkin_id
  const reviewSessionId = pin.rpcInput.p_review_session_id
  return {
    part_id: typeof partId === 'string' ? partId : null,
    checkin_id: typeof checkinId === 'string' ? checkinId : null,
    reviewSessionId: typeof reviewSessionId === 'string' ? reviewSessionId : undefined,
  }
}

export function pendingPinToDfmItem(pin: PendingDfmPin): DfmItem {
  const now = new Date().toISOString()
  const geometry = pin.viewMode === '3d' && pin.position && pin.normal
    ? { position: pin.position, normal: pin.normal, ...(pin.cameraState ? { cameraState: pin.cameraState } : {}) }
    : undefined
  return {
    id: pin.tempId,
    code: balloonLabel(pin.pinNumber),
    title: pin.title,
    description: pin.description,
    location: pin.location,
    priority: pin.priority,
    category: pin.category,
    status: 'open',
    commentCount: pin.description ? 1 : 0,
    pinNumber: pin.pinNumber,
    pinX: pin.pinX,
    pinY: pin.pinY,
    file_version_id: pin.fileVersionId,
    ...pendingPinThreadIdentity(pin),
    shape: pin.viewMode === '3d' ? 'pin_3d' : 'pin',
    ...(geometry ? { geometry } : {}),
    comments: pin.description ? [descriptionComment({
      id: `${pin.tempId}:description`,
      body: pin.description,
      timestamp: now,
      authorRoleLabel: 'Draft',
    })] : [],
    createdAt: now,
    updatedAt: now,
    latestActivityAt: now,
    _pendingStatus: pin.status,
    _pendingError: pin.error,
    _tempId: pin.tempId,
  }
}

function committedPendingPinToDfmItem(pin: PendingDfmPin, threadId: string, pinNumber: number): DfmItem {
  const geometry = pin.viewMode === '3d' && pin.position && pin.normal
    ? { position: pin.position, normal: pin.normal, ...(pin.cameraState ? { cameraState: pin.cameraState } : {}) }
    : undefined

  const now = new Date().toISOString()

  return {
    id: threadId,
    code: balloonLabel(pinNumber),
    title: pin.title,
    description: pin.description,
    location: pin.location,
    priority: pin.priority,
    category: pin.category,
    status: 'open',
    commentCount: pin.description ? 1 : 0,
    pinNumber,
    pinX: pin.pinX,
    pinY: pin.pinY,
    file_version_id: pin.fileVersionId,
    ...pendingPinThreadIdentity(pin),
    shape: pin.viewMode === '3d' ? 'pin_3d' : 'pin',
    ...(geometry ? { geometry } : {}),
    createdAt: now,
    updatedAt: now,
    latestActivityAt: now,
    comments: pin.description ? [descriptionComment({
      id: `${threadId}:description`,
      body: pin.description,
      timestamp: now,
      authorRoleLabel: 'Creator',
    })] : [],
  }
}

function committedPendingPinToAnnotation3d(
  pin: PendingDfmPin,
  threadId: string,
  annotationId: string | null,
): ParsedAnnotation3d | null {
  if (pin.viewMode !== '3d' || !pin.position || !pin.normal || !annotationId) return null

  const now = new Date().toISOString()
  return {
    id: annotationId,
    thread_id: threadId,
    file_version_id: pin.fileVersionId,
    page_number: 1,
    shape: 'pin_3d',
    geometry: {
      position: pin.position,
      normal: pin.normal,
      ...(pin.cameraState ? { cameraState: pin.cameraState } : {}),
    },
    created_at: now,
    updated_at: now,
  }
}

function pendingPinWithProgressToDfmItem(pin: PendingDfmPin): DfmItem {
  if (!pin.createdResult) return pendingPinToDfmItem(pin)
  const item = committedPendingPinToDfmItem(
    pin,
    pin.createdResult.thread_id,
    pin.createdResult.dfm_pin_number ?? pin.pinNumber,
  )
  return {
    ...item,
    _pendingStatus: pin.status,
    _pendingError: pin.error,
    _tempId: pin.tempId,
  }
}

/**
 * DFM items from the DB merged with in-flight pending pins.
 * Single merge point - consumers don't need to know about pending state.
 */
export function useMergedDfmItems(projectId: string | undefined, options: UseDfmItemsOptions = {}) {
  const query = useDfmItems(projectId, options)
  const { user } = useAuth()
  const userId = user?.id
  const pendingPins = usePendingDfmPinDraftStore((state) => state.pendingPins)
  const reviewSessionId = options.reviewSessionId
  const excludeActiveReviewIds = options.excludeActiveReviewIds
  const excludeAllReviewSessions = options.excludeAllReviewSessions
  const fileVersionId = options.fileVersionId
  const snapshotScope = options.snapshotScope

  const items = useMemo(() => {
    const fromDb = query.data ?? []
    const fromPending = pendingPins
      .filter((p) => {
        if (!userId || p.ownerUserId !== userId) return false
        if (p.projectId !== projectId) return false
        if (fileVersionId && p.fileVersionId !== fileVersionId) return false
        if (!pendingPinMatchesSnapshotScope(p, snapshotScope)) return false
        if (excludeAllReviewSessions) {
          return !p.rpcInput.p_review_session_id
        }
        if (excludeActiveReviewIds?.length) {
          const pinReviewId = typeof p.rpcInput.p_review_session_id === 'string' ? p.rpcInput.p_review_session_id : null
          return !pinReviewId || !excludeActiveReviewIds.includes(pinReviewId)
        }
        if (!reviewSessionId) return true
        return p.rpcInput.p_review_session_id === reviewSessionId
      })
      .map(pendingPinWithProgressToDfmItem)
    const pendingIds = new Set(fromPending.map((item) => item.id))
    return sortDfmItemsByPriority([
      ...fromDb.filter((item) => !pendingIds.has(item.id)),
      ...fromPending,
    ])
  }, [
    query.data,
    pendingPins,
    projectId,
    reviewSessionId,
    excludeActiveReviewIds,
    excludeAllReviewSessions,
    fileVersionId,
    snapshotScope,
    userId,
  ])

  const triage = useMemo(() => {
    const byStatus = new Map<string, DfmItem[]>()
    const byCategory = new Map<string, DfmItem[]>()
    const byPriority = new Map<IssuePriority, DfmItem[]>()

    for (const priority of DFM_PRIORITY_SORT_VALUES) byPriority.set(priority, [])

    for (const item of items) {
      byStatus.set(item.status, [...(byStatus.get(item.status) ?? []), item])
      byCategory.set(item.category ?? 'general', [...(byCategory.get(item.category ?? 'general') ?? []), item])
      byPriority.set(item.priority, [...(byPriority.get(item.priority) ?? []), item])
    }

    return {
      byStatus,
      byCategory,
      byPriority,
      counts: {
        open: items.filter((item) => item.status !== 'resolved').length,
        priority: Object.fromEntries(
          DFM_PRIORITY_SORT_VALUES.map((priority) => [priority, byPriority.get(priority)?.length ?? 0]),
        ) as Record<IssuePriority, number>,
      },
    }
  }, [items])

  return { ...query, data: items, items, triage }
}

// ── Unified DFM pin creation (2D + 3D) ──────────────────────────

export interface DfmPinInput {
  projectId: string
  fileVersionId: string
  reviewSessionId?: string
  title: string
  description: string
  priority?: IssuePriority
  severity: NonNullable<ProjectIssueCommandWire['severity']>
  category?: AnnotationCategory
  location?: string

  // 2D
  pinX?: number
  pinY?: number
  pageNumber?: number

  // 3D
  position?: Annotation3dVector
  normal?: Annotation3dVector
  cameraState?: { position: Annotation3dVector; target: Annotation3dVector; zoom?: number }

  attachments?: File[]
  /** Draft markup strokes drawn while composing — saved as an associated
   *  freehand annotation on the created thread (2D only). */
  markupStrokes?: unknown[]
}

function isRaiseOnRevision(error: unknown): boolean {
  return Boolean(error) && typeof error === 'object' && (error as { code?: unknown }).code === 'raise_on_revision'
}

async function createDfmThreadFromRpcInput(
  rpcInput: CreateThreadRpcArgs,
): Promise<CreateThreadRpcResult> {
  const title = rpcInput.p_title?.trim()
  if (!title) throw new Error('Add a comment title before saving.')
  if (!rpcInput.p_severity) throw new Error('Pick a severity before saving.')
  const operationId = rpcInput.p_operation_id ?? crypto.randomUUID()
  const command: ProjectIssueCommandWire = {
    file_version_id: rpcInput.p_file_version_id,
    thread_type: rpcInput.p_thread_type ?? 'note',
    title,
    severity: rpcInput.p_severity,
    body: rpcInput.p_body ?? '',
    message_body: rpcInput.p_message_body,
    message_type: 'comment',
    annotation_page_number: rpcInput.p_annotation_page_number ?? 1,
    annotation_shape: rpcInput.p_annotation_shape,
    annotation_x: rpcInput.p_annotation_x,
    annotation_y: rpcInput.p_annotation_y,
    annotation_geometry: (rpcInput.p_annotation_geometry as Record<string, unknown> | undefined) ?? {},
    priority: rpcInput.p_dfm_priority,
    category: rpcInput.p_dfm_category,
    location_label: rpcInput.p_dfm_location_label,
    pin_number: rpcInput.p_dfm_pin_number,
    workflow_status: 'open',
  }
  // On a snapshot the item is raised on its revision by number, naming the
  // shown draft; on a file alone, or always in a review session, it goes to
  // the project route, which keeps `review_session_id` (21-issues-tasks F0).
  const revisionNumber = rpcInput.p_revision_number ?? null
  const thread = rpcInput.p_part_id && revisionNumber !== null && !rpcInput.p_review_session_id
    ? await raiseRevisionIssue({
        partId: rpcInput.p_part_id,
        revisionNumber,
        operationId,
        command: rpcInput.p_draft_id ? { ...command, draft_id: rpcInput.p_draft_id } : command,
      })
    : await createProjectIssue({
        projectId: rpcInput.p_project_id,
        operationId,
        command: { ...command, review_session_id: rpcInput.p_review_session_id },
      })
  return {
    thread_id: thread.id,
    message_id: thread.messages?.[0]?.id ?? null,
    annotation_id: thread.annotations?.find((annotation) => annotation.shape !== 'freehand')?.id ?? null,
    dfm_pin_number: thread.dfm_detail?.pin_number ?? null,
  }
}

/**
 * Insert an associated freehand markup annotation on an existing thread.
 * Reused by the composer create flow and pending-pin retry. Never throws.
 */
async function linkMarkupStrokes(input: {
  threadId: string
  projectId: string
  fileVersionId: string
  batchId: string
  strokes: unknown[]
}): Promise<boolean> {
  try {
    await saveCollaborationMarkup({
      issueId: input.threadId,
      operationId: input.batchId,
      command: { mode: 'append', batch_id: input.batchId, strokes: input.strokes },
    })
    return true
  } catch (error) {
    console.error('Failed to attach markup to the comment:', error)
    return false
  }
}

export function useCreateDfmPin(snapshotScope?: SnapshotDfmCommentScope) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const userId = user?.id
  const addPendingPin = usePendingDfmPinDraftStore((state) => state.addPendingPin)
  const updatePendingPinStatus = usePendingDfmPinDraftStore((state) => state.updatePendingPinStatus)
  const recordPendingPinCreatedResult = usePendingDfmPinDraftStore((state) => state.recordPendingPinCreatedResult)
  const markPendingPinAttachmentComplete = usePendingDfmPinDraftStore((state) => state.markPendingPinAttachmentComplete)
  const markPendingPinMarkupComplete = usePendingDfmPinDraftStore((state) => state.markPendingPinMarkupComplete)
  const claimPendingPinRetry = usePendingDfmPinDraftStore((state) => state.claimPendingPinRetry)
  const removePendingPin = usePendingDfmPinDraftStore((state) => state.removePendingPin)

  const refreshPinQueries = useCallback((projectId: string, ownerUserId: string) => {
    if (!isCurrentAuthUser(ownerUserId)) return
    void Promise.all([
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', projectId],
        predicate: (query) => query.queryKey.includes('__user__') && query.queryKey.includes(ownerUserId),
      }),
      queryClient.invalidateQueries({ queryKey: ['issues', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['annotations'] }),
      invalidateProjectCommentTargets(queryClient, projectId, ownerUserId),
    ]).catch((error) => {
      console.error('Failed to refresh DFM pin queries:', error)
    })
  }, [queryClient])

  const commitCreatedPin = useCallback((pin: PendingDfmPin, result: CreateThreadRpcResult) => {
    if (pin.createdResult && (
      pin.createdResult.thread_id !== result.thread_id
      || pin.createdResult.message_id !== result.message_id
      || pin.createdResult.annotation_id !== result.annotation_id
      || pin.createdResult.dfm_pin_number !== result.dfm_pin_number
    )) {
      throw new Error('The retried comment returned a different creation result.')
    }

    recordPendingPinCreatedResult(pin.tempId, pin.ownerUserId, result)
    const pinNumber = result.dfm_pin_number ?? pin.pinNumber
    if (!isCurrentAuthUser(pin.ownerUserId)) {
      return { threadId: result.thread_id, pinNumber }
    }

    const committedItem = committedPendingPinToDfmItem(pin, result.thread_id, pinNumber)
    const reviewSessionId = typeof pin.rpcInput.p_review_session_id === 'string'
      ? pin.rpcInput.p_review_session_id
      : null
    const snapshotPartId = typeof pin.rpcInput.p_part_id === 'string' ? pin.rpcInput.p_part_id : null
    const snapshotCheckinId = typeof pin.rpcInput.p_checkin_id === 'string' ? pin.rpcInput.p_checkin_id : null
    const snapshotReleaseNodeId = typeof pin.rpcInput.p_release_node_id === 'string'
      ? pin.rpcInput.p_release_node_id
      : null
    const snapshotRevisionNumber = typeof pin.rpcInput.p_revision_number === 'number'
      ? pin.rpcInput.p_revision_number
      : null
    const committedSnapshotScope: SnapshotDfmScope | null = snapshotPartId && snapshotCheckinId && snapshotReleaseNodeId
      ? {
          partId: snapshotPartId,
          checkinId: snapshotCheckinId,
          releaseNodeId: snapshotReleaseNodeId,
          revisionNumber: snapshotRevisionNumber,
          fileVersionId: pin.fileVersionId,
        }
      : null
    const canonicalQueryKey = [
      'dfm-items',
      pin.projectId,
      reviewSessionId,
      committedSnapshotScope,
      '__user__',
      pin.ownerUserId,
    ]
    const appendCommittedItem = (current: DfmItem[] = []) => {
      if (current.some((item) => item.id === result.thread_id)) return current
      return [...current, committedItem]
    }
    queryClient.setQueryData<DfmItem[]>(canonicalQueryKey, appendCommittedItem)
    const liveQueries = queryClient.getQueriesData<DfmItem[]>({
      queryKey: ['dfm-items', pin.projectId],
    })
    for (const [queryKey] of liveQueries) {
      const scopeIndex = queryKey.length - 3
      const cachedScope = queryKey[scopeIndex]
      const scopeMatches = committedSnapshotScope
        ? !!cachedScope
          && typeof cachedScope === 'object'
          && (cachedScope as Partial<SnapshotDfmScope>).partId === committedSnapshotScope.partId
          && (cachedScope as Partial<SnapshotDfmScope>).checkinId === committedSnapshotScope.checkinId
          && (cachedScope as Partial<SnapshotDfmScope>).fileVersionId === committedSnapshotScope.fileVersionId
        : cachedScope === null
      if (!scopeMatches
        || queryKey.at(-2) !== '__user__'
        || queryKey.at(-1) !== pin.ownerUserId) continue

      const queryMode = queryKey[2]
      const acceptsReviewScope = queryMode === '__exclude_all_reviews__'
        ? reviewSessionId === null
        : queryMode === '__exclude__'
          ? reviewSessionId === null || !queryKey.slice(3, scopeIndex).includes(reviewSessionId)
          : queryMode === null || queryMode === reviewSessionId
      if (acceptsReviewScope) {
        queryClient.setQueryData<DfmItem[]>(queryKey, appendCommittedItem)
      }
    }

    const committedAnnotation = committedPendingPinToAnnotation3d(pin, result.thread_id, result.annotation_id)
    if (committedAnnotation) {
      queryClient.setQueryData<ParsedAnnotation3d[]>([
        'annotations',
        '3d',
        pin.fileVersionId,
        pin.projectId,
        committedSnapshotScope,
      ], (current = []) => {
        if (current.some((annotation) => annotation.id === committedAnnotation.id)) return current
        return [...current, committedAnnotation]
      })
    }

    refreshPinQueries(pin.projectId, pin.ownerUserId)

    return {
      threadId: result.thread_id,
      pinNumber,
    }
  }, [queryClient, recordPendingPinCreatedResult, refreshPinQueries])

  const completePostCreateSideEffects = useCallback(async (
    pin: PendingDfmPin,
    result: CreateThreadRpcResult,
  ): Promise<boolean> => {
    const stillOwnedAndRetained = () => isCurrentAuthUser(pin.ownerUserId)
      && usePendingDfmPinDraftStore.getState().pendingPins.some((candidate) =>
        candidate.tempId === pin.tempId && candidate.ownerUserId === pin.ownerUserId,
      )

    if (!stillOwnedAndRetained()) return false

    const completedAttachmentIds = new Set(pin.completedAttachmentOperationIds ?? [])
    const failedAttachments: string[] = []
    let linkedSomething = false

    for (const [index, file] of (pin.attachments ?? []).entries()) {
      const operationId = pin.attachmentOperationIds?.[index]
      if (!operationId) {
        failedAttachments.push(file.name)
        continue
      }
      if (completedAttachmentIds.has(operationId)) continue

      try {
        const failed = await uploadThreadAttachments({
          projectId: pin.projectId,
          threadId: result.thread_id,
          files: [file],
          userId: pin.ownerUserId,
          operationIds: [operationId],
        })
        if (!stillOwnedAndRetained()) return false
        if (failed.length) {
          failedAttachments.push(file.name)
        } else {
          completedAttachmentIds.add(operationId)
          markPendingPinAttachmentComplete(pin.tempId, pin.ownerUserId, operationId)
          linkedSomething = true
        }
      } catch (error) {
        console.error(`Failed to finish attachment “${file.name}”:`, error)
        if (!stillOwnedAndRetained()) return false
        failedAttachments.push(file.name)
      }
    }

    let markupLinked = pin.markupLinked === true
    let markupFailed = false
    if (pin.markupStrokes?.length && !markupLinked) {
      if (!pin.markupBatchId) {
        markupFailed = true
      } else {
        markupLinked = await linkMarkupStrokes({
          threadId: result.thread_id,
          projectId: pin.projectId,
          fileVersionId: pin.fileVersionId,
          batchId: pin.markupBatchId,
          strokes: pin.markupStrokes,
        })
        if (!stillOwnedAndRetained()) return false
        if (markupLinked) {
          markPendingPinMarkupComplete(pin.tempId, pin.ownerUserId)
          linkedSomething = true
        } else {
          markupFailed = true
        }
      }
    }

    const attachmentsComplete = (pin.attachments ?? []).every((_, index) => {
      const operationId = pin.attachmentOperationIds?.[index]
      return !!operationId && completedAttachmentIds.has(operationId)
    })
    const markupComplete = !pin.markupStrokes?.length || markupLinked

    if (linkedSomething) refreshPinQueries(pin.projectId, pin.ownerUserId)
    if (attachmentsComplete && markupComplete) {
      removePendingPin(pin.tempId, pin.ownerUserId)
      refreshPinQueries(pin.projectId, pin.ownerUserId)
      return true
    }

    const failureParts: string[] = []
    if (failedAttachments.length) {
      failureParts.push(`${failedAttachments.length} attachment${failedAttachments.length === 1 ? '' : 's'} still need to upload: ${failedAttachments.join(', ')}.`)
    }
    if (markupFailed) failureParts.push('The markup still needs to be attached.')
    const message = `Item created, but ${failureParts.join(' ')}`
    updatePendingPinStatus(pin.tempId, pin.ownerUserId, 'failed', message)
    if (stillOwnedAndRetained()) toast.error(message)
    return false
  }, [
    markPendingPinAttachmentComplete,
    markPendingPinMarkupComplete,
    refreshPinQueries,
    removePendingPin,
    updatePendingPinStatus,
  ])

  const createPin = useCallback(async (input: DfmPinInput) => {
    if (!isCurrentAuthUser(userId)) {
      throw new Error('Your account changed. Please try creating the comment again.')
    }
    if (!!input.position !== !!input.normal) {
      throw new Error('3D DFM pins require both a position and surface normal.')
    }
    const title = input.title.trim()
    if (!title) throw new Error('Add a comment title before saving.')
    if (!input.severity) throw new Error('Pick a severity before saving.')
    const is3d = !!input.position
    const viewMode = is3d ? '3d' as const : '2d' as const
    const operationId = crypto.randomUUID()
    const tempId = `pending-${operationId}`

    const existing = queryClient
      .getQueriesData<DfmItem[]>({ queryKey: ['dfm-items', input.projectId] })
      .filter(([queryKey]) => queryKey.includes('__user__') && queryKey.includes(userId))
      .flatMap(([, items]) => items ?? [])
      .filter((item) => item.file_version_id === input.fileVersionId)
    const pendingPins = usePendingDfmPinDraftStore.getState().pendingPins.filter((p) =>
      p.ownerUserId === userId && p.projectId === input.projectId && p.fileVersionId === input.fileVersionId,
    )
    const maxPin = Math.max(
      existing.reduce((max, i) => Math.max(max, i.pinNumber), 0),
      pendingPins.reduce((max, p) => Math.max(max, p.pinNumber), 0),
    )
    const pinNumber = maxPin + 1

    const shape = is3d ? 'pin_3d' : 'pin'
    const geometry: Record<string, unknown> = is3d
      ? { position: input.position, normal: input.normal, cameraState: input.cameraState }
      : {}

    const rpcInput: CreateThreadRpcArgs = {
      p_project_id: input.projectId,
      p_file_version_id: input.fileVersionId,
      p_part_id: snapshotScope?.partId,
      p_checkin_id: snapshotScope?.checkinId,
      p_release_node_id: snapshotScope?.releaseNodeId,
      p_revision_number: snapshotScope?.revisionNumber ?? null,
      ...(snapshotScope?.draftId ? { p_draft_id: snapshotScope?.draftId } : {}),
      p_review_session_id: input.reviewSessionId,
      // A DFM item is a Finding (21-issues-tasks B9: the four kinds only).
      p_thread_type: 'finding',
      p_title: title,
      p_body: '',
      p_message_body: input.description.trim() || undefined,
      p_message_type: 'comment',
      p_annotation_page_number: input.pageNumber ?? 1,
      p_annotation_shape: shape as CreateThreadRpcArgs['p_annotation_shape'],
      p_annotation_x: is3d ? undefined : (input.pinX ?? 0),
      p_annotation_y: is3d ? undefined : (input.pinY ?? 0),
      p_annotation_geometry: geometry as Json,
      p_dfm_priority: input.priority ?? DEFAULT_DFM_PRIORITY,
      p_severity: input.severity,
      p_dfm_category: (input.category ?? 'general') as CreateThreadRpcArgs['p_dfm_category'],
      p_dfm_location_label: input.location ?? (is3d ? FILE_KIND_COPY.model3d : 'Page 1'),
      p_dfm_workflow_status: 'open',
      p_operation_id: operationId,
    }

    const pendingPin: PendingDfmPin = {
      tempId,
      ownerUserId: userId,
      projectId: input.projectId,
      fileVersionId: input.fileVersionId,
      viewMode,
      status: 'saving',
      pinNumber,
      priority: input.priority ?? DEFAULT_DFM_PRIORITY,
      title,
      description: input.description,
      category: input.category ?? 'general',
      location: input.location ?? (is3d ? FILE_KIND_COPY.model3d : 'Page 1'),
      pinX: input.pinX ?? 0,
      pinY: input.pinY ?? 0,
      position: input.position,
      normal: input.normal,
      cameraState: input.cameraState,
      attachments: input.attachments,
      attachmentOperationIds: input.attachments?.map(() => crypto.randomUUID()),
      markupStrokes: input.markupStrokes,
      markupBatchId: input.markupStrokes?.length ? crypto.randomUUID() : undefined,
      rpcInput,
    }

    addPendingPin(pendingPin)

    try {
      const data = await createDfmThreadFromRpcInput(rpcInput)

      const checkpointedPin = { ...pendingPin, createdResult: data }
      const created = commitCreatedPin(checkpointedPin, data)
      await completePostCreateSideEffects(checkpointedPin, data)
      return created
    } catch (err) {
      const message = projectPermissionErrorMessage(err, 'threads.write', 'Failed to create thread.')
      // A raise on a shown draft is refused for good ("Raise it on Rev 2."):
      // no retry would land it, so the pending pin goes with the toast.
      if (isProjectPermissionDeniedError(err) || isRaiseOnRevision(err)) {
        removePendingPin(tempId, pendingPin.ownerUserId)
        if (isCurrentAuthUser(pendingPin.ownerUserId)) {
          toast.error(message)
        }
        throw err
      }
      updatePendingPinStatus(tempId, pendingPin.ownerUserId, 'failed', message)
      throw err
    }
  }, [
    queryClient,
    addPendingPin,
    removePendingPin,
    updatePendingPinStatus,
    commitCreatedPin,
    completePostCreateSideEffects,
    snapshotScope?.checkinId,
    snapshotScope?.draftId,
    snapshotScope?.partId,
    snapshotScope?.releaseNodeId,
    snapshotScope?.revisionNumber,
    userId,
  ])

  const retryPin = useCallback(async (tempId: string) => {
    if (!isCurrentAuthUser(userId)) return
    const pin = claimPendingPinRetry(tempId, userId)
    if (!pin) return

    try {
      let createResult = pin.createdResult
      if (!createResult) {
        createResult = await createDfmThreadFromRpcInput(pin.rpcInput as CreateThreadRpcArgs)
      }

      const checkpointedPin = { ...pin, createdResult: createResult }
      const created = commitCreatedPin(checkpointedPin, createResult)
      await completePostCreateSideEffects(checkpointedPin, createResult)
      return created
    } catch (err) {
      const message = projectPermissionErrorMessage(err, 'threads.write', 'Retry failed.')
      if (isProjectPermissionDeniedError(err)) {
        removePendingPin(tempId, pin.ownerUserId)
        if (isCurrentAuthUser(pin.ownerUserId)) {
          toast.error(message)
        }
        throw err
      }
      updatePendingPinStatus(tempId, pin.ownerUserId, 'failed', message)
      throw err
    }
  }, [
    claimPendingPinRetry,
    removePendingPin,
    updatePendingPinStatus,
    commitCreatedPin,
    completePostCreateSideEffects,
    userId,
  ])

  const dismissPin = useCallback((tempId: string) => {
    if (userId) removePendingPin(tempId, userId)
  }, [removePendingPin, userId])

  return { createPin, retryPin, dismissPin }
}

export function useDeleteDfmItem() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const operationIdsRef = useRef(new Map<string, string>())

  return useMutation({
    mutationFn: async ({ itemId, projectId }: { itemId: string; projectId: string }) => {
      if (!isCurrentAuthUser(user?.id)) {
        throw new Error('Your account changed. Please try deleting the comment again.')
      }
      const operationId = operationIdsRef.current.get(itemId) ?? crypto.randomUUID()
      operationIdsRef.current.set(itemId, operationId)
      await deleteCollaborationIssue({ issueId: itemId, operationId })
      if (!isCurrentAuthUser(user.id)) {
        throw new Error('Your account changed. Please try deleting the comment again.')
      }
      operationIdsRef.current.delete(itemId)
      return { projectId, attachmentCleanupFailed: false }
    },
    onMutate: () => ({ initiatingUserId: user?.id ?? null }),
    onSettled: (data, _error, variables, context) => {
      if (
        context?.initiatingUserId
        && isCurrentAuthUser(context.initiatingUserId)
      ) {
        queryClient.invalidateQueries({
          queryKey: ['dfm-items', variables.projectId],
          predicate: (query) => query.queryKey.includes('__user__')
            && query.queryKey.includes(context.initiatingUserId!),
        })
        queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
        queryClient.invalidateQueries({ queryKey: ['annotations'] })
        void invalidateProjectCommentTargets(
          queryClient,
          variables.projectId,
          context.initiatingUserId,
        )
      }
      if (
        data?.attachmentCleanupFailed
        && context?.initiatingUserId
        && isCurrentAuthUser(context.initiatingUserId)
      ) {
        toast.warning('The comment was deleted, but one or more attachment files need cleanup.')
      }
    },
  })
}

/**
 * A geometry write that goes through the Issue pin command. An ordinary
 * project Issue's pin moves only by `PUT /issues/{id}/pin`: the Issue PATCH
 * answers 409 `pin_command_required` for its geometry. `position` is what
 * moves, `{ labelOffset }` alone for the marker; the API keeps the saved
 * anchor, camera and offset that the command leaves out.
 */
export interface IssuePinGeometryCommand {
  fileVersionId: string
  severity: IssuePinSeverityWire
  position: Record<string, unknown>
}

export function useUpdateAnnotationGeometry() {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async ({
      itemId,
      projectId,
      geometry,
      pin,
    }: {
      itemId: string
      projectId: string
      /** The full geometry the caches show until the server answers. */
      geometry: Record<string, unknown>
      /** Set for an Issue pin; the write then goes through the pin command. */
      pin?: IssuePinGeometryCommand
    }) => {
      if (!isCurrentAuthUser(user?.id)) {
        throw new Error('Your account changed. Please try updating the annotation again.')
      }
      if (pin) {
        await putCollaborationIssuePin({
          issueId: itemId,
          operationId: crypto.randomUUID(),
          fileVersionId: pin.fileVersionId,
          position: pin.position,
          severity: pin.severity,
        })
      } else {
        await updateCollaborationIssue({
          issueId: itemId,
          operationId: crypto.randomUUID(),
          command: { annotation_geometry: geometry },
        })
      }
      return { itemId, projectId, geometry }
    },
    onMutate: async (variables) => {
      const initiatingUserId = user?.id ?? null
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the annotation again.')
      }
      await Promise.all([
        queryClient.cancelQueries({
          queryKey: ['dfm-items', variables.projectId],
          predicate: (query) => query.queryKey.includes('__user__') && query.queryKey.includes(initiatingUserId),
        }),
        queryClient.cancelQueries({ queryKey: ['annotations', '3d'] }),
      ])
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the annotation again.')
      }

      const dfmQueries = queryClient.getQueriesData<DfmItem[]>({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__') && query.queryKey.includes(initiatingUserId),
      })
      const annotation3dQueries = queryClient.getQueriesData<ParsedAnnotation3d[]>({ queryKey: ['annotations', '3d'] })

      for (const [queryKey, items] of dfmQueries) {
        queryClient.setQueryData<DfmItem[]>(queryKey, (items ?? []).map((item) =>
          item.id === variables.itemId
            ? { ...item, geometry: variables.geometry }
            : item,
        ))
      }

      for (const [queryKey, annotations] of annotation3dQueries) {
        queryClient.setQueryData<ParsedAnnotation3d[]>(queryKey, (annotations ?? []).map((annotation) =>
          annotation.thread_id === variables.itemId
            ? { ...annotation, geometry: { ...annotation.geometry, ...variables.geometry } as ParsedAnnotation3d['geometry'] }
            : annotation,
        ))
      }

      return { initiatingUserId, dfmQueries, annotation3dQueries }
    },
    onError: (_error, _variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      for (const [queryKey, items] of context?.dfmQueries ?? []) {
        queryClient.setQueryData(queryKey, items)
      }
      for (const [queryKey, annotations] of context?.annotation3dQueries ?? []) {
        queryClient.setQueryData(queryKey, annotations)
      }
    },
    onSettled: (_data, _error, variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__')
          && query.queryKey.includes(context.initiatingUserId),
      })
      queryClient.invalidateQueries({ queryKey: ['annotations', '3d'] })
    },
  })
}

/**
 * Move a 2D pin's anchor (the part-touching end). Unlike the balloon offset
 * (which lives in `geometry.labelOffset` and is persisted by
 * useUpdateAnnotationGeometry), the 2D anchor is the `x_percent`/`y_percent`
 * columns - so repositioning it writes those directly. Optimistically updates
 * the dfm-items cache so the balloon jumps to the new spot immediately.
 */
export function useUpdateAnnotation2dPosition() {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async ({
      itemId,
      projectId,
      pinX,
      pinY,
    }: {
      itemId: string
      projectId: string
      pinX: number
      pinY: number
    }) => {
      if (!isCurrentAuthUser(user?.id)) {
        throw new Error('Your account changed. Please try repositioning the annotation again.')
      }
      await updateCollaborationIssue({
        issueId: itemId,
        operationId: crypto.randomUUID(),
        command: { annotation_x: pinX, annotation_y: pinY },
      })
      return { itemId, projectId, pinX, pinY }
    },
    onMutate: async (variables) => {
      const initiatingUserId = user?.id ?? null
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try repositioning the annotation again.')
      }
      await queryClient.cancelQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__') && query.queryKey.includes(initiatingUserId),
      })
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try repositioning the annotation again.')
      }

      const dfmQueries = queryClient.getQueriesData<DfmItem[]>({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__') && query.queryKey.includes(initiatingUserId),
      })
      for (const [queryKey, items] of dfmQueries) {
        queryClient.setQueryData<DfmItem[]>(queryKey, (items ?? []).map((item) =>
          item.id === variables.itemId
            ? { ...item, pinX: variables.pinX, pinY: variables.pinY }
            : item,
        ))
      }

      return { initiatingUserId, dfmQueries }
    },
    onError: (_error, _variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      for (const [queryKey, items] of context?.dfmQueries ?? []) {
        queryClient.setQueryData(queryKey, items)
      }
    },
    onSettled: (_data, _error, variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__')
          && query.queryKey.includes(context.initiatingUserId),
      })
      queryClient.invalidateQueries({ queryKey: ['annotations'] })
    },
  })
}

/**
 * Resolve closes with the item's line as its outcome (a Finding needs one,
 * else 422 `outcome_required`); reopen has its own route. The PATCH no longer
 * takes a status (21-issues-tasks F0).
 */
async function setDfmIssueStatus(input: {
  issueId: string
  status: 'open' | 'resolved'
  outcome: string
  operationId: string
}) {
  const data = input.status === 'resolved'
    ? await closeCollaborationIssue({
        issueId: input.issueId,
        operationId: input.operationId,
        outcome: input.outcome,
      })
    : await reopenCollaborationIssue({ issueId: input.issueId, operationId: input.operationId })
  const landed = input.status === 'resolved'
    ? data.status === 'resolved' || data.status === 'closed'
    : data.status === 'open' || data.status === 'in_progress'
  if (data.id !== input.issueId || !landed) {
    throw new Error('The comment status update returned an unexpected result.')
  }
  return data
}

export function useTransitionDfmThreadStatus() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async ({
      threadId,
      projectId,
      status,
      messageBody,
      operationId,
    }: {
      threadId: string
      projectId: string
      status: 'open' | 'resolved'
      messageBody: string
      operationId: string
    }) => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      const data = await setDfmIssueStatus({ issueId: threadId, status, outcome: messageBody, operationId })

      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      return { ...data, projectId }
    },
    onMutate: () => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      return { initiatingUserId }
    },
    onSettled: (_data, _error, variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__')
          && query.queryKey.includes(context.initiatingUserId),
      })
      queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['issue-messages', variables.threadId] })
      void invalidateProjectCommentTargets(
        queryClient,
        variables.projectId,
        context.initiatingUserId,
      )
    },
  })
}

export function useUpdateDfmItemStatus() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null
  const operationIdsRef = useRef(new Map<string, { operationId: string; messageBody: string }>())

  return useMutation({
    mutationFn: async ({
      itemId,
      projectId,
      status,
    }: {
      itemId: string
      projectId: string
      status: 'open' | 'resolved'
    }) => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      const operationKey = `${itemId}:${status}`
      const operation = operationIdsRef.current.get(operationKey) ?? {
        operationId: crypto.randomUUID(),
        messageBody: status === 'resolved' ? 'This item was resolved' : 'This item was reopened',
      }
      operationIdsRef.current.set(operationKey, operation)
      const data = await setDfmIssueStatus({
        issueId: itemId,
        status,
        outcome: operation.messageBody,
        operationId: operation.operationId,
      })

      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      operationIdsRef.current.delete(operationKey)
      return { projectId, itemId, ...data }
    },
    onMutate: () => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      return { initiatingUserId }
    },
    onSettled: (_data, _error, variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__')
          && query.queryKey.includes(context.initiatingUserId),
      })
      queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['issue-messages', variables.itemId] })
      void invalidateProjectCommentTargets(
        queryClient,
        variables.projectId,
        context.initiatingUserId,
      )
    },
  })
}

export function useUpdateDfmItemPriority() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async ({
      itemId,
      projectId,
      priority,
    }: {
      itemId: string
      projectId: string
      priority: IssuePriority
    }) => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the priority again.')
      }
      const data = await updateCollaborationIssue({
        issueId: itemId,
        operationId: crypto.randomUUID(),
        command: { priority },
      })

      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the priority again.')
      }
      const resultThreadId = 'thread_id' in data ? data.thread_id : data.id
      const resultPriority = 'priority' in data ? data.priority : data.dfm_detail?.priority
      if (resultThreadId !== itemId || resultPriority !== priority) {
        throw new Error('The comment priority update returned an unexpected result.')
      }
      return { projectId, itemId, priority }
    },
    onMutate: () => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the priority again.')
      }
      return { initiatingUserId }
    },
    onSettled: (_data, _error, variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__')
          && query.queryKey.includes(context.initiatingUserId),
      })
      queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
      void invalidateProjectCommentTargets(
        queryClient,
        variables.projectId,
        context.initiatingUserId,
      )
    },
  })
}

export function useUpdateDfmItem() {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async ({
      itemId,
      projectId,
      description,
      category,
    }: {
      itemId: string
      projectId: string
      description?: string
      category?: AnnotationCategory
    }) => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      await updateCollaborationIssue({
        issueId: itemId,
        operationId: crypto.randomUUID(),
        command: {
          ...(description !== undefined ? { body: description } : {}),
          ...(category !== undefined ? { category } : {}),
        },
      })
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      return { projectId, itemId }
    },
    onMutate: () => {
      if (!isCurrentAuthUser(initiatingUserId)) {
        throw new Error('Your account changed. Please try updating the comment again.')
      }
      return { initiatingUserId }
    },
    onSettled: (_data, _error, variables, context) => {
      if (!isCurrentAuthUser(context?.initiatingUserId)) return
      queryClient.invalidateQueries({
        queryKey: ['dfm-items', variables.projectId],
        predicate: (query) => query.queryKey.includes('__user__')
          && query.queryKey.includes(context.initiatingUserId),
      })
      queryClient.invalidateQueries({ queryKey: ['issues', variables.projectId] })
      queryClient.invalidateQueries({ queryKey: ['issue-messages', variables.itemId] })
      void invalidateProjectCommentTargets(
        queryClient,
        variables.projectId,
        context.initiatingUserId,
      )
    },
  })
}

/**
 * Rename a DFM pin's title through the Issue's PATCH (`title`): the rename
 * command went with 21-issues-tasks, and everyone in the org edits any
 * Issue's title (R128). Invalidating ['dfm-items'] / ['issues'] propagates
 * the new title to every workspace that reads the same source.
 */
export function useRenameDfmItem() {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async ({ itemId, projectId, title }: { itemId: string; projectId: string; title: string }) => {
      if (!user) throw new Error('Authentication required')
      await updateCollaborationIssue({
        issueId: itemId,
        operationId: crypto.randomUUID(),
        command: { title },
      })
      return { projectId, itemId }
    },
    onSuccess: ({ projectId }) => {
      queryClient.invalidateQueries({ queryKey: ['dfm-items', projectId] })
      queryClient.invalidateQueries({ queryKey: ['issues', projectId] })
      if (user?.id) {
        void invalidateProjectCommentTargets(queryClient, projectId, user.id)
      }
    },
  })
}
