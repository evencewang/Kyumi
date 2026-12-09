import { Bell } from 'lucide-react'

import { useIssueFollow, type IssueFollowSession } from './use-issue-follow'

/** What following means, said on hover (spec issue-following). */
const FOLLOW_TIP = 'Get Inbox items when this issue gets a comment, or is closed or reopened.'
const FOLLOWING_TIP = 'You get Inbox items for its comments, closes and reopens. Mentions and tasks reach you either way.'

/**
 * Follow or Following in the open Issue's header (activity-inbox D8), at the
 * head of its verbs: a choice any reader may make, on a closed or archived
 * Issue too. Nothing is drawn while the Issue serves no `following`, on a
 * host with no follow port, or for an Issue with no project.
 *
 * Its name is the current choice ("Follow" or "Following"), so it is a plain
 * button with no `aria-pressed`: a toggle button's name must not change with
 * its state (WAI-ARIA APG), and the state would be said twice.
 */
export function IssueFollowToggle({ session }: { session: IssueFollowSession }) {
  const follow = useIssueFollow(session)
  if (!follow.shown) return null
  return <button aria-busy={follow.pending || undefined}
    className="k-button k-button--ghost mnt-viewer-issue-list__small"
    onClick={follow.toggle} title={follow.following ? FOLLOWING_TIP : FOLLOW_TIP} type="button">
    <Bell aria-hidden="true" className="mnt-viewer-issue-list__glyph" />
    {follow.following ? 'Following' : 'Follow'}
  </button>
}
