import type { ReviewDecisionOutcome } from '@/types'

export function decisionOutcomeCopy(outcome: ReviewDecisionOutcome) {
  switch (outcome) {
    case 'accepted':
      return {
        label: 'Accepted',
        tone: 'border-kyumi-resolved bg-kyumi-resolved-bg text-kyumi-resolved',
        nextStep: 'Reviewed package complete. Proceed with the accepted baseline.',
      }
    case 'modifications_requested':
      return {
        label: 'Modifications requested',
        tone: 'border-kyumi-warning bg-kyumi-warning-bg text-kyumi-warning-text',
        nextStep: 'Submit rework with the requested changes.',
      }
    case 'rejected':
      return {
        label: 'Rejected',
        tone: 'border-kyumi-critical bg-kyumi-critical-bg text-kyumi-critical-text',
        nextStep: 'A corrected replacement revision is required before continuing.',
      }
  }
}

export function reviewStatusDotClass(
  outcome: ReviewDecisionOutcome | null | undefined,
  sessionStatus: string,
) {
  switch (outcome) {
    case 'accepted':
      return 'bg-emerald-500'
    case 'modifications_requested':
      return 'bg-amber-500'
    case 'rejected':
      return 'bg-red-500'
  }

  if (sessionStatus === 'in_review' || sessionStatus === 'open') return 'bg-[#14B8A6]'
  if (sessionStatus === 'closed') return 'bg-amber-500'
  return 'bg-gray-400'
}
