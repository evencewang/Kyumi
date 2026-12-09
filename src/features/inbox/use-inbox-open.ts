import { useCallback } from 'react'

import { track } from '@/lib/analytics'
import { writeWorkspaceDeepLink } from '@/lib/workspace-deep-link'

import type { InboxItem } from './types'
import { useInboxReadState } from './use-inbox-read-state'

/**
 * Where an item opens: its Issue's window at the Issue's part and revision,
 * through the workspace's landing link. The link carries no `mention=`: the
 * item's own read clears its mention. A project-less Issue has no part to
 * land on, so it opens its project and nothing else.
 */
function inboxItemLink(item: InboxItem): string {
  const { issue, project } = item
  if (issue.partId === null) return `/project/${encodeURIComponent(project.id)}`
  return writeWorkspaceDeepLink({
    kind: 'issue',
    projectId: project.id,
    partId: issue.partId,
    // No usable number writes no `rev`, and the workspace opens the part's own.
    revisionNumber: issue.revisionNumber ?? 0,
    draftId: null,
    requestId: null,
    threadId: issue.id,
    mentionId: null,
  })
}

/**
 * Opening an item (OpenSpec activity-inbox, "Opening an item opens its
 * Issue"): it is counted, read if it was unread, and its Issue opens. The
 * read shows at once on the list and the badge, and goes out with
 * `keepalive`, so leaving the page does not cancel it; it settles after the
 * navigation unmounts the Inbox, since `useInboxReadState` settles in its
 * mutation's options.
 */
export function useInboxOpen(navigate: (to: string) => void) {
  const { setRead } = useInboxReadState()
  const open = useCallback((item: InboxItem) => {
    track('inbox_item_opened', { kind: item.kind })
    if (!item.read) setRead(item, true, { keepalive: true })
    navigate(inboxItemLink(item))
  }, [navigate, setRead])
  return { open }
}
