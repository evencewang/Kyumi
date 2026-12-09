import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { AlertCircle, Box, Eye, FileText, Link2, Loader2, MessageSquare, PenLine, UserCheck, Users } from 'lucide-react'
import { pdfjs } from 'react-pdf'
import { toast } from 'sonner'
import {
  formatSaveIdentity,
  DisabledReasonTooltip,
  displayProjectIdentity,
  displayReviewIdentity,
  isProjectPermissionDeniedError,
  orderPartFiles,
  projectPermissionErrorMessage,
  THREAD_BODY_MAX_LENGTH,
} from '@/features/_shared'
import { cn } from '@/lib/utils'
import { reviewRoleLabel } from '@/lib/access-display'
import { useAuth } from '@/hooks/use-auth'
import { formatFileSize, useSignedUrl } from '@/hooks/use-files'
import { useProcessingArtifacts } from '@/hooks/use-processing-artifacts'
import { useFileVersionProcessingStatuses } from '@/features/processing'
import {
  ReviewCompletionPanel,
  ReviewDrawingSurface,
  ReviewPackageFilesPanel,
  ReviewWorkspaceHeader,
  ReviewWorkspaceSidePanel,
  preferredReviewFile,
  reviewReturnOccurrenceOrigin,
  selectReviewDfmItems,
  useReviewFreshness,
  useReviewWorkspaceActions,
  useReviewWorkspaceBundle,
} from '@/features/reviews'
import { CommentPopover } from '@/components/workspace/CommentPopover'
import {
  PinCreationForm,
  ReviewFeedbackPanel,
  useAddThreadMessage,
  useCreateDfmPin,
  useMergedDfmItems,
  useRenameDfmItem,
  useTransitionDfmThreadStatus,
  useUpdateAnnotationGeometry,
  type PinCreationFormValues,
} from '@/features/dfm'
import { priorityColor } from '@/components/workspace/constants'
import { LeaderedMarker } from '@/components/workspace/LeaderedMarker'
import { GdtCallout } from '@/components/gdt/GdtCallout'
import type { GdtPayload } from '@/components/gdt/symbols'
import { useDrawingGestures } from '@/hooks/use-drawing-gestures'
import type { DfmItem, LabelOffset, ReviewPackageFile, ReviewUnresolvedIssueSnapshot } from '@/types'
import type { ModelArtifactMetadata } from '@/lib/model-processing-adapter'
import { useBoundedDoubleClick } from '@/hooks/use-bounded-double-click'
import { serializeWorkspaceLocation } from '@/features/workspace-navigation'

const EMPTY_PROCESSING_STATUSES = new Map<string, never>()

function reviewWriteErrorMessage(
  error: unknown,
  permission: string,
  fallback: string,
  deniedReason?: string,
) {
  return isProjectPermissionDeniedError(error) && deniedReason
    ? deniedReason
    : projectPermissionErrorMessage(error, permission, fallback)
}

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

function roleCopy(role: string | undefined) {
  switch (role) {
    case 'assigned_reviewer':
      return { label: reviewRoleLabel(role), tone: 'bg-kyumi-teal-light text-kyumi-teal dark:text-foreground', icon: UserCheck }
    case 'observer':
      return { label: reviewRoleLabel(role), tone: 'bg-[var(--k-sev-info-bg)] text-[var(--k-sev-info-rim)]', icon: Eye }
    case 'requester':
      return { label: reviewRoleLabel(role), tone: 'bg-kyumi-warning-bg text-kyumi-warning-text', icon: Users }
    default:
      return { label: reviewRoleLabel('project_observer'), tone: 'bg-muted text-muted-foreground', icon: Eye }
  }
}

const ZERO_LABEL_OFFSET: LabelOffset = { x: 0, y: 0 }

function isLabelOffset(value: unknown): value is LabelOffset {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.x === 'number' && typeof candidate.y === 'number'
}

function labelOffsetFromGeometry(geometry: Record<string, unknown> | undefined): LabelOffset {
  const labelOffset = geometry?.labelOffset
  return isLabelOffset(labelOffset) ? labelOffset : ZERO_LABEL_OFFSET
}

function optionalLabelOffsetFromGeometry(geometry: Record<string, unknown> | undefined): LabelOffset | undefined {
  const labelOffset = geometry?.labelOffset
  return isLabelOffset(labelOffset) ? labelOffset : undefined
}

function preferredArtifact(file: ReviewPackageFile | null | undefined, artifacts: readonly ModelArtifactMetadata[]) {
  if (!file) return null
  const preferredKinds = file.file_type === 'cad'
    ? ['display', 'proxy', 'original']
    : ['original', 'display', 'thumbnail']

  for (const kind of preferredKinds) {
    const match = artifacts.find((artifact) => artifact.kind === kind && artifact.artifactUrl)
    if (match?.artifactUrl) return match
  }

  return artifacts.find((artifact) => artifact.artifactUrl) ?? null
}

/**
 * The node viewer a review package file opens in: the review workspace has no
 * 3D of its own, it hands a model to the node's viewer (R2-9A, card 4.7).
 */
function nodeViewerHref(
  projectId: string,
  checkin: { id: string; part_id: string; node_id: string } | null | undefined,
  file: ReviewPackageFile,
) {
  const params = checkin
    ? serializeWorkspaceLocation({
        kind: 'file',
        partId: checkin.part_id,
        nodeId: checkin.node_id,
        checkinId: checkin.id,
        fileId: file.file_id,
        fileVersionId: file.file_version_id,
      })
    : serializeWorkspaceLocation({ kind: 'project-file', fileId: file.file_id, fileVersionId: file.file_version_id })
  return `/project/${encodeURIComponent(projectId)}?${params.toString()}`
}

// Version identity (integrate-version-identity): the bundle resolves the version-tree node
// label server-side; unpinned saves fall back to a neutral save identity — never a raw vN.
function packageFileVersionIdentity(file: ReviewPackageFile) {
  return file.version_label ?? formatSaveIdentity(file)
}

const emptyUnresolvedSnapshot: ReviewUnresolvedIssueSnapshot = {
  total: 0,
  by_status: {},
  by_priority: {},
  by_status_priority: [],
}

export function ReviewWorkspace() {
  const { reviewId } = useParams()
  const { search } = useLocation()
  const navigate = useNavigate()
  const drawingRef = useRef<HTMLDivElement>(null)
  const drawingFitRef = useRef<(() => boolean) | null>(null)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [selectedFileVersionId, setSelectedFileVersionId] = useState<string | null>(null)
  const [pendingPinSelect, setPendingPinSelect] = useState<string | null>(null)
  const [isPlacing, setIsPlacing] = useState(false)
  const [pinPosition, setPinPosition] = useState<{ x: number; y: number } | null>(null)
  const [isCreatingFeedback, setIsCreatingFeedback] = useState(false)
  const [pdfNumPages, setPdfNumPages] = useState(1)
  const [zoom, setZoom] = useState(100)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [commentDraft, setCommentDraft] = useState('')
  const commentOperationRef = useRef<{ threadId: string; body: string; operationId: string } | null>(null)
  const commentSubmissionRef = useRef(false)
  const statusOperationsRef = useRef(new Map<string, {
    threadId: string
    status: 'open' | 'resolved'
    operationId: string
    messageBody: string
  }>())
  const statusSubmissionsRef = useRef(new Set<string>())

  const { user } = useAuth()
  const { data: bundle, isLoading, error } = useReviewWorkspaceBundle(reviewId)
  const projectId = bundle?.project.id
  const returnOccurrenceOrigin = reviewReturnOccurrenceOrigin(search)
  const projectIdentity = displayProjectIdentity(bundle?.project.name)
  const reviewIdentity = displayReviewIdentity({
    authoredTitle: bundle?.session.title,
    contextNote: bundle?.session.context_note,
    occurredAt: bundle?.session.requested_at,
  })
  useReviewFreshness({ projectId, userId: user?.id })
  const packageFiles = useMemo(
    () => orderPartFiles(bundle?.package_files ?? []),
    [bundle?.package_files],
  )
  const packageFileVersionIdList = useMemo(
    () => packageFiles.map((file) => file.file_version_id),
    [packageFiles],
  )
  const { data: processingStatuses = EMPTY_PROCESSING_STATUSES } = useFileVersionProcessingStatuses(
    projectId,
    packageFileVersionIdList,
  )
  const packageViewability = useMemo(() => new Map(packageFiles.map((file) => [
    file.file_version_id,
    file.file_type !== 'cad' || processingStatuses.get(file.file_version_id) === 'ready',
  ])), [packageFiles, processingStatuses])
  const selectedFile = packageFiles.find((file) => file.file_version_id === selectedFileVersionId)
    ?? preferredReviewFile(packageFiles, packageViewability)
  const { items: sessionDfmItems } = useMergedDfmItems(projectId, { reviewSessionId: reviewId })
  const { items: allProjectDfmItems } = useMergedDfmItems(projectId)
  const packageFileVersionIds = useMemo(
    () => new Set(packageFiles.map((file) => file.file_version_id)),
    [packageFiles],
  )
  // A review round shows its own session feedback plus the balloons on the
  // package's reviewed versions that belong to the round: every still-open one,
  // plus any resolved during the round (a balloon resolved before the round
  // started, or on a version outside the package, is excluded). Carry-ins may
  // come from the workspace or an earlier round on the same version. See
  // selectReviewDfmItems.
  const { items: dfmItems, carriedInCount } = useMemo(
    () => selectReviewDfmItems({
      sessionItems: sessionDfmItems,
      allProjectItems: allProjectDfmItems,
      packageFileVersionIds,
      roundStartedAt: bundle?.session.requested_at ?? bundle?.session.created_at,
      roundFinalizedAt: bundle?.decision?.decided_at,
    }),
    [
      allProjectDfmItems,
      packageFileVersionIds,
      sessionDfmItems,
      bundle?.session.requested_at,
      bundle?.session.created_at,
      bundle?.decision?.decided_at,
    ],
  )
  const createPin = useCreateDfmPin()
  const updateAnnotationGeometry = useUpdateAnnotationGeometry()
  const addThreadMessage = useAddThreadMessage()
  const updateDfmStatus = useTransitionDfmThreadStatus()
  const { data: artifacts = [] } = useProcessingArtifacts(selectedFile?.file_version_id)
  const { data: signedUrl } = useSignedUrl(selectedFile?.file_version_id)

  useEffect(() => {
    for (const [key, operation] of statusOperationsRef.current) {
      const item = dfmItems.find((candidate) => candidate.id === operation.threadId)
      if (item?.status === operation.status) statusOperationsRef.current.delete(key)
    }
  }, [dfmItems])

  const displayArtifact = useMemo(() => preferredArtifact(selectedFile, artifacts), [artifacts, selectedFile])
  const displayUrl = displayArtifact?.artifactUrl || signedUrl || ''


  const selectedItem = dfmItems.find((item) => item.id === selectedItemId) ?? null
  const canAddFeedback = !!bundle?.capabilities.can_add_feedback
  const [liveLabelOffsets, setLiveLabelOffsets] = useState<Record<string, LabelOffset>>({})
  const canCompleteReview = !!bundle?.capabilities.can_complete_review
  const canFinalizeDecision = !!bundle?.capabilities.can_finalize_decision
  const currentRole = roleCopy(bundle?.capabilities.review_role)
  const RoleIcon = currentRole.icon
  const decision = bundle?.decision ?? null
  const unresolvedSnapshot = decision?.unresolved_issue_snapshot
    ?? bundle?.unresolved_issue_snapshot
    ?? emptyUnresolvedSnapshot
  const unresolvedTotal = unresolvedSnapshot.total ?? 0
  const currentReviewerCompletedAt = bundle?.participants.reviewers.find((reviewer) => reviewer.user_id === user?.id)?.completed_at ?? null
  const currentReviewerCompleted = bundle?.capabilities.review_role === 'assigned_reviewer' && !!currentReviewerCompletedAt
  const canModifyReviewFeedback = canAddFeedback
    && !currentReviewerCompleted
    && !decision
    && (bundle?.session.status === 'open' || bundle?.session.status === 'in_review')
  const selectedFileItems = dfmItems.filter((item) => item.file_version_id === selectedFile?.file_version_id)
  const isPdf = selectedFile?.mime_type === 'application/pdf' || selectedFile?.file_name.toLowerCase().endsWith('.pdf')
  const isImage = selectedFile?.file_type === 'image' || /\.(png|jpe?g|gif|webp)$/i.test(selectedFile?.file_name ?? '')
  // A model opens in its node's viewer (R2-9A): no feedback pins on 3D here.
  const isModel = selectedFile?.file_type === 'cad'
  const canPlaceOnSelectedFile = !!selectedFile && !isModel && (isPdf || isImage)
  const reviewWriteDisabledReason = bundle?.capabilities.read_only_reason ?? 'You do not have permission to update review feedback for this session.'
  const completeReviewDisabledReason = canCompleteReview ? undefined : reviewWriteDisabledReason
  const addFeedbackDisabledReason = canModifyReviewFeedback
    ? canPlaceOnSelectedFile
      ? undefined
      : 'Select a 2D drawing or image in the review package before adding feedback.'
    : reviewWriteDisabledReason
  const finalizeDecisionDisabledReason = canFinalizeDecision
    ? undefined
    : bundle?.capabilities.decision_owner_reason ?? 'You do not have permission to finalize this review.'
  const {
    completeReviewPending,
    finalizeDecisionPending,
    handleCompleteReview,
    handleFinalizeDecision,
    handleReturnToWorkspace,
  } = useReviewWorkspaceActions({
    reviewId,
    projectId,
    unresolvedTotal,
    returnTarget: bundle?.checkin
      ? {
        partId: bundle.checkin.part_id,
        nodeId: bundle.checkin.node_id,
        occurrenceOrigin: returnOccurrenceOrigin ?? undefined,
      }
      : null,
    reviewWriteDisabledReason,
    completeReviewDisabledReason,
    finalizeDecisionDisabledReason,
  })
  // Reviewers may rename feedback threads they authored (the rename_thread RPC
  // also permits a project owner; it stays authoritative for any other case).
  const canRenameReviewItem = useCallback((item: DfmItem) => {
    return canModifyReviewFeedback && !item._pendingStatus && !!user?.id && item.authorId === user.id
  }, [canModifyReviewFeedback, user?.id])
  const renameDfmItem = useRenameDfmItem()
  const handleRenameReviewItemTitle = useCallback(async (item: DfmItem, title: string) => {
    if (!projectId) return
    try {
      await renameDfmItem.mutateAsync({ itemId: item.id, projectId, title })
    } catch (renameError) {
      toast.error(reviewWriteErrorMessage(renameError, 'threads.write', 'Could not rename this comment.', reviewWriteDisabledReason))
      throw renameError // keep the inline editor open so the edit isn't silently lost
    }
  }, [projectId, renameDfmItem, reviewWriteDisabledReason])
  const { containerRef: gestureContainerRef } = useDrawingGestures({
    zoom,
    setZoom,
    panX: pan.x,
    panY: pan.y,
    setPan,
  })

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      const element = target as HTMLElement | null
      return !!element?.closest('input, textarea, select, button, [contenteditable="true"]')
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (isModel || event.key.toLowerCase() !== 'f' || isEditableTarget(event.target)) return
      if (drawingFitRef.current?.()) return
      setZoom(100)
      setPan({ x: 0, y: 0 })
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isModel])

  const canUpdateReviewItemGeometry = useCallback((item: DfmItem) => {
    return canModifyReviewFeedback && !item._pendingStatus && !isPlacing && !pinPosition
  }, [canModifyReviewFeedback, isPlacing, pinPosition])
  const getItemLabelOffset = useCallback((item: DfmItem): LabelOffset => {
    return liveLabelOffsets[item.id] ?? labelOffsetFromGeometry(item.geometry)
  }, [liveLabelOffsets])
  const pending2dItem = !isModel ? selectedFileItems.find((item) => item.id === pendingPinSelect) : undefined
  const handleLabelOffsetChange = useCallback((itemId: string, offset: LabelOffset) => {
    setLiveLabelOffsets((current) => ({ ...current, [itemId]: offset }))
  }, [])
  const handleReviewLabelOffsetCommit = useCallback((item: DfmItem, labelOffset: LabelOffset) => {
    if (!bundle?.project.id || !canUpdateReviewItemGeometry(item)) return
    setLiveLabelOffsets((current) => ({ ...current, [item.id]: labelOffset }))
    // Only clear if our own optimistic offset is still the current one - a newer
    // drag may have replaced it, and an older settling mutation must not drop it.
    const clearLiveOffset = () => {
      setLiveLabelOffsets((current) => {
        if (current[item.id] !== labelOffset) return current
        const next = { ...current }
        delete next[item.id]
        return next
      })
    }
    updateAnnotationGeometry.mutateAsync({
      itemId: item.id,
      projectId: bundle.project.id,
      geometry: { ...(item.geometry ?? {}), labelOffset },
    }).then(clearLiveOffset).catch((error) => {
      clearLiveOffset()
      toast.error(reviewWriteErrorMessage(error, 'threads.write', 'Could not reposition balloon.', reviewWriteDisabledReason))
    })
  }, [bundle?.project.id, canUpdateReviewItemGeometry, reviewWriteDisabledReason, updateAnnotationGeometry])
  const place2dFeedbackAtClientPoint = useCallback((point: { clientX: number; clientY: number }) => {
    if (!drawingRef.current || !canModifyReviewFeedback || !canPlaceOnSelectedFile) return
    setSelectedItemId(null)

    const rect = drawingRef.current.getBoundingClientRect()
    const x = ((point.clientX - rect.left) / rect.width) * 100
    const y = ((point.clientY - rect.top) / rect.height) * 100
    setPinPosition({ x: Math.max(0, Math.min(100, x)), y: Math.max(0, Math.min(100, y)) })
  }, [canModifyReviewFeedback, canPlaceOnSelectedFile])

  const { registerClick: register2dFeedbackPlacementClick, reset: reset2dFeedbackPlacementDoubleClick } =
    useBoundedDoubleClick(place2dFeedbackAtClientPoint)

  const resetFeedbackPlacement = useCallback(() => {
    reset2dFeedbackPlacementDoubleClick()
    setIsPlacing(false)
    setPinPosition(null)
  }, [reset2dFeedbackPlacementDoubleClick])

  useEffect(() => {
    if (!isPlacing) reset2dFeedbackPlacementDoubleClick()
  }, [isPlacing, reset2dFeedbackPlacementDoubleClick])

  useEffect(() => {
    if (!isPlacing && !pinPosition) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isCreatingFeedback) return
      event.preventDefault()
      resetFeedbackPlacement()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isCreatingFeedback, isPlacing, pinPosition, resetFeedbackPlacement])

  const handleCanvasClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!drawingRef.current || !canModifyReviewFeedback || !canPlaceOnSelectedFile) return
    if (isPlacing) {
      reset2dFeedbackPlacementDoubleClick()
      place2dFeedbackAtClientPoint({ clientX: event.clientX, clientY: event.clientY })
      return
    }
    register2dFeedbackPlacementClick(
      { clientX: event.clientX, clientY: event.clientY },
      { clientX: event.clientX, clientY: event.clientY },
    )
  }

  const handleCreateFeedback = async (values: PinCreationFormValues) => {
    if (isCreatingFeedback) return
    if (!bundle || !selectedFile || !reviewId) return
    if (!pinPosition) return
    if (!values.severity) { toast.error('Pick a severity.'); return }
    setIsCreatingFeedback(true)
    try {
      await createPin.createPin({
        projectId: bundle.project.id,
        fileVersionId: selectedFile.file_version_id,
        reviewSessionId: reviewId,
        title: values.title,
        description: values.description,
        priority: values.priority,
        severity: values.severity,
        category: 'general',
        location: selectedFile.file_name,
        attachments: values.attachments,
        pinX: pinPosition.x,
        pinY: pinPosition.y,
        pageNumber: 1,
      })
      resetFeedbackPlacement()
      toast.success('Review feedback added.')
    } catch (createError) {
      // The hook retains non-permission failures as one retryable pending pin.
      // Close the original composer so the same draft cannot be submitted again.
      resetFeedbackPlacement()
      if (!isProjectPermissionDeniedError(createError)) {
        toast.error(projectPermissionErrorMessage(createError, 'threads.write', 'Could not add review feedback.'))
      }
    } finally {
      setIsCreatingFeedback(false)
    }
  }

  const handleAddComment = async () => {
    if (commentSubmissionRef.current) return
    if (!bundle || !selectedItem || !commentDraft.trim() || !canModifyReviewFeedback) return
    const body = commentDraft.trim()
    if (body.length > THREAD_BODY_MAX_LENGTH) {
      toast.error(`Comments must be ${THREAD_BODY_MAX_LENGTH.toLocaleString()} characters or fewer.`)
      return
    }
    const operation = commentOperationRef.current?.threadId === selectedItem.id
      && commentOperationRef.current.body === body
      ? commentOperationRef.current
      : { threadId: selectedItem.id, body, operationId: crypto.randomUUID() }
    commentOperationRef.current = operation
    commentSubmissionRef.current = true
    try {
      await addThreadMessage.mutateAsync({
        threadId: selectedItem.id,
        projectId: bundle.project.id,
        body,
        operationId: operation.operationId,
      })
      if (commentOperationRef.current === operation) commentOperationRef.current = null
      setCommentDraft((current) => current.trim() === body ? '' : current)
      toast.success('Comment added.')
    } catch (commentError) {
      toast.error(reviewWriteErrorMessage(commentError, 'threads.write', 'Could not add comment.', reviewWriteDisabledReason))
    } finally {
      commentSubmissionRef.current = false
    }
  }

  const handleStatusChange = async (item: DfmItem, status: 'open' | 'resolved') => {
    if (!bundle || !canModifyReviewFeedback || item.status === status) return
    if (statusSubmissionsRef.current.has(item.id)) return
    const operationKey = `${item.id}:${status}`
    const actorName = user?.email?.split('@')[0] || 'Reviewer'
    const operation = statusOperationsRef.current.get(operationKey) ?? {
      threadId: item.id,
      status,
      operationId: crypto.randomUUID(),
      messageBody: status === 'resolved'
        ? `${actorName} resolved this item`
        : `${actorName} reopened this item`,
    }
    statusOperationsRef.current.set(operationKey, operation)
    statusSubmissionsRef.current.add(item.id)
    try {
      await updateDfmStatus.mutateAsync({
        threadId: item.id,
        projectId: bundle.project.id,
        status,
        messageBody: operation.messageBody,
        operationId: operation.operationId,
      })
      statusOperationsRef.current.delete(operationKey)
    } catch (statusError) {
      toast.error(reviewWriteErrorMessage(statusError, 'threads.write', 'Could not update feedback status.', reviewWriteDisabledReason))
    } finally {
      statusSubmissionsRef.current.delete(item.id)
    }
  }

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-muted">
        <div className="inline-flex items-center gap-3 rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading review workspace...
        </div>
      </div>
    )
  }

  if (error || !bundle) {
    return (
      <div className="flex h-screen items-center justify-center bg-muted px-4">
        <div className="max-w-lg rounded-2xl border border-kyumi-critical bg-background p-8 text-center shadow-sm">
          <AlertCircle className="mx-auto h-8 w-8 text-red-500" />
          <h1 className="mt-4 text-xl font-semibold text-foreground">Review unavailable</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {error instanceof Error ? error.message : 'This review could not be loaded.'}
          </p>
          <button
            onClick={() => navigate('/projects')}
            className="mt-6 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-[var(--k-accent-hover)]"
          >
            Back to projects
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      <ReviewWorkspaceHeader
        bundle={bundle}
        projectIdentity={projectIdentity}
        reviewIdentity={reviewIdentity}
        roleLabel={currentRole.label}
        roleTone={currentRole.tone}
        roleIcon={<RoleIcon className="h-3.5 w-3.5" />}
        onBack={handleReturnToWorkspace}
      />

      <div
        data-testid="review-workspace-body"
        className="flex min-h-0 flex-1 overflow-hidden max-lg:flex-col max-lg:overflow-y-auto"
      >
        <main data-testid="review-viewer" className="order-1 flex min-w-0 flex-1 flex-col bg-muted max-lg:min-h-[520px] max-lg:w-full max-lg:shrink-0 lg:order-2">
          <div className="flex items-center gap-2 border-b border-border bg-background px-4 py-2">
            <DisabledReasonTooltip reason={addFeedbackDisabledReason}>
              <button
                type="button"
                onClick={() => {
                  if (!canModifyReviewFeedback || !canPlaceOnSelectedFile) return
                  setIsPlacing(true)
                  setPinPosition(null)
                  setSelectedItemId(null)
                }}
                disabled={!canModifyReviewFeedback || !canPlaceOnSelectedFile}
                aria-disabled={(!canModifyReviewFeedback || !canPlaceOnSelectedFile) || undefined}
                aria-pressed={isPlacing}
                className={cn(
                  'inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                  isPlacing
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-[var(--k-text-secondary)] hover:border-primary hover:bg-accent hover:text-primary',
                )}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Comments
              </button>
            </DisabledReasonTooltip>
            <DisabledReasonTooltip reason="Review markup is not available yet.">
              <button
                type="button"
                disabled
                aria-disabled="true"
                className="inline-flex items-center gap-2 rounded-full border border-border bg-muted px-3 py-1.5 text-xs font-semibold text-muted-foreground disabled:cursor-not-allowed"
              >
                <PenLine className="h-3.5 w-3.5" />
                Mark up
              </button>
            </DisabledReasonTooltip>
            <span className="sr-only">Review markup is not available yet.</span>
          </div>

          {isPlacing && !pinPosition && !isModel && (
            <div className="border-b border-primary bg-accent px-4 py-2 text-sm text-primary">
              Click the selected package file to place the feedback pin.
            </div>
          )}

          <ReviewDrawingSurface isPdf={!isModel && !!isPdf && !!displayUrl} isModel={isModel}
            crosshair={!!isPlacing && !pinPosition} drawingRef={drawingRef} gestureContainerRef={gestureContainerRef}
            zoom={zoom} pan={pan} onClick={handleCanvasClick} fileVersionId={selectedFile?.file_version_id}
            url={displayUrl ?? ''} pdfNumPages={pdfNumPages} setPdfNumPages={setPdfNumPages}
            onViewChange={(next) => { setZoom(next.zoom); setPan(next.pan) }} fitViewRef={drawingFitRef}
            pendingInspection={pending2dItem ? {
              x: pending2dItem.pinX + getItemLabelOffset(pending2dItem).x,
              y: pending2dItem.pinY + getItemLabelOffset(pending2dItem).y,
            } : null}
            onInspectionReady={() => {
              if (!pending2dItem) return
              setSelectedItemId(pending2dItem.id)
              setPendingPinSelect(null)
            }}
            deferInitialFit={!!selectedItemId || !!pendingPinSelect} chrome={<>
            <div className="pointer-events-none absolute left-3 top-3 z-10 max-w-[60%] rounded-md border border-border bg-background/90 px-2.5 py-1.5 shadow-sm backdrop-blur-sm">
              <p className="truncate text-xs font-semibold text-[var(--k-text-secondary)]">{selectedFile?.file_name ?? 'Package file'}</p>
              {selectedFile && (
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
                  {packageFileVersionIdentity(selectedFile)} · {selectedFile.file_type.toUpperCase()} · {formatFileSize(selectedFile.file_size_bytes)}
                </p>
              )}
            </div>
            {!isModel && !isPdf && (
              <div className="pointer-events-none absolute right-3 top-3 z-10 flex items-center gap-1.5 rounded-md bg-background/80 px-2 py-1 text-[10px] font-medium text-muted-foreground shadow-sm backdrop-blur-sm">
                Press <kbd className="rounded border border-border bg-background px-1 text-[9px] text-[var(--k-text-secondary)]">F</kbd> to center drawing
              </div>
            )}
            </>}>
              {!selectedFile ? (
                <div className="flex h-96 w-[720px] items-center justify-center text-sm text-muted-foreground">
                  Select a package file to inspect.
                </div>
              ) : isModel ? (
                // The review workspace has no 3D viewer: the model opens in
                // its node's viewer (R2-9A, card 4.7).
                <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 bg-background px-6 text-center">
                  <Box className="h-10 w-10 text-muted-foreground" strokeWidth={1.2} aria-hidden="true" />
                  <p className="max-w-sm truncate text-sm font-medium text-foreground">{selectedFile.file_name}</p>
                  <button
                    type="button"
                    onClick={() => navigate(nodeViewerHref(bundle.project.id, bundle.checkin, selectedFile))}
                    className="k-button k-button--primary k-button--lg"
                  >
                    View 3D
                  </button>
                </div>
              ) : !displayUrl ? (
                <div className="flex h-96 w-[720px] items-center justify-center text-sm text-muted-foreground">
                  Loading selected file artifact...
                </div>
              ) : isPdf ? null : isImage ? (
                <img src={displayUrl} alt={selectedFile.file_name} className="block max-h-[calc(100vh-190px)] max-w-[900px]" draggable={false} />
              ) : (
                <div className="flex h-96 w-[720px] flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
                  <FileText className="h-8 w-8 text-muted-foreground" />
                  <p>{selectedFile.file_name}</p>
                  <a href={displayUrl} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:bg-muted">
                    <Link2 className="h-3.5 w-3.5" />
                    Open artifact
                  </a>
                </div>
              )}

              {!isModel && selectedFileItems.map((item) => {
                const selected = selectedItemId === item.id
                const labelOffset = getItemLabelOffset(item)
                const canDrag = canUpdateReviewItemGeometry(item)
                if (item.shape === 'gdt' && item.geometry) {
                  const gdtLabelOffset = liveLabelOffsets[item.id] ?? optionalLabelOffsetFromGeometry(item.geometry)
                  return (
                    <GdtCallout
                      key={item.id}
                      anchorX={item.pinX}
                      anchorY={item.pinY}
                      labelOffset={gdtLabelOffset}
                      payload={item.geometry as unknown as GdtPayload}
                      containerRef={drawingRef}
                      draggable={canDrag}
                      selected={selected}
                      zoom={zoom}
                      onLabelOffsetChange={(offset) => handleLabelOffsetChange(item.id, offset)}
                      onLabelOffsetCommit={(offset) => handleReviewLabelOffsetCommit(item, offset)}
                      onClick={(event) => {
                        if (isPlacing || pinPosition) return
                        event.stopPropagation()
                        setSelectedItemId(selected ? null : item.id)
                      }}
                    />
                  )
                }
                return (
                  <LeaderedMarker
                    key={item.id}
                    anchorX={item.pinX}
                    anchorY={item.pinY}
                    labelOffset={labelOffset}
                    draggable={canDrag}
                    containerRef={drawingRef}
                    zoom={zoom}
                    color={priorityColor[item.priority]}
                    onLabelOffsetChange={(offset) => handleLabelOffsetChange(item.id, offset)}
                    onLabelOffsetCommit={(offset) => handleReviewLabelOffsetCommit(item, offset)}
                    onClick={(event) => {
                      if (isPlacing || pinPosition) return
                      event.stopPropagation()
                      setSelectedItemId(selected ? null : item.id)
                    }}
                  >
                    <div
                      className={cn(
                        'flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-white shadow transition-transform',
                        selected && 'scale-125 ring-2 ring-white ring-offset-2',
                      )}
                      style={{ backgroundColor: priorityColor[item.priority] }}
                    >
                      {item.pinNumber}
                    </div>
                  </LeaderedMarker>
                )
              })}

              {pinPosition && (
                <div
                  className="absolute z-10 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-dashed border-white bg-[#6B7280] text-[10px] font-bold text-white shadow-lg"
                  style={{ left: `${pinPosition.x}%`, top: `${pinPosition.y}%` }}
                >
                  +
                </div>
              )}

              {pinPosition && (
                <CommentPopover
                  pinX={pinPosition.x}
                  pinY={pinPosition.y}
                  width={440}
                  onClose={() => {
                    resetFeedbackPlacement()
                  }}
                  closeDisabled={isCreatingFeedback}
                >
                  <PinCreationForm
                    onSubmit={(values) => { void handleCreateFeedback(values) }}
                    onCancel={() => {
                      resetFeedbackPlacement()
                    }}
                    defaultPriority="medium"
                    isSubmitting={isCreatingFeedback}
                    variant="popover"
                  />
                </CommentPopover>
              )}

          </ReviewDrawingSurface>
        </main>

        <ReviewWorkspaceSidePanel
          feedback={(
            <ReviewFeedbackPanel
              items={dfmItems}
              carriedInCount={carriedInCount}
              selectedItemId={selectedItemId}
              canRenameItem={canRenameReviewItem}
              onRenameItem={handleRenameReviewItemTitle}
              onSelectItem={(item, selected) => {
                setIsPlacing(false)
                setPinPosition(null)
                if (selected) {
                  setSelectedItemId(null)
                } else if (item.file_version_id && item.file_version_id !== selectedFile?.file_version_id) {
                  const itemFile = packageFiles.find((file) => file.file_version_id === item.file_version_id)
                  setSelectedFileVersionId(item.file_version_id)
                  // A model has no pins to pan to here (R2-9A): select at once.
                  if (itemFile?.file_type === 'cad') {
                    setSelectedItemId(item.id)
                  } else {
                    setSelectedItemId(null)
                    setPendingPinSelect(item.id)
                  }
                } else {
                  setSelectedItemId(item.id)
                }
              }}
              canModifyFeedback={canModifyReviewFeedback}
              writeDisabledReason={reviewWriteDisabledReason}
              statusUpdatePending={updateDfmStatus.isPending}
              onStatusChange={(item, status) => { void handleStatusChange(item, status) }}
              commentDraft={commentDraft}
              onCommentDraftChange={setCommentDraft}
              onAddComment={() => { void handleAddComment() }}
              addCommentPending={addThreadMessage.isPending}
              onRetryPendingItem={(tempId) => { void createPin.retryPin(tempId) }}
              onDismissPendingItem={(tempId) => {
                createPin.dismissPin(tempId)
                setSelectedItemId(null)
              }}
            />
          )}
          files={(
            <ReviewPackageFilesPanel
              files={packageFiles}
              selectedFileVersionId={selectedFile?.file_version_id}
              onSelectFile={(file) => {
                setSelectedFileVersionId(file.file_version_id)
                setSelectedItemId(null)
                setPendingPinSelect(null)
                setPdfNumPages(1)
                setPinPosition(null)
                setIsPlacing(false)
              }}
            />
          )}
        />

        <aside
          data-testid="review-completion-panel"
          className="order-3 flex w-[320px] shrink-0 flex-col border-l border-border bg-background max-lg:h-[45vh] max-lg:min-h-80 max-lg:w-full max-lg:border-l-0 max-lg:border-t xl:w-[352px]"
        >
          <ReviewCompletionPanel
            bundle={bundle}
            reviewIdentity={reviewIdentity}
            currentReviewerCompletedAt={currentReviewerCompletedAt}
            canCompleteReview={canCompleteReview}
            completeReviewPending={completeReviewPending}
            completeReviewDisabledReason={completeReviewDisabledReason}
            onCompleteReview={() => { void handleCompleteReview() }}
            canFinalizeDecision={canFinalizeDecision}
            finalizeDecisionPending={finalizeDecisionPending}
            finalizeDecisionDisabledReason={finalizeDecisionDisabledReason}
            onFinalizeDecision={(outcome) => { void handleFinalizeDecision(outcome) }}
            unresolvedTotal={unresolvedTotal}
            canAddFeedback={canAddFeedback}
            onViewDecisionTracing={() => navigate(`/project/${bundle.project.id}/report`)}
          />
        </aside>
      </div>
    </div>
  )
}
