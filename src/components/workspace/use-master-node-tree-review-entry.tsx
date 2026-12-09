import { useCallback, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'

import { useAuth } from '@/hooks/use-auth'
import { useFiles } from '@/hooks/use-files'
import {
  useProjectPermissionContext,
} from '@/features/_shared'
import {
  type MasterNodeTreeReviewEntry,
  type MasterNodeTreeSelection,
  type MasterNodeTreeSideCardRuntime,
} from '@/features/master-node-tree'
import type { Part } from '@/features/parts'
import {
  reviewCheckinTargetsFromPart,
  reviewWorkspacePath,
  useReviewsTool,
} from '@/features/reviews'

const ACTIVE_REVIEW_LOCK_REASON =
  'This revision snapshot is under review. Actions are disabled until its decision is finalized.'

interface ExactReviewSummary {
  id: string
}

export function resolveMasterNodeTreeReviewEntry(input: {
  checkinId: string | null
  reviewsByCheckin: ReadonlyMap<string, readonly ExactReviewSummary[]>
  activeReviewIds: readonly string[] | null
  reviewOwnershipUnknownReason: string
  onContinueReview: (reviewId: string) => void
}): MasterNodeTreeReviewEntry | undefined {
  const activeReviewIdSet = input.activeReviewIds === null
    ? null
    : new Set(input.activeReviewIds)
  const activeReview = input.checkinId && activeReviewIdSet
    ? input.reviewsByCheckin.get(input.checkinId)
      ?.find((review) => activeReviewIdSet.has(review.id)) ?? null
    : null
  const reviewOwnershipUnknown = Boolean(
    input.checkinId && input.activeReviewIds === null,
  )

  if (!activeReview && !reviewOwnershipUnknown) return undefined
  let writeLockReason: string | null = null
  if (reviewOwnershipUnknown) {
    writeLockReason = input.reviewOwnershipUnknownReason
  } else if (activeReview) {
    writeLockReason = ACTIVE_REVIEW_LOCK_REASON
  }

  return {
    continueReview: activeReview ? {
      label: 'Continue review',
      disabledReason: null,
      onInvoke: () => input.onContinueReview(activeReview.id),
    } : null,
    writeLockReason,
  }
}

export function useMasterNodeTreeReviewEntry({
  projectId,
  selection,
  sideCard,
}: {
  projectId: string
  selection: MasterNodeTreeSelection
  sideCard?: MasterNodeTreeSideCardRuntime
}): {
  reviewEntry: MasterNodeTreeReviewEntry | undefined
} {
  const navigate = useNavigate()
  const { user } = useAuth()
  const permissionContext = useProjectPermissionContext()
  // useMasterNodeTreeWorkspace sources this aggregate from usePartTool. Keep
  // that single observer authoritative while composing the review entry.
  const part = sideCard?.partRead.part?.id === selection.partId
    ? sideCard.partRead.part as Part
    : null
  const filesQuery = useFiles(projectId)
  const files = useMemo(() => filesQuery.data ?? [], [filesQuery.data])
  const reviewCheckins = useMemo(
    () => reviewCheckinTargetsFromPart(part),
    [part],
  )
  const resolvedRevision = sideCard && part
    ? sideCard.resolveRevision(part, sideCard.revision)
    : null
  const exactCheckin = resolvedRevision?.status === 'ready'
    ? resolvedRevision.checkin
    : null
  const activeFileVersionId = exactCheckin?.files[0]?.fileVersionId ?? null
  const activeFile = exactCheckin?.files[0]
    ? files.find((file) => file.id === exactCheckin.files[0]!.fileId)
    : undefined
  const reviews = useReviewsTool({
    projectId,
    user,
    projectPermissions: permissionContext.permissions,
    activeFile,
    activeFileVersionId,
    checkins: reviewCheckins,
  })
  const occurrenceOrigin = selection.occurrencePath ?? undefined
  const onContinueReview = useCallback((reviewId: string) => {
    navigate(reviewWorkspacePath(reviewId, occurrenceOrigin))
  }, [navigate, occurrenceOrigin])
  const reviewEntry = resolveMasterNodeTreeReviewEntry({
    checkinId: exactCheckin?.id ?? null,
    reviewsByCheckin: reviews.reviewsByCheckin,
    activeReviewIds: reviews.activeReviewIds,
    reviewOwnershipUnknownReason: reviews.currentSubmissionReadOnlyMessage
      ?? 'Checking review status before enabling changes.',
    onContinueReview,
  })

  return { reviewEntry }
}
