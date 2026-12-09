import type {
  SelectedIssueChange,
  SelectedIssueOpened,
  SelectedIssueReread,
} from '../../issue-detail/use-selected-issue'
import type { MasterNodeTreeIssueBucket } from '../types'
import { issueIsClosed } from './issue-closed'

/**
 * What the canvas does around its open Issue: its layer, its list and its
 * reads. The runtime fills these from the card; a test fills them with spies.
 */
export interface CanvasIssueHooks {
  /** The Issue the card's layer shows, if any. */
  openIssueId: string | null
  /** The list's bucket on show. */
  issueBucket: MasterNodeTreeIssueBucket
  /** Close the Issue's layer, back to the list. */
  dismissLayer: () => void
  /** The list read again, as this client's own command reads it back. */
  readList: () => Promise<unknown>
  /** The Issue's own read again, now or on its next open. */
  readIssue: (issueId: string, when?: 'now' | 'on the next open') => Promise<unknown>
  /** The Issue's replies read again. */
  readReplies: (issueId: string) => Promise<unknown>
  /** What a field change also moves: the revision summaries and the pins' colours. */
  readFieldEchoes: () => Promise<unknown>
  /** A deleted Issue's own reads, cancelled and removed, and never asked for again. */
  forgetIssue: (issueId: string) => Promise<unknown>
  /** The tile's unread mark, cleared on the row the list holds. */
  clearUnread: (issueId: string) => void
  /** The tile's reply count, moved on the row the list holds. */
  adjustReplyCount: (issueId: string, delta: number) => void
  /** "Closed · Show closed", once, under the list. */
  noteClosed: () => void
  /** The list's bucket, moved. */
  moveBucket: (bucket: MasterNodeTreeIssueBucket) => void
  /**
   * Post the read (`POST /me/reads`) under its identity; `fresh` mints a new
   * one, never joining a read that is still out. Absent when the reader
   * posts none.
   */
  postRead?: (issueId: string, options?: { fresh?: boolean }) => Promise<unknown>
}

/**
 * The canvas's side of the selected-Issue controller (G5a): its read on
 * open, its own reads of a changed Issue in its own order, and what each
 * change leaves on its list.
 */
export function canvasIssueWiring(hooks: CanvasIssueHooks) {
  return {
    /**
     * Opening the Issue is the read (21-issues-tasks F6, G5 code 3), once per
     * open whatever face it opens on. `POST /me/reads` is a member's route
     * with no write rule of its own (contract §4.5): a view-only person reads
     * the Issue and their mark clears, and so does a member on a Change's
     * saved content or under a review write lock (parity 11); a share-link
     * visitor has no `/me` and posts none (`postRead` absent). The mark
     * clears before the write and stays cleared whatever the write does. A
     * refusal is silent, and the next open retries it.
     */
    onOpened: async ({ issueId }: SelectedIssueOpened) => {
      if (!hooks.postRead) return
      hooks.clearUnread(issueId)
      await hooks.postRead(issueId).catch(() => {})
    },
    /**
     * The reader reached a reply that arrived while they read (G5c, d 4A):
     * the tile's highlight clears at once and the read goes again, under a
     * fresh identity, silent on a refusal as the open's is.
     */
    onAcknowledged: async ({ issueId }: SelectedIssueOpened) => {
      if (!hooks.postRead) return
      hooks.clearUnread(issueId)
      await hooks.postRead(issueId, { fresh: true }).catch(() => {})
    },
    /** The canvas's own reads of a changed Issue, in its own order. */
    invalidateReads: ({ issueId, kind }: SelectedIssueReread) => {
      if (kind === 'delete' || kind === 'archive') {
        // The layer goes first, then the list is read again: between a
        // refetch landing and a later dismiss the bucket walk is eligible and
        // reads the closed and archived buckets for an Issue nobody asked
        // about (G4 fix 8).
        if (hooks.openIssueId === issueId) hooks.dismissLayer()
        if (kind === 'delete') {
          // The Issue is gone, so its own two reads go with it before the
          // list is read again (G4 fix 4).
          void hooks.forgetIssue(issueId).finally(() => { void hooks.readList() })
          return
        }
        // The archive scrapped the Issue's open tasks: its own read is marked
        // stale and read afresh on the next open, the Undo's included (G5
        // code 4).
        void Promise.all([hooks.readList(), hooks.readIssue(issueId, 'on the next open')])
        return
      }
      // Every other change reads the Issue, its replies (a close's outcome, a
      // severity's line) and the list again; a field also moves the revision
      // summaries and the pins' colours.
      void Promise.all([
        hooks.readList(),
        hooks.readIssue(issueId),
        hooks.readReplies(issueId),
        ...(kind === 'field' ? [hooks.readFieldEchoes()] : []),
      ])
    },
    /** What each change leaves on the list, by kind. */
    onIssueChanged: ({ kind, issueId, answer }: SelectedIssueChange) => {
      // The backend reopens a closed Issue when a reply lands, which can take
      // the row out of the bucket on show: the person stays where they were
      // (G4 fix 2). Their own reply never marks it unread for them, and the
      // tile counts it at once.
      if (kind === 'reply') {
        hooks.clearUnread(issueId)
        hooks.adjustReplyCount(issueId, 1)
      }
      // The tile's count drops as the held delete goes out.
      if (kind === 'comment-delete') hooks.adjustReplyCount(issueId, -1)
      // A close made from the list's own bucket says so once, quietly, under
      // the list; a reopen has no words ruled for it.
      if (kind === 'close' && hooks.issueBucket === 'open') hooks.noteClosed()
      // A restore follows the restored Issue's own status into its bucket,
      // for someone on the list it is leaving, the Archived one; an Undo
      // pressed from Open or Closed leaves the person on their list.
      if (kind === 'restore' && answer && hooks.issueBucket === 'archived') {
        hooks.moveBucket(issueIsClosed(answer) ? 'closed' : 'open')
      }
    },
  }
}
