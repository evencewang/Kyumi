import { useMemo } from 'react'

import { reviewRoleLabel } from '@/lib/access-display'
import type {
  FileRecord,
  ReviewCheckinFileRole,
  ReviewDecisionOutcome,
  ReviewSession,
} from '@/types'

import { useMilestones } from './use-milestones'
import { useReviewSessions } from './use-review-sessions'

function reviewDecisionCopy(outcome: ReviewDecisionOutcome) {
  switch (outcome) {
    case 'accepted':
      return { label: 'Accepted', nextStep: 'Revision approved' }
    case 'modifications_requested':
      return { label: 'Modifications requested', nextStep: 'Submit rework' }
    case 'rejected':
      return { label: 'Rejected', nextStep: 'Submit replacement work' }
  }
}

function reviewSessionIsActiveReview(session: { decision?: unknown }) {
  return !session.decision
}

function reviewSessionIsTerminalReview(session: { decision?: unknown }) {
  return !!session.decision
}

export interface ReviewCheckinTarget {
  id: string
  seq: number
  partName: string
  note: string
  checkedInAt: string
  changeId: string
  changeLabel: string | null
  changeState: string
  files: Array<{
    fileId: string
    fileVersionId: string
    role: ReviewCheckinFileRole
  }>
}

interface ReviewTargetPartProjection {
  name: string
  nodes: Array<{
    id: string
    kind: string
    label: string | null
    state: string
    checkins: Array<{
      id: string
      seq: number
      note: string
      checkedInAt: string
      files: Array<{
        fileId: string
        fileVersionId: string
        role: ReviewCheckinFileRole
      }>
    }>
  }>
}

export function reviewCheckinTargetsFromPart(
  part: ReviewTargetPartProjection | null | undefined,
): ReviewCheckinTarget[] {
  if (!part) return []
  return part.nodes.flatMap((node) => (
    node.kind !== 'change'
      ? []
      : node.checkins.map((checkin) => ({
          id: checkin.id,
          seq: checkin.seq,
          partName: part.name,
          note: checkin.note,
          checkedInAt: checkin.checkedInAt,
          changeId: node.id,
          changeLabel: node.label,
          changeState: node.state,
          files: checkin.files,
        }))
  ))
}

export interface UseReviewsToolParams {
  projectId: string | undefined
  user: { id: string } | null | undefined
  projectPermissions: string[]
  activeFile: FileRecord | undefined
  activeFileVersionId?: string | null
  checkins: ReviewCheckinTarget[]
}

function indexReviewsByCheckin(reviewSessions: ReviewSession[]) {
  const index = new Map<string, ReviewSession[]>()
  for (const review of reviewSessions) {
    if (!review.checkin_id) continue
    const reviews = index.get(review.checkin_id) ?? []
    reviews.push(review)
    index.set(review.checkin_id, reviews)
  }
  return index
}

export function useReviewsTool({
  projectId,
  user,
  projectPermissions,
  activeFile,
  activeFileVersionId,
  checkins,
}: UseReviewsToolParams) {
  const reviewSessionsQuery = useReviewSessions(projectId)
  const reviewSessions = useMemo(
    () => reviewSessionsQuery.data ?? [],
    [reviewSessionsQuery.data],
  )
  const reviewsByCheckin = useMemo(
    () => indexReviewsByCheckin(reviewSessions),
    [reviewSessions],
  )
  const canReadReviewOwnership = projectPermissions.includes('reviews.read')
  const reviewSessionsReady = canReadReviewOwnership
    && reviewSessionsQuery.data !== undefined
    && !reviewSessionsQuery.isError
  const { data: milestones = [] } = useMilestones(projectId)

  const activeReviewIds = useMemo(
    () => reviewSessionsReady
      ? reviewSessions.filter(reviewSessionIsActiveReview).map((session) => session.id)
      : null,
    [reviewSessions, reviewSessionsReady],
  )
  const displayedFileVersionId = activeFileVersionId ?? activeFile?.current_version_id ?? null
  const activeSurfaceReviews = useMemo(() => {
    if (!displayedFileVersionId) return []
    const targetCheckinIds = new Set(
      checkins
        .filter((checkin) => checkin.files.some(
          (file) => file.fileVersionId === displayedFileVersionId,
        ))
        .map((checkin) => checkin.id),
    )
    return reviewSessions.filter(
      (session) => !!session.checkin_id && targetCheckinIds.has(session.checkin_id),
    )
  }, [checkins, displayedFileVersionId, reviewSessions])
  const activeSubmissionReview = activeSurfaceReviews.find(reviewSessionIsActiveReview)
    ?? activeSurfaceReviews[0]
  const activeSurfaceHasReviewOwner = activeSurfaceReviews.some(reviewSessionIsActiveReview)
  const reviewOwnershipUnknown = !reviewSessionsReady
  const reviewOwnershipUnknownMessage = reviewSessionsQuery.isError
    ? 'Review status is unavailable. Refresh the workspace before making changes.'
    : !canReadReviewOwnership
      ? 'Review status is unavailable with your current access. Changes stay disabled to protect active review work.'
      : 'Checking review status before enabling changes.'
  const currentSubmissionLocked = reviewOwnershipUnknown || activeSurfaceHasReviewOwner
  const currentSubmissionLockMessage = reviewOwnershipUnknown
    ? reviewOwnershipUnknownMessage
    : activeSurfaceHasReviewOwner
      ? 'This revision snapshot is under review'
      : undefined
  const currentSubmissionReadOnlyMessage = reviewOwnershipUnknown
    ? reviewOwnershipUnknownMessage
    : activeSurfaceHasReviewOwner
      ? 'This revision snapshot is under review. Actions are disabled until its decision is finalized.'
      : undefined

  const currentReviewRoleLabel = useMemo(() => {
    if (!activeSubmissionReview || !user) return null
    if (activeSubmissionReview.reviewers?.some((reviewer) => reviewer.id === user.id)) {
      return reviewRoleLabel('assigned_reviewer')
    }
    if (activeSubmissionReview.watchers?.some((watcher) => watcher.id === user.id)) {
      return reviewRoleLabel('observer')
    }
    if (activeSubmissionReview.created_by === user.id) return reviewRoleLabel('requester')
    return projectPermissions.includes('reviews.read')
      ? reviewRoleLabel('project_observer')
      : null
  }, [activeSubmissionReview, projectPermissions, user])
  const activeReviewDecision = activeSubmissionReview?.decision
    ? reviewDecisionCopy(activeSubmissionReview.decision.outcome)
    : null
  const activeSubmissionReviewIsActive = activeSubmissionReview
    ? reviewSessionIsActiveReview(activeSubmissionReview)
    : false
  const activeSubmissionReviewHeading = activeSubmissionReviewIsActive
    ? 'Current revision review:'
    : activeSubmissionReview && reviewSessionIsTerminalReview(activeSubmissionReview)
      ? 'Revision review result:'
      : 'Revision review:'
  const reviewStatus = !activeSubmissionReview
    ? 'idle' as const
    : reviewSessionIsActiveReview(activeSubmissionReview)
      ? 'requested' as const
      : 'submitted' as const

  return {
    reviewSessions,
    reviewsByCheckin,
    reviewSessionsReady,
    milestones,
    activeReviewIds,
    currentSubmissionLocked,
    currentSubmissionPackageLocked: currentSubmissionLocked,
    currentSubmissionLockMessage,
    currentSubmissionReadOnlyMessage,
    currentSubmissionAttachDisabledReason: currentSubmissionReadOnlyMessage,
    activeSubmissionReview,
    currentReviewRoleLabel,
    activeReviewDecision,
    activeSubmissionReviewIsActive,
    activeSubmissionReviewHeading,
    reviewStatus,
  }
}
