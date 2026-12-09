// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { ISSUE_ARCHIVE_UNDO_MS, issueArchivedLine } from '../side-card/lib/issue-archive'
import { leaveToast } from './issue-focus'
import type { SelectedIssueArchived } from './use-selected-issue'

/**
 * The archive's toast on both cards: "Issue archived · 2 tasks scrapped" with
 * its Undo for 6 s (R127). Undo takes the toast off the page as it is
 * pressed; with `refocus`, the focus goes where the card says once the toast
 * has let it go (`leaveToast`, BF6). A card with nothing left to return to
 * passes none, and the focus stays where the toaster puts it.
 */
export function toastIssueArchived(answer: SelectedIssueArchived, refocus?: () => void) {
  toast.success(issueArchivedLine(answer.scrapped), {
    action: { label: 'Undo', onClick: () => {
      if (refocus && leaveToast()) refocus()
      void answer.undo()
    } },
    duration: ISSUE_ARCHIVE_UNDO_MS,
  })
}
