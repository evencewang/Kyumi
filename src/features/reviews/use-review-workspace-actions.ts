import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import {
  isProjectPermissionDeniedError,
  projectPermissionErrorMessage,
} from '@/features/_shared'
import { useConfirm } from '@/hooks/use-confirm'
import type { ReviewDecisionOutcome } from '@/types'
import {
  useCompleteReviewSession,
  useFinalizeReviewDecision,
} from './use-review-sessions'
import {
  reviewReturnWorkspacePath,
  type ReviewReturnTarget,
} from './lib/review-navigation'

interface UseReviewWorkspaceActionsInput {
  reviewId: string | undefined
  projectId: string | undefined
  unresolvedTotal: number
  /** Version-tree location of the reviewed check-in, for the post-decision return trip. */
  returnTarget?: ReviewReturnTarget | null
  reviewWriteDisabledReason: string
  completeReviewDisabledReason?: string
  finalizeDecisionDisabledReason?: string
}

const outcomeActions: Record<ReviewDecisionOutcome, {
  actionLabel: string
  decisionLabel: string
  successMessage: string
}> = {
  accepted: {
    actionLabel: 'Accept',
    decisionLabel: 'Accepted',
    successMessage: 'Design review accepted.',
  },
  modifications_requested: {
    actionLabel: 'Request modification',
    decisionLabel: 'Modifications requested',
    successMessage: 'Design modifications requested.',
  },
  rejected: {
    actionLabel: 'Reject',
    decisionLabel: 'Rejected',
    successMessage: 'Design review rejected.',
  },
}

function reviewActionErrorMessage(
  error: unknown,
  fallback: string,
  deniedReason?: string,
) {
  return isProjectPermissionDeniedError(error) && deniedReason
    ? deniedReason
    : projectPermissionErrorMessage(error, 'reviews.manage', fallback)
}

/** Owns reviewer completion and the final design-review outcome command. */
export function useReviewWorkspaceActions({
  reviewId,
  projectId,
  unresolvedTotal,
  returnTarget = null,
  reviewWriteDisabledReason,
  completeReviewDisabledReason,
  finalizeDecisionDisabledReason,
}: UseReviewWorkspaceActionsInput) {
  const completeReview = useCompleteReviewSession()
  const finalizeDecision = useFinalizeReviewDecision()
  const confirm = useConfirm()
  const navigate = useNavigate()

  const returnPath = reviewReturnWorkspacePath(projectId, returnTarget)
  const handleReturnToWorkspace = useCallback(() => {
    navigate(returnPath)
  }, [navigate, returnPath])

  const handleCompleteReview = async () => {
    if (!reviewId || !projectId) return

    try {
      await completeReview.mutateAsync({ sessionId: reviewId, projectId })
      toast.success('Your review is complete.')
    } catch (error) {
      toast.error(reviewActionErrorMessage(
        error,
        'Could not complete your review.',
        completeReviewDisabledReason ?? reviewWriteDisabledReason,
      ))
    }
  }

  const handleFinalizeDecision = async (outcome: ReviewDecisionOutcome) => {
    if (!reviewId || !projectId) return
    const action = outcomeActions[outcome]
    const issueCopy = unresolvedTotal > 0
      ? ` This review has ${unresolvedTotal} unresolved issue${unresolvedTotal === 1 ? '' : 's'}; confirming also acknowledges that they remain open.`
      : ''
    const confirmed = await confirm({
      title: `${action.actionLabel} this design review?`,
      description: `This records ${action.decisionLabel} as the final outcome for the reviewed version.${issueCopy}`,
      confirmLabel: action.actionLabel,
      variant: outcome === 'rejected' ? 'destructive' : 'default',
    })
    if (!confirmed) return

    try {
      await finalizeDecision.mutateAsync({
        sessionId: reviewId,
        projectId,
        outcome,
        decisionNote: `Design review completed: ${action.decisionLabel}.`,
        unresolvedIssueAcknowledged: unresolvedTotal > 0,
      })
      handleReturnToWorkspace()
      toast.success(action.successMessage)
    } catch (error) {
      toast.error(reviewActionErrorMessage(
        error,
        'Could not finalize review decision.',
        finalizeDecisionDisabledReason,
      ))
    }
  }

  return {
    completeReviewPending: completeReview.isPending,
    finalizeDecisionPending: finalizeDecision.isPending,
    handleCompleteReview,
    handleFinalizeDecision,
    handleReturnToWorkspace,
  }
}
