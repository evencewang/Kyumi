/**
 * The Inbox in the app's own casing (OpenSpec activity-inbox, design D6/D8).
 * The runtime client maps the served wire onto these field by field, reading
 * the generated schema, so a field the server renames or retypes fails the
 * build rather than reaching a component.
 */

/** `unread` lists unread items alone; `all` lists every item the caller has. */
export type InboxFilter = 'unread' | 'all'

/**
 * Why the item reached the person, the most direct reason first: an
 * @mention, a task given to them, activity on an Issue they follow, then a
 * new Issue they asked to hear about.
 */
export type InboxItemKind =
  | 'mentioned'
  | 'task_assigned'
  | 'commented'
  | 'closed'
  | 'reopened'
  | 'raised'

/**
 * Who made the change. A `visitor` is a share-link guest: no user id, and
 * the name they wrote under. A member's name is null when their profile has
 * none; the copy says "Someone" then.
 */
export type InboxActor = {
  kind: 'member' | 'visitor'
  userId: string | null
  name: string | null
}

export type InboxProject = {
  id: string
  name: string | null
}

/**
 * The Issue, with what its deep link needs. Issues have no number; a
 * project-less Issue has no part and no revision.
 */
export type InboxIssue = {
  id: string
  title: string
  partId: string | null
  partName: string | null
  revisionNumber: number | null
}

export type InboxItem = {
  id: string
  kind: InboxItemKind
  createdAt: string
  read: boolean
  actor: InboxActor
  project: InboxProject
  issue: InboxIssue
  /** The comment's first 160 characters, when the change was a comment that still exists. */
  excerpt: string | null
  /** A `mentioned` item's mention, while it exists. */
  mentionId: string | null
}

/** One page of the list, newest first, with the unread count read in the same snapshot. */
export type InboxPage = {
  unreadCount: number
  items: InboxItem[]
  nextCursor: string | null
}

/** One item's read state after a read or unread, and the unread count after it. */
export type InboxItemState = {
  id: string
  read: boolean
  unreadCount: number
}

/**
 * What a mark-all-read's committed rounds did: how many items they read and
 * the unread count after the last of them.
 */
export type InboxReadAllProgress = {
  marked: number
  unreadCount: number
}

/**
 * A mark-all-read, every round of it, and whether unread items up to the
 * newest one shown are still left. `more` is true only when the client
 * stopped at its round cap; a round that fails rejects instead.
 */
export type InboxReadAll = InboxReadAllProgress & {
  more: boolean
}
