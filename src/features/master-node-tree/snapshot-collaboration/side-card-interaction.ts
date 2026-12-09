import type {
  CompleteTaskCommandWire,
  IssueProjectionWire,
  IssuePinSeverityWire,
  NewTaskWire,
  UpdateTaskCommandWire,
} from '@/features/_shared'

import type { MasterNodeTreeTask } from '../side-card/lib/tasks'

import type { IssueListFilters } from '../issue-detail/issue-list-options'
import type { SelectedIssueSession } from '../issue-detail/use-selected-issue'
import type { MentionPerson } from '../side-card/lib/mentions'
import type { MasterNodeTreeSnapshotActions } from './types'
import type {
  MasterNodeTreeIssueAttachment,
  MasterNodeTreeIssueBucket,
} from '../side-card/types'

/** The API's own thread types, as the create command names them. */
export type MasterNodeTreeSideCardIssueType = IssueProjectionWire['thread_type']

export interface MasterNodeTreeSideCardCreateIssueInput {
  title: string
  body: string
  severity: IssuePinSeverityWire
  /** Passed to the command as `thread_type`; the command's default applies when absent. */
  issueType?: MasterNodeTreeSideCardIssueType
  /**
   * The file version the thread is about. When absent, the explicit file
   * selection (`explicitFileVersionId`) drives the command, as before.
   */
  fileVersionId?: string | null
  operationId?: string
  /** The people the body names, read from its text at Post (R122, R248). */
  mentions?: readonly string[]
  /**
   * "+ Task" from the region foot: the raise births a Finding titled with
   * the task, `born_as_task` true (R124). The Issue then opens on its Tasks
   * face, which the answer's `born_as_task` already settles.
   */
  task?: NewTaskWire
}

export interface MasterNodeTreeSideCardInteraction {
  actions: MasterNodeTreeSnapshotActions
  /**
   * The person reading the card. A comment whose `author_id` is this id is
   * the viewer's own, the only one that offers Edit and Delete (R174).
   */
  viewerId?: string | null
  /** The org's members, the people menu's only rows (R194). */
  mentionPeople?: readonly MentionPerson[]
  /** Owner/org/project/revision/file scope for draft isolation. */
  scopeKey?: string | null
  /**
   * The kept composer draft's own key: the person, the node and the
   * revision, as the prototype keys it (R287). It holds no file, so
   * choosing another file in ABOUT never loses the draft.
   */
  draftKey?: string | null
  explicitFileVersionId: string | null
  onExplicitFileChange: (fileVersionId: string | null) => void
  onCreateIssue: (
    input: MasterNodeTreeSideCardCreateIssueInput,
  ) => Promise<void | { issueId: string }>
  onOpenViewer: (action: 'open' | 'view2d' | 'view3d') => void
  /**
   * The open Issue on the selected-Issue controller both cards share (G5a):
   * its fields, replies, edits, lifecycle and comment verbs. The runtime
   * creates it; absent on a host with no issue feature.
   */
  issueSession?: SelectedIssueSession
  issueDetail: {
    /** The Issue the card's layer shows, if any. */
    issueId: string | null
    /** The layer is walking the buckets for this issue (21-issues-tasks F3). */
    resolvingBucket?: boolean
    /**
     * The state of the runtime's own read of that Issue (`GET /issues/{id}`,
     * G5 code 2), for the view's wait before the controller has a selection:
     * the view waits while it is `pending`, and `gone`, the server's 404, is
     * the one answer that reads "Issue unavailable"; a later good read
     * replaces it. The Issue itself, its fields and replies, comes from the
     * controller (`issueSession`, G5a). Absent on a host with no read by id.
     */
    issueStatus?: 'idle' | 'pending' | 'ready' | 'gone' | 'error'
  }
  /**
   * The bucket the list shows. One state, the runtime's (G4 fix 2): the pill
   * draws this and moves it through `onIssueBucketChange` alone, so a
   * lifecycle move and a press can never tell two stories.
   */
  issueBucket?: MasterNodeTreeIssueBucket
  pinScope?: 'all' | 'pinned' | 'unpinned'
  onPinScopeChange?: (scope: 'all' | 'pinned' | 'unpinned') => void
  /**
   * The list's search, Kind, Severity and Sort (LIST-02), the runtime's
   * like the bucket and the pin scope: the server answers them, counts
   * included, and the region draws the server's order.
   */
  issueFilters?: IssueListFilters
  /**
   * The same four as the list read takes them: the title once typing has
   * paused (CF2). The rows on show answer these, so the region arranges
   * the list by them; the controls show `issueFilters`.
   */
  issueReadFilters?: IssueListFilters
  onIssueFiltersChange?: (filters: IssueListFilters) => void
  /**
   * The pressed bucket's rows, or the changed search's, filters' or Sort's,
   * are still out: the last ones stay, dimmed.
   */
  issueBucketPending?: boolean
  /**
   * A close made from the bucket the list is on, which the region answers
   * with one quiet line until the next bucket switch (G4 fix 2).
   */
  issueClosedNote?: boolean
  onIssueBucketChange?: (bucket: MasterNodeTreeIssueBucket) => void
  /**
   * The list's paging (21-issues-tasks F5): the answer's `next_cursor` reads
   * the next page, which appends. Absent on a host that does not page.
   */
  issuePaging?: {
    hasMore: boolean
    loading: boolean
    /** A later page's refusal, worded; the same control retries. */
    error: string | null
    loadMore: () => void
  }
  /**
   * The open Issue's tasks, from its own read (`GET /issues/{id}`), the only
   * one that carries them (contract §4.5). Absent on a host with no such
   * read; `issueId` says which Issue the rows belong to.
   */
  issueTasks?: {
    issueId: string | null
    status: 'idle' | 'pending' | 'ready' | 'error'
    items: readonly MasterNodeTreeTask[]
    error: string | null
  }
  /** A new task on the Issue (R60, R124). The answer is the task it made. */
  onCreateTask?: (input: {
    issueId: string
    command: NewTaskWire
  }) => Promise<MasterNodeTreeTask>
  /** An open task's change; only an open task changes (409 `task_not_open`). */
  onUpdateTask?: (input: {
    taskId: string
    command: UpdateTaskCommandWire
  }) => Promise<MasterNodeTreeTask>
  /** The completion; a Verify carries the ask's result, value and conditions. */
  onCompleteTask?: (input: {
    taskId: string
    command?: CompleteTaskCommandWire
  }) => Promise<MasterNodeTreeTask>
  /** The scrap: no confirm before it (§2.10). */
  onScrapTask?: (input: { taskId: string }) => Promise<MasterNodeTreeTask>
  /** The reopen, naming a new owner only when the old one left (R172). */
  onReopenTask?: (input: {
    taskId: string
    ownerId?: string | null
  }) => Promise<MasterNodeTreeTask>
  /**
   * Carry forward, or Unmark (21-issues-tasks F8, R38, R189): the open Issue
   * moves to the next revision at release, or stops moving. The answer's
   * `carry` is patched on the row before the refetch, so the tile's slot
   * follows the press at once. A refusal rejects, and the row takes another
   * press (principle 13).
   */
  onCarry?: (issueId: string, on: boolean) => Promise<void>
  /**
   * True while a released revision is what the card shows, the latest or an
   * older one (R189). Never true on a draft, where the mark is not offered
   * at all (R38: "Not offered on a draft").
   */
  carryOffered?: boolean
  /**
   * A draft is on show, so a new issue is refused and the draft's
   * from-revision is where it belongs (R110, R211): the verbs that would
   * raise one say "Raise it on Rev {n}" and open nothing (21-issues-tasks
   * F13). Every other act on the from-revision's issues stays live. Absent
   * off a draft, and absent on a draft whose number this client cannot read,
   * where the server is left to judge the raise as it always does.
   */
  raiseRefusedOnRevision?: number | null
  /**
   * Reads the Issue and its comments again (marks them stale; the reads that
   * are on show come back). The view calls it after a `thread_stale`
   * refusal of the verbs it still sends itself (Carry forward, the task
   * commands), so the next press carries the version the server now holds
   * (21-issues-tasks F4).
   */
  onRefetchIssue?: (issueId: string) => Promise<void>
  /**
   * The new-Issue composer's images (`messageId` null, 21-issues-tasks F2):
   * the open Issue's reply images go through the controller
   * (`issueSession`) since G5a.
   */
  onUploadImage?: (input: {
    issueId: string
    messageId: string | null
    operationId: string
    file: File
    /** The composer aborts its uploads when it leaves (code 17). */
    signal?: AbortSignal
  }) => Promise<MasterNodeTreeIssueAttachment>
  /** The new-Issue composer's removal of an image it reserved, as above. */
  onRemoveImageIntent?: (input: {
    issueId: string
    messageId: string | null
    operationId: string
    attachmentId?: string
  }) => Promise<void>
  onGetImageUrl?: (attachmentId: string) => Promise<string>
  /**
   * The workspace's pin door (21-issues-tasks F9), present while the node
   * shows a processed model and takes issues: the viewer opens on the model
   * and asks severity and title. With an issue it moves that issue's pin.
   * The Issues region head's Place pin and the issue ⋯ menu call it.
   */
  placePin?: (input?: { issueId?: string; viewOnly?: boolean }) => Promise<void>
  /** Frees an issue's pin (`DELETE /issues/{id}/pin`); throws the refusal. */
  removePin?: (issueId: string) => Promise<void>
}
