import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { Pencil } from 'lucide-react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'

import type {
  MasterNodeTreeIssueProjection,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardViewModel,
} from '../types'
import type { MasterNodeTreeSideCardInteraction } from '../../snapshot-collaboration'
import { useMasterNodeTreeSideCardDraftGuard } from '../use-master-node-tree-side-card-draft-guard'
import { issueIsClosed } from '../lib/issue-closed'
import { issueCarryRevision } from '../../lib/issue-slot'
import { issueKind } from '../lib/issue-kind'
import {
  issueRefusalIsStale,
  issueRefusalLine,
  type MasterNodeTreeIssueRefusalVerb,
} from '../lib/issue-refusals'
import { useIssueCommand } from '../lib/use-issue-command'
import { issueStatusFoot, type MasterNodeTreeIssueFace } from '../lib/issue-status-foot'
import { rovingIndex } from '../lib/roving'
import {
  taskFaceForIssue,
  taskFilterEmpty,
  taskSelfId,
  tasksInFilter,
  type MasterNodeTreeTaskFilter,
} from '../lib/tasks'
import { IssueKindGlyph } from './IssueKindGlyph'
import { CanvasIssuePinLine } from './CanvasIssuePinLine'
import { useCanvasPinRemoval } from '../use-canvas-pin-removal'
import { issuePin } from '../lib/issue-mark'
import { TakeoverHeader, TaskDetailTakeover } from './SideCardTakeovers'
import {
  NEW_TASK_TITLE,
  TaskForm,
  TaskStateMark,
  TaskTile,
  type MasterNodeTreeTaskDraft,
} from './SideCardTaskSurfaces'
import { toastIssueArchived } from '../../issue-detail/issue-archive-toast'
import { focusListReturn } from '../../issue-detail/issue-focus'
import { IssueCloseAsk } from '../../issue-detail/IssueCloseAsk'
import { IssueOutcomeRow } from '../../issue-detail/IssueOutcomeRow'
import { IssueDeleteConfirm } from '../../issue-detail/IssueDeleteConfirm'
import { IssueDetailsPopover, type IssueDetailsEdges } from '../../issue-detail/IssueDetailsPopover'
import { IssueFollowToggle } from '../../issue-detail/IssueFollowToggle'
import { CarryMenuItem, IssueActionsMenu } from '../../issue-detail/issue-menus'
import { IssueFieldConflict, IssueFirstPost, TitleField } from '../../issue-detail/issue-post'
import { PendingReplyImages, ReplyComposer, ReplyList } from '../../issue-detail/issue-replies'
import { KINDS, SEVERITIES, severityLevel, severityTagLabel } from '../../issue-detail/issue-tag-options'
import { CarriesTag, IssueTag, SeverityMark } from '../../issue-detail/issue-tags'
import { useIssueViewFocus } from '../../issue-detail/use-issue-view-focus'
import { useNewReplies } from '../../issue-detail/use-new-replies'
import { useOwnReplyReveal } from '../../issue-detail/use-own-reply-reveal'

import '../../snapshot-collaboration/components/viewer-takeover.css'

/** The two faces, in the order the pill draws them. */
const ISSUE_FACES: readonly MasterNodeTreeIssueFace[] = ['comments', 'tasks']

/** The three filter words, in the order §2.10 writes them. */
const TASK_FILTERS: ReadonlyArray<readonly [MasterNodeTreeTaskFilter, string]> = [
  ['all', 'All'],
  ['scrapped', 'Scrapped'],
  ['completed', 'Completed'],
]

/** The Tasks face's own scroller, the task list. */
const TASK_LIST = '.mnt-viewer-issue-tasks__list'

/** The content edges the ⓘ's details line up with: the view's own head. */
const canvasIssueEdges: IssueDetailsEdges = (trigger) => (
  trigger?.closest<HTMLElement>('.mnt-viewer-issue-list__detail-head') ?? null
)

/**
 * The canvas side card's open Issue (G5a), the viewer's Issue view under the
 * node header (a1 2A, 3A, 4A): "‹ Issues" with ⓘ and the Issue's "…"; the
 * title with its pencil; the Kind, Severity and Status tags; Comments ·
 * Tasks at the left and Close issue or Reopen at the right; then on Comments
 * the first post, the replies with the new-reply chip and the reply box, and
 * on Tasks the task list with + Task. It reads and writes the Issue through
 * the selected-Issue controller the runtime creates (`issueSession`), the
 * viewer's own; Carry forward, Place pin and the task commands stay the
 * canvas's.
 */
export function CanvasIssueDetail({
  autoFocusBack,
  interaction,
  layer,
  onBack,
  viewModel,
}: {
  autoFocusBack: boolean
  interaction: MasterNodeTreeSideCardInteraction | undefined
  layer: Extract<MasterNodeTreeSideCardLayer, { kind: 'thread-detail' }>
  onBack: () => void
  viewModel: MasterNodeTreeSideCardViewModel
}) {
  const session = interaction?.issueSession
  const shown = session?.issue?.id === layer.issueId ? session.issue : null
  const issue = shown as MasterNodeTreeIssueProjection | null
  const {
    editing, setEditing, openEdit, closeEdit, claimEditFocus,
    backRef, captureList, returnFocus, detailsRef, editTitleRef, firstPostRef, tagsFocus,
  } = useIssueViewFocus()
  // The faces pill (§2.10). The view opens on Comments, or on Tasks for an
  // Issue that began as a task (group D answers 2B, 7B), or on the face the
  // layer hands it; the pill switches it from there, and the pick outlives a
  // refetch. The layer is keyed by the Issue, so another Issue starts again.
  const [pickedFace, setPickedFace] = useState<MasterNodeTreeIssueFace | null>(layer.face ?? null)
  const face: MasterNodeTreeIssueFace = pickedFace ?? (issue ? taskFaceForIssue(issue) : 'comments')
  // The Tasks face's own state: the filter, which is kept while this Issue's
  // view is open, the task the list opened, and the form.
  const [taskFilter, setTaskFilter] = useState<MasterNodeTreeTaskFilter>('all')
  const [openTaskId, setOpenTaskId] = useState<string | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const facePanelId = useId()
  // The close ask (§2.10, H:1105-1112) takes the reply box's place, holds its
  // own refusal line, and drops the typed outcome when it is dismissed.
  const [closing, setClosing] = useState(false)
  const [outcome, setOutcome] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const closeIssueRef = useRef<HTMLButtonElement>(null)
  const issueActionsRef = useRef<HTMLButtonElement>(null)
  const deleteCancelRef = useRef<HTMLButtonElement>(null)
  // While the close ask is up the pill waits (p.js:4213), by press and by key
  // alike: switching would drop the ask and orphan the typed outcome.
  const [middleScrolled, setMiddleScrolled] = useState(false)
  const pickFace = (value: MasterNodeTreeIssueFace) => {
    if (closing) return
    setPickedFace(value)
    setMiddleScrolled(false)
  }
  const onFaceKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, value: MasterNodeTreeIssueFace) => {
    const next = rovingIndex(event, ISSUE_FACES.indexOf(value), ISSUE_FACES.length)
    if (next === null) return
    pickFace(ISSUE_FACES[next]!)
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]
      ?.focus()
  }
  const middleShown = Boolean(session && issue && session.canRead && !session.gone)
  // The head's scroll area (the title, the tags) marks its foot with a
  // hairline while its content overflows it, as the viewer's does (DF9).
  const headRef = useRef<HTMLDivElement>(null)
  const chromeRef = useRef<HTMLDivElement>(null)
  const [headOverflows, setHeadOverflows] = useState(false)
  useEffect(() => {
    const area = headRef.current
    const content = chromeRef.current
    if (!middleShown || !area || !content || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setHeadOverflows(area.scrollHeight > area.clientHeight + 1))
    observer.observe(area)
    observer.observe(content)
    return () => observer.disconnect()
    // The task form and a task's own view stand in the head's place; the
    // head is watched again as they give way.
  }, [middleShown, newTaskOpen, openTaskId])
  // On Tasks the task list scrolls itself: the head's hairline follows it.
  useEffect(() => {
    const scroller = scrollRef.current
    if (face !== 'tasks' || !middleShown || !scroller || typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(() => {
      const list = scroller.querySelector<HTMLElement>(TASK_LIST)
      setMiddleScrolled((list?.scrollTop ?? 0) > 0)
    })
    observer.observe(scroller, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [face, middleShown])
  // The own reply that lands after Reply was pressed is brought into view.
  // The pin line's removal, held here so the Comments and Tasks faces show
  // the same one (EF8).
  const pinRemoval = useCanvasPinRemoval({
    hasPin: issue ? issuePin(issue) !== null : false,
    issueId: issue?.id ?? null,
    removePin: interaction?.removePin,
  })
  // A removal that takes the line away (Place pin not offered here) leaves
  // the focus on the view, not the page (EF8).
  const pinLineShown = Boolean(interaction?.placePin || (issue && issuePin(issue) && pinRemoval.removal.phase !== 'removed'))
  useLayoutEffect(() => {
    if (pinRemoval.removal.phase !== 'removed' || pinLineShown) return
    const active = document.activeElement
    if (!active || active === document.body) returnFocus(null)
  }, [pinLineShown, pinRemoval.removal.phase, returnFocus])
  const markOwnReplyReveal = useOwnReplyReveal({
    actorId: session?.actorId ?? '', messages: session?.presentation?.messages, scrollRef,
  })
  // The new-reply chip's memory sits above the faces, so Tasks and back keeps it.
  const newReplies = useNewReplies({
    // Reaching a reply that arrived while reading posts the read again (G5c).
    onReached: () => { session?.acknowledgeReplies() },
    actorId: session?.actorId ?? '',
    messages: session?.presentation?.status === 'ready' ? session.presentation.messages : undefined,
    ready: Boolean(session?.repliesRead),
    rowsShown: face === 'comments',
    scrollRef,
    selection: session?.selectionToken ?? '',
  })
  // The canvas's unsent reply is guarded on leaving (a3 5B): its prompt
  // discards the draft through the controller.
  const draft = session?.draft
  const clearDraft = session?.clearDraft
  useMasterNodeTreeSideCardDraftGuard({
    hasDraft: Boolean(draft && (draft.text.trim() || draft.files.length)),
    onDiscard: () => { clearDraft?.() },
    prompt: {
      cancelLabel: 'Keep editing',
      confirmLabel: 'Discard draft',
      description: 'Your unfinished comment will be discarded.',
      title: 'Discard this comment draft?',
      variant: 'destructive',
    },
  })
  /**
   * A refusal of a verb the view sends itself is shown once, where the press
   * was made, and the same button retries (principle 13). A version clash
   * reads the Issue again first, so the second press carries the version the
   * server now holds.
   */
  const refusal = async (error: unknown, verb: MasterNodeTreeIssueRefusalVerb): Promise<string> => {
    if (issueRefusalIsStale(error)) await interaction?.onRefetchIssue?.(layer.issueId)
    return issueRefusalLine(error, verb)
  }
  const busy = Boolean(session?.busy)
  // Carry forward or Unmark, the canvas's own verb (R38, R189); its refusal
  // is the view's one refusal line.
  const carryIssue = useIssueCommand('carry', async (on: boolean) => {
    await interaction!.onCarry!(issue!.id, on)
  }, {
    blocked: () => !interaction?.onCarry || !issue || busy || viewModel.readOnly,
    word: refusal,
  })
  // A new task on this Issue: the form closes on the answer and the list and
  // the counts read it at once (the runtime patches, then reads).
  const createTask = useIssueCommand('task', async (taskDraft: MasterNodeTreeTaskDraft) => (
    interaction!.onCreateTask!({
      issueId: issue!.id,
      command: {
        type: taskDraft.type,
        title: taskDraft.title,
        owner_id: taskDraft.ownerId,
        due: taskDraft.due,
        fields: taskDraft.fields,
      },
    })
  ), {
    blocked: () => !interaction?.onCreateTask || !issue,
    onDone: (created) => { leaveTaskSurfaces(created?.id ?? null) },
    word: refusal,
  })
  const taskError = createTask.line
  const clearTaskLine = createTask.clearLine
  // A task's surface giving way puts the focus on that task's tile, or on
  // + Task for a form that made none, never on the page (DF11).
  const focusAfterTask = useRef<{ taskId: string | null } | null>(null)
  const leaveTaskSurfaces = (taskId: string | null = null) => {
    focusAfterTask.current = { taskId }
    setOpenTaskId(null)
    setNewTaskOpen(false)
    clearTaskLine()
  }
  useLayoutEffect(() => {
    const target = focusAfterTask.current
    const list = scrollRef.current
    if (!target || newTaskOpen || openTaskId || !list) return
    focusAfterTask.current = null
    const tile = target.taskId ? [...list.querySelectorAll<HTMLElement>('[data-task-id]')]
      .find((row) => row.dataset.taskId === target.taskId) : null
    // The view's Back takes the focus as the view comes back (its
    // autofocus); the task's tile takes it from there.
    focusListReturn(tile ?? list.querySelector<HTMLElement>('.mnt-viewer-issue-tasks__foot .k-mnt-side-card__add-thread'),
      list, backRef.current)
  })

  if (interaction && session?.selectionToken && !session.canRead
    && interaction.issueDetail.issueId === layer.issueId) {
    // Read access went while the Issue was open: its content goes, the
    // reason stays, and an unsent reply can still be copied out.
    return <div className="mnt-viewer-issue-list" data-issue-view={layer.issueId}>
      <section aria-label="Issue details" className="mnt-viewer-issue-list__detail">
        <div className="mnt-viewer-issue-list__panel">
          <p role="alert">{session.readDisabledReason ?? 'This issue is no longer available.'}</p>
          <div className="mnt-viewer-issue-list__panel-verbs">
            {session.draft.text ? <button className="k-button k-button--ghost"
              onClick={() => void navigator.clipboard.writeText(session.draft.text)} type="button">Copy text</button> : null}
            <button autoFocus={autoFocusBack} className="k-button k-button--ghost" onClick={onBack}
              type="button">Back to issues</button>
          </div>
        </div>
      </section>
    </div>
  }

  if (!interaction || !session || !issue || session.gone) {
    // The Issue's own read is the judge: while it is out, and while the
    // layer walks the buckets, the view waits (with no row to stand in, the
    // controller has no selection yet: the runtime's read of the Issue
    // decides). "Issue unavailable" is the answer when a read says the Issue
    // is gone (the server's 404), or when there is no read to make; a row
    // missing from the list pages loaded is not an answer at all (G5 code 2).
    const readStatus = interaction?.issueDetail.issueStatus ?? 'idle'
    const resolving = !session?.gone
      && (Boolean(interaction?.issueDetail.resolvingBucket) || readStatus === 'pending')
    // The view's own head, "‹ Issues" over its hairline, with nothing yet to
    // detail or act on (DF10).
    return (
      <div className="mnt-viewer-issue-list" data-issue-view={layer.issueId}>
        <section aria-label="Issue details" className="mnt-viewer-issue-list__detail" data-face="comments">
          <div className="mnt-viewer-issue-list__detail-head">
            <div className="mnt-viewer-issue-list__header">
              <button aria-label="Back to issues" autoFocus={autoFocusBack}
                className="k-button k-button--ghost mnt-viewer-issue-list__back" onClick={onBack} type="button">
                <KyumiIcon className="mnt-viewer-issue-list__back-glyph" name="chevron" />
                Issues
              </button>
            </div>
          </div>
          <div className="mnt-viewer-issue-list__detail-scroll">
            {resolving ? (
              <div className="k-mnt-side-card__region-state" role="status">Loading issues…</div>
            ) : (
              <div className="k-mnt-empty" role="alert">
                <strong className="k-mnt-empty__title">Issue unavailable</strong>
                <span>This issue is not available in the selected revision.</span>
              </div>
            )}
          </div>
        </section>
      </div>
    )
  }
  const archived = Boolean(issue.archived_at)
  const closed = issueIsClosed(issue)
  // A visitor and a view-only person read the Issue and write nothing; the
  // write gate and the controller's own access answer together.
  const readOnly = viewModel.readOnly
  const canEdit = session.canWrite && !archived
  const canComment = (session.canComment ?? session.canWrite) && !archived
  const fieldsEditable = canEdit && Boolean(session.feature?.updateFields)
  const openTasks = issue.task_counts?.open ?? 0
  const kindLabel = KINDS.find((kind) => kind.value === issue.thread_type)?.label ?? issue.thread_type
  const statusLabel = archived ? 'Archived' : closed ? 'Closed' : 'Open'
  // The tasks ride the Issue's own read, the only one that carries them; the
  // rows answer for this Issue alone.
  const taskRead = interaction.issueTasks?.issueId === issue.id ? interaction.issueTasks : undefined
  const tasks = taskRead?.items ?? []
  const shownTasks = tasksInFilter(tasks, taskFilter)
  const completedTasks = tasks.filter((task) => task.state === 'completed').length
  const scrappedTasks = tasks.filter((task) => task.state === 'scrapped').length
  const openTaskRows = tasks.filter((task) => task.state === 'open').length
  // The whole face is workable only while the Issue is: a visitor, a closed
  // Issue and an archived one read it and write nothing (§2.10).
  const tasksWorkable = !readOnly && !archived && !closed
  const openTask = openTaskId ? tasks.find((task) => task.id === openTaskId) ?? null : null
  const statusWord = issueStatusFoot({
    closed,
    face,
    commentCount: issue.message_count,
    openTasks,
    hasTasks: Boolean(issue.task_counts
      && (issue.task_counts.open + issue.task_counts.completed + issue.task_counts.scrapped) > 0),
  })

  // The form and the task view are takeovers of their own over the Tasks
  // face, each with its own back hit, the way the prototype draws them.
  if (newTaskOpen) {
    return (
      <TaskForm
        busy={createTask.pending}
        error={taskError}
        head={(
          <TakeoverHeader autoFocusBack={false} backLabel="Back to Tasks" onBack={() => leaveTaskSurfaces()}
            title={NEW_TASK_TITLE} />
        )}
        onCancel={() => leaveTaskSurfaces()}
        onSave={(taskDraft) => { void createTask.run(taskDraft) }}
        people={interaction.mentionPeople ?? []}
        selfId={taskSelfId(interaction.viewerId)}
      />
    )
  }
  if (openTask) {
    return (
      <TaskDetailTakeover
        autoFocusBack={autoFocusBack}
        // No verb, and the foot says why in words the card already uses; the
        // open task's status line stays (coordinator default).
        footNote={archived
          ? 'Archived issues cannot receive replies.'
          : readOnly
            ? `You have view access to this ${viewModel.sharedNodeAccess ? 'shared node' : 'project'}.`
            : statusWord}
        interaction={interaction}
        key={openTask.id}
        onBack={() => { leaveTaskSurfaces(openTask.id) }}
        people={interaction.mentionPeople ?? []}
        refusal={refusal}
        task={openTask}
        workable={tasksWorkable}
      />
    )
  }

  const backToIssues = () => onBack()
  // While a Carry forward is out, Close issue, Archive and Delete wait, as
  // they wait for one another (DF4; the old canvas's `statusPending`).
  const verbsHeld = busy || carryIssue.pending
  // Close issue or Reopen, at the right of the faces. It keeps the focus
  // while its command is out and after a refusal, so the same press retries
  // (G4 fix 5).
  const closeControl = canEdit ? <KyumiButton
    aria-busy={verbsHeld || undefined}
    aria-disabled={verbsHeld || undefined}
    className="mnt-viewer-issue-list__small"
    onClick={() => {
      if (verbsHeld) return
      if (closed) void session.changeLifecycle('reopen')
      else setClosing(true)
    }}
    ref={closeIssueRef}
    variant="secondary"
  >
    {closed ? 'Reopen' : 'Close issue'}
  </KyumiButton> : null
  // The "…": Carry forward first, then Archive, or Restore once archived,
  // and Delete… after a divider (§2.10); the pin's verbs are on the pin line
  // (G5b).
  const carryRow = interaction.onCarry && interaction.carryOffered && !closed && !archived ? (
    <CarryMenuItem carried={Boolean(issue.carry)} disabled={verbsHeld}
      onPress={() => { void carryIssue.run(!issue.carry) }} />
  ) : null
  const issueMenu = canEdit || (archived && session.canWrite) ? <IssueActionsMenu busy={verbsHeld}
    deleteCancelRef={deleteCancelRef}
    lead={carryRow ?? undefined}
    lifecycle={canEdit ? 'archive' : 'restore'}
    onDelete={() => setConfirmDelete(true)}
    onLifecycle={() => {
      if (!canEdit) { void session.changeLifecycle('restore'); return }
      // "Issue archived · 2 tasks scrapped", with its Undo for 6 s (R127).
      // The view gives way to the list as the archive lands.
      void session.archive().then((answer) => { if (answer) toastIssueArchived(answer) })
    }}
    triggerRef={issueActionsRef} /> : null
  // Delete… asks in the window over the dimmed card (group D answer 8); it
  // stays while the delete runs, and Cancel or Escape brings the focus back
  // to the Issue's "…".
  const deleteConfirm = confirmDelete ? <IssueDeleteConfirm busy={verbsHeld} cancelRef={deleteCancelRef}
    error={session.refusal}
    onCancel={() => {
      // The view is inert while the window is open: it opens up again
      // before the focus goes back to it.
      flushSync(() => { setConfirmDelete(false) })
      returnFocus(issueActionsRef.current)
    }}
    onDelete={() => { void session.changeLifecycle('delete') }}
    replies={issue.message_count ?? 0}
    tasks={(issue.task_counts?.open ?? 0) + (issue.task_counts?.completed ?? 0)
      + (issue.task_counts?.scrapped ?? 0)} /> : null
  const closeAsk = closing ? <IssueCloseAsk busy={verbsHeld} error={session.refusal}
    onCancel={() => {
      // The ask waits for a close that is out.
      if (busy) return
      setClosing(false)
      setOutcome('')
      returnFocus(closeIssueRef.current)
    }}
    onClose={() => {
      // A Note closes with no outcome at all; every other kind is armed only
      // with text, so the command carries one (R121, R175).
      void session.changeLifecycle('close', outcome.trim() || undefined).then((saved) => {
        if (saved) { setClosing(false); setOutcome('') }
      })
    }}
    onOutcomeChange={setOutcome}
    openTasks={openTasks}
    optional={issueKind(issue.thread_type) === 'note'}
    outcome={outcome} /> : null
  // One refusal line for the Issue's verbs and Carry forward, shown while a
  // reply's edit is open too; the close ask and the delete window say their
  // own, and a reply's editor only its own save's (DF7).
  const line = session.refusal ?? carryIssue.line
  const refusalLine = line && !closing && !confirmDelete
    ? <p className="k-mnt-side-card__row-refusal" role="alert">{line}</p> : null
  // A visitor and a view-only person are told once why nothing here writes;
  // write access lost while typing says its own reason and offers the text
  // back instead. Never both.
  const accessLine = canComment ? null : readOnly && !session.draft.text
    ? <p className="mnt-viewer-issue-list__foot-status">
      <span className="k-mnt-side-card__foot-note" title={viewModel.readOnlyReason}>
        You have view access to this {viewModel.sharedNodeAccess ? 'shared node' : 'project'}.
      </span>
    </p>
    : <div className="mnt-viewer-issue-list__foot-status" role="status">
      {session.commentDisabledReason ?? session.writeDisabledReason ?? 'Comments are unavailable.'}
      {session.draft.text ? <button className="k-button k-button--ghost"
        onClick={() => void navigator.clipboard.writeText(session.draft.text)}
        type="button">Copy text</button> : null}
    </div>
  // The Tasks face keeps a single foot: the close ask takes + Task's place,
  // and a refusal or the access line continues that foot.
  const tasksFoot = face !== 'tasks' ? undefined
    : closeAsk ? 'close-ask' : refusalLine || accessLine ? 'refusal' : undefined
  const tasksEmpty = tasks.length === 0 && taskRead?.status !== 'pending' && taskRead?.status !== 'error'
  // The pin line (G5b): on Comments over the reply box, on Tasks over + Task;
  // nothing once a removal has taken it away (EF14).
  const pinLine = pinLineShown
    ? <CanvasIssuePinLine canWrite={session.canWrite} interaction={interaction} issue={issue} removal={pinRemoval}
      writeDisabledReason={session.writeDisabledReason ?? (readOnly ? viewModel.readOnlyReason : null)} />
    : null

  return <div className="mnt-viewer-issue-list" data-issue-view={layer.issueId}>
    <section aria-label={`${issue.title} issue`} className="mnt-viewer-issue-list__detail" data-face={face}
      data-foot={tasksFoot} ref={captureList}>
      <div className="mnt-viewer-issue-list__detail-head" inert={confirmDelete}>
        {/* Back at the left, Issue details and the Issue's "…" at the right:
            the head's first row, which never scrolls, over a hairline, as
            the viewer's sidecard header draws it (DF9). */}
        <div className="mnt-viewer-issue-list__header">
          <button aria-label="Back to issues" autoFocus={autoFocusBack}
            className="k-button k-button--ghost mnt-viewer-issue-list__back"
            onClick={backToIssues} ref={backRef} type="button">
            <KyumiIcon className="mnt-viewer-issue-list__back-glyph" name="chevron" />
            Issues
          </button>
          <div className="mnt-viewer-issue-list__header-verbs">
            {/* Follow or Following, any reader's own choice (activity-inbox D8). */}
            <IssueFollowToggle session={session} />
            <IssueDetailsPopover edges={canvasIssueEdges} file={issueDetailsFile(issue, viewModel)}
              issue={issue} kindLabel={kindLabel} statusLabel={statusLabel} triggerRef={detailsRef} />
            {issueMenu}
          </div>
        </div>
        <div className="mnt-viewer-issue-list__head-scroll"
          data-overflowing={headOverflows ? 'true' : undefined} ref={headRef}>
          <div className="mnt-viewer-issue-list__detail-chrome" ref={chromeRef}>
            {editing?.field === 'title' ? <div className="mnt-viewer-issue-list__detail-title">
              <TitleField claimFocus={claimEditFocus('title')} onChange={(value) => setEditing({ ...editing, value })}
                value={editing.value} />
              <div className="mnt-viewer-issue-list__panel-verbs">
                <button className="k-button k-button--ghost" onClick={() => closeEdit('title')} type="button">Cancel</button>
                <button className="k-button k-button--primary" disabled={busy || !editing.value.trim()} onClick={() => {
                  void session.saveField('title', editing.value.trim(), editing.version)
                    .then((saved) => { if (saved) closeEdit('title') })
                }} type="button">Save</button>
              </div>
            </div> : <div className="mnt-viewer-issue-list__title-line">
              {/* The title runs the full width; the pencil follows its last word. */}
              <h3>{issue.title}</h3>
              {canEdit ? <button aria-label="Edit title"
                className="k-button k-button--ghost k-mnt-side-card__hit mnt-viewer-issue-list__title-edit"
                onClick={() => openEdit({ field: 'title', value: issue.title, version: issue.updated_at })}
                ref={editTitleRef} type="button">
                <Pencil aria-hidden="true" className="mnt-viewer-issue-list__glyph" />
              </button> : null}
            </div>}
            {/* Kind and severity change through their own menus, on pick; the
                status changes through Close issue. */}
            <div className="mnt-viewer-issue-list__tags" {...tagsFocus}>
              <IssueTag busy={busy} editable={fieldsEditable} label={kindLabel}
                lead={<IssueKindGlyph kind={issueKind(issue.thread_type)} />} name="Kind"
                onPick={(value) => { void session.saveField('thread_type', value, issue.updated_at) }}
                options={KINDS.map((kind) => ({ ...kind, lead: <IssueKindGlyph kind={kind.value} /> }))}
                tone="kind" value={issue.thread_type} />
              <IssueTag busy={busy} editable={fieldsEditable} label={severityTagLabel(issue.severity)}
                lead={<span aria-hidden="true" className="mnt-viewer-issue-list__tag-mark" />} name="Severity"
                onPick={(value) => { void session.saveField('severity', value, issue.updated_at) }}
                options={SEVERITIES.map((severity) => ({ ...severity, lead: <SeverityMark severity={severity.value} /> }))}
                tone={severityLevel(issue.severity)} value={issue.severity} />
              <IssueTag busy={busy} editable={false} label={statusLabel}
                lead={<span aria-hidden="true" className="mnt-viewer-issue-list__tag-mark" />} name="Status"
                tone={statusLabel.toLowerCase()} />
              {/* Only an open Issue carries (EF9): an archive or a close keeps
                  the mark, which no longer says anything. */}
              {issue.carry && !closed && !archived
                ? <CarriesTag revision={issueCarryRevision(viewModel.issues.openDrafts)} /> : null}
            </div>
          </div>
        </div>
        {/* Comments · Tasks at the left, on the canvas's sliding knob, Close
            issue or Reopen at the right. The two halves are one choice, a
            real tablist over the panel below: `aria-selected`, one tab stop,
            and the arrows moving and selecting (G4 fix 13). "Tasks · n"
            counts the open tasks, 0 included (group D answers 5B, 6B). */}
        <div className="mnt-viewer-issue-list__tabs-row">
          <span
            aria-label="Issue face"
            className="k-mnt-side-card__preview-switcher k-mnt-side-card__switcher--inline k-mnt-side-card__issue-faces"
            role="tablist"
          >
            <span aria-hidden="true" className="k-mnt-side-card__issue-face-knob" data-face={face} />
            {ISSUE_FACES.map((value) => (
              <KyumiButton
                aria-controls={facePanelId}
                aria-selected={face === value}
                className="k-mnt-side-card__preview-tab"
                id={`${facePanelId}-${value}`}
                key={value}
                onClick={() => pickFace(value)}
                onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => { onFaceKeyDown(event, value) }}
                role="tab"
                tabIndex={face === value ? 0 : -1}
                variant="ghost"
              >
                {value === 'comments' ? 'Comments' : `Tasks · ${openTasks}`}
              </KyumiButton>
            ))}
          </span>
          {closeControl}
        </div>
      </div>
      <div aria-labelledby={`${facePanelId}-${face}`} className="mnt-viewer-issue-list__detail-scroll"
        data-face={face} inert={confirmDelete} data-scrolled={middleScrolled ? 'true' : undefined} id={facePanelId}
        onScrollCapture={(event) => {
          // The middle itself, or on Tasks the task list; never a field or a
          // queue that scrolls inside them.
          const target = event.target
          if (target !== event.currentTarget
            && !(target instanceof HTMLElement && target.matches(TASK_LIST))) return
          setMiddleScrolled((target as HTMLElement).scrollTop > 0)
        }}
        ref={scrollRef} role="tabpanel">
        {face === 'tasks' ? <section aria-label="Issue tasks" className="mnt-viewer-issue-tasks k-mnt-side-card__task-face">
          {/* The filter, each word with the count of its own list, kept while
              this Issue's view is open (p.js:4200). With no task yet there is
              nothing to filter: it comes with the first task (group D answer
              6A). */}
          {tasks.length > 0 ? <header className="mnt-viewer-issue-tasks__head">
            <span
              aria-label="Tasks shown"
              className="k-mnt-side-card__preview-switcher k-mnt-side-card__switcher--inline k-mnt-side-card__task-filter"
              role="radiogroup"
            >
              {TASK_FILTERS.map(([key, label], index) => {
                const count = key === 'scrapped'
                  ? scrappedTasks
                  : key === 'completed' ? completedTasks : tasks.length
                return (
                  <KyumiButton
                    aria-checked={taskFilter === key}
                    aria-label={`${label} ${count}`}
                    className="k-mnt-side-card__preview-tab"
                    key={key}
                    onClick={() => setTaskFilter(key)}
                    onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
                      const next = rovingIndex(event, index, TASK_FILTERS.length)
                      if (next === null) return
                      setTaskFilter(TASK_FILTERS[next]![0])
                      event.currentTarget.parentElement
                        ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]
                        ?.focus()
                    }}
                    role="radio"
                    tabIndex={taskFilter === key ? 0 : -1}
                    variant="ghost"
                  >
                    {label}
                    <span className="k-mnt-side-card__count">{count}</span>
                  </KyumiButton>
                )
              })}
            </span>
          </header> : null}
          <div className="mnt-viewer-issue-tasks__list">
            {taskRead?.status === 'pending' ? (
              <div className="k-mnt-side-card__region-state" role="status">Loading tasks…</div>
            ) : taskRead?.status === 'error' ? (
              <div className="k-mnt-empty" role="alert">
                <strong className="k-mnt-empty__title">Could not load tasks</strong>
                <span>{taskRead.error ?? 'Try opening this issue again.'}</span>
              </div>
            ) : tasksEmpty ? (
              <p className="mnt-viewer-issue-tasks__empty">No tasks yet</p>
            ) : shownTasks.length === 0 ? (
              <div className="k-mnt-side-card__region-state">{taskFilterEmpty(taskFilter)}</div>
            ) : (
              <ul className="k-mnt-side-card__tile-list">
                {shownTasks.map((task) => (
                  <li key={task.id}>
                    <TaskTile onOpen={() => { clearTaskLine(); setOpenTaskId(task.id) }} task={task} />
                  </li>
                ))}
              </ul>
            )}
            {/* All done: nothing is open any more and something was completed;
                the single Close issue verb stays at the right of the faces. */}
            {tasksWorkable && openTaskRows === 0 && completedTasks > 0 ? (
              <div className="k-mnt-side-card__all-done">
                <TaskStateMark state="completed" />
                <span>All done</span>
              </div>
            ) : null}
            {taskError ? <p className="k-mnt-side-card__row-refusal" role="alert">{taskError}</p> : null}
          </div>
          {/* The pin line above + Task, which opens the form on this Issue;
              the close ask takes + Task's place while it is open, and the
              pin line stays over it. */}
          {pinLine || (tasksWorkable && !closing && interaction.onCreateTask) ? <footer className="mnt-viewer-issue-tasks__foot">
            {pinLine}
            {tasksWorkable && !closing && interaction.onCreateTask ? <KyumiButton className="k-mnt-side-card__add-thread"
              onClick={() => { clearTaskLine(); setNewTaskOpen(true) }} variant="secondary">+ Task</KyumiButton> : null}
          </footer> : null}
        </section> : <>
          {/* The first post, set apart as the Issue's header (IssueFirstPost). */}
          <IssueFirstPost busy={busy} canEdit={canEdit} claimFocus={claimEditFocus('body')}
            editingValue={editing?.field === 'body' ? editing.value : null} frameRef={firstPostRef}
            getImageUrl={session.getImageUrl} issue={issue}
            onCancel={() => closeEdit('body')}
            onChange={(value) => { if (editing) setEditing({ ...editing, value }) }}
            onEdit={() => openEdit({ field: 'body', value: issue.body, version: issue.updated_at })}
            onSave={() => {
              if (!editing) return
              void session.saveField('body', editing.value.trim(), editing.version)
                .then((saved) => { if (saved) closeEdit('body') })
            }} />
          {/* On a closed Issue the outcome row sits between the first post and
              the replies; a reopen keeps it and dims it. */}
          <IssueOutcomeRow issue={issue} messages={session.presentation?.messages ?? []} />
          <IssueFieldConflict busy={busy} conflict={session.conflict}
            onKeepMine={() => {
              void session.saveField(session.conflict!.field, session.conflict!.mine,
                session.conflict!.savedVersion).then((saved) => { if (saved) setEditing(null) })
            }}
            onUseSaved={() => { session.clearConflict(); setEditing(null) }} />
          <ReplyList canEdit={canComment} chipHidden={Boolean(editing) || Boolean(session.conflict)}
            discussion={session} newReplies={newReplies}
            onFocusLost={() => returnFocus(null)}
            people={interaction.mentionPeople} scrollRef={scrollRef} />
        </>}
      </div>
      {/* One foot for both faces. The refusal and access lines, images still
          uploading for a posted reply, then the reply box, or the archived
          line, or the close ask in the box's place. */}
      {face === 'comments' || tasksFoot ? <div className="mnt-viewer-issue-list__detail-foot" inert={confirmDelete}>
        {face === 'comments' ? pinLine : null}
        {refusalLine}
        {accessLine}
        {face === 'comments' && !archived && !readOnly ? <PendingReplyImages discussion={session} /> : null}
        {face !== 'comments' ? null
          : archived ? <p className="mnt-viewer-issue-list__foot-note">Archived issues cannot receive replies.</p>
            : closing || (readOnly && !canComment && !session.draft.text) ? null
              : <ReplyComposer discussion={session} onPost={markOwnReplyReveal} people={interaction.mentionPeople} />}
        {closeAsk}
      </div> : null}
      {deleteConfirm}
    </section>
  </div>
}

/**
 * What the ⓘ names on the canvas: the file the Issue was raised on (none
 * when it has none, so the File row stays out) and the revision the node
 * header shows (coordinator default).
 */
function issueDetailsFile(issue: MasterNodeTreeIssueProjection, viewModel: MasterNodeTreeSideCardViewModel) {
  const file = issue.file_version_id
    ? viewModel.files.items.find((item) => item.fileVersionId === issue.file_version_id) ?? null
    : null
  const revisionNumber = viewModel.revision.status === 'unavailable' ? null : viewModel.revision.node.revisionNumber
  return {
    name: file?.fileName ?? null,
    revisionNumber,
    mode: file ? (file.role === 'drawing' ? '2d' as const : '3d' as const) : null,
  }
}
