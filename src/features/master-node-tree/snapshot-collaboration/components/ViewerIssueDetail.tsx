import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { Pencil } from 'lucide-react'

import { KyumiIcon } from '@/design-system'
import { ConfirmContext, type ConfirmOptions } from '@/hooks/use-confirm'

import { IssueKindGlyph } from '../../side-card/components/IssueKindGlyph'
import { toastIssueArchived } from '../../issue-detail/issue-archive-toast'
import { focusListReturn } from '../../issue-detail/issue-focus'
import { IssueHeadBackContext, useIssueHeadBack } from '../../issue-detail/issue-head-back'
import { IssueCloseAsk } from '../../issue-detail/IssueCloseAsk'
import { IssueOutcomeRow } from '../../issue-detail/IssueOutcomeRow'
import { IssueDeleteConfirm } from '../../issue-detail/IssueDeleteConfirm'
import { useMentionPeople } from '../../side-card/components/MentionField'
import { issueKind } from '../../side-card/lib/issue-kind'
import { taskFaceForIssue } from '../../side-card/lib/tasks'
import { IssueDetailsPopover } from '../../issue-detail/IssueDetailsPopover'
import { IssueFollowToggle } from '../../issue-detail/IssueFollowToggle'
import { IssueActionsMenu } from '../../issue-detail/issue-menus'
import { ViewerIssuePinFoot } from '../../issue-detail/IssuePinFoot'
import { IssueFieldConflict, IssueFirstPost, TitleField } from '../../issue-detail/issue-post'
import type { LabRaisedFrom } from '../../issue-detail/use-lab-raised-from'
import { PendingReplyImages, ReplyComposer, ReplyList } from '../../issue-detail/issue-replies'
import { KINDS, SEVERITIES, severityLevel, severityTagLabel } from '../../issue-detail/issue-tag-options'
import { CarriesTag, IssueTag, SeverityMark } from '../../issue-detail/issue-tags'
import { hasPinLine } from '../../issue-detail/pin-line'
import { useNewReplies } from '../../issue-detail/use-new-replies'
import { useIssueViewFocus } from '../../issue-detail/use-issue-view-focus'
import { useOwnReplyReveal } from '../../issue-detail/use-own-reply-reveal'
import type { ViewerIssueListSession } from '../use-viewer-issue-list'
import type { ViewerIssueDiscussionSession } from '../../issue-detail/use-selected-issue'
import type { ViewerPinMutationController } from '../use-viewer-pin-mutations'
import { ViewerIssueSidecardHeader } from './ViewerIssueSidecardHost'
import { ViewerIssueTasks } from './ViewerIssueTasks'

/** The Tasks face's own scroller, the task list (ViewerIssueTasks). */
const TASK_LIST = '.mnt-viewer-issue-tasks__list'

/** The app's own question for an unsent reply (the canvas's, CanvasIssueDetail), asked by the lab head's Back (PK26 A). */
const DISCARD_REPLY_DRAFT: ConfirmOptions = {
  cancelLabel: 'Keep editing',
  confirmLabel: 'Discard draft',
  description: 'Your unfinished comment will be discarded.',
  title: 'Discard this comment draft?',
  variant: 'destructive',
}

/** The G14 still's link glyph, 12 px (the lab's `LINK_GLYPH`, comments-panel.js, card 2.46). */
function RaisedFromGlyph() {
  return <svg aria-hidden="true" fill="none" focusable="false" height="12" stroke="currentColor" strokeLinecap="round"
    strokeWidth="1.5" viewBox="0 0 16 16" width="12">
    <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9" />
    <path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.9-.9" />
  </svg>
}

/**
 * "Raised from {name}" between the title and the chips (card 5.13; batch-1 G14 A, R3 9A): the link glyph, then the
 * words in `--text-secondary`, one line cut with "…", the whole words in a native tooltip, as the lab's line has them.
 * On this model a click, Enter or Space lights the callout; on another revision it is plain words (call 13).
 */
function RaisedFromLine({ line }: { line: LabRaisedFrom }) {
  const content = <><RaisedFromGlyph /><span>{line.words}</span></>
  return line.light
    ? <button className="mnt-viewer-issue-list__raised-from" data-action="raised-from" onClick={line.light}
      title={line.words} type="button">{content}</button>
    : <p className="mnt-viewer-issue-list__raised-from" title={line.words}>{content}</p>
}

/**
 * Scrolls the shrunken head just enough to show `item` whole, or its top
 * when it is taller than the head. With room, the head never scrolls and
 * this does nothing.
 */
function revealInHead(head: HTMLElement, item: HTMLElement) {
  const outer = head.getBoundingClientRect()
  const inner = item.getBoundingClientRect()
  if (inner.top < outer.top) head.scrollTop -= outer.top - inner.top
  else if (inner.bottom > outer.bottom) {
    head.scrollTop += Math.min(inner.bottom - outer.bottom, inner.top - outer.top)
  }
}

export function ViewerIssueDetail({
  carryRevision = null, session, discussion, pinController, onDeleteIssue, raisedFrom = null,
}: {
  /** The revision a carried Issue moves to, when the host knows it (d 9A). */
  carryRevision?: number | null
  session: ViewerIssueListSession
  discussion: ViewerIssueDiscussionSession
  pinController?: ViewerPinMutationController
  /**
   * On a 3D screen, the lab viewer's delete (5.12; R4-3A, 59.2 A, 63.36 A): the "…" Delete asks the page's one
   * confirm, the tile's own, naming the replies, tasks and images that go (CC98), and the lab's line says "Issue
   * deleted: {title}." (L15); the screen then closes the Issue. Resolves true when deleted. Without it the card's own
   * confirm window stays (group D answer 8).
   */
  onDeleteIssue?: (issueId: string) => Promise<boolean>
  /**
   * On a 3D screen, the GD&T callout the Issue was raised from (5.13; batch-1 R6 13A): its line under the title, or
   * null when there is none (no link, or the callout gone: R4 8B).
   */
  raisedFrom?: LabRaisedFrom | null
}) {
  const issue = discussion.issue
  // The view's focus rules, and the title or description edit they follow.
  const {
    editing, setEditing, openEdit, closeEdit, claimEditFocus,
    backRef, captureList, returnFocus, detailsRef, editTitleRef, firstPostRef, tagsFocus,
  } = useIssueViewFocus()
  // The lab head's "‹ Issues" runs this view's own back (5.8b; 40.7A, CC1): to the list, a removed pin's line cleared.
  // There, the panels' own "Back to issues" step aside.
  // With a typed reply it first asks the app's "Discard this comment draft?" (40.7A, PK26 A): Discard clears this
  // Issue's draft and goes back; Keep stays, the focus on the head's Back.
  const confirm = useContext(ConfirmContext)
  const labHead = useContext(IssueHeadBackContext)
  const head = useIssueHeadBack(() => {
    const leave = () => {
      if (!discussion.gone && discussion.canRead && issue) pinController?.clearRemoved()
      session.selectIssue(null)
    }
    if (!confirm || !discussion.draft.text.trim()) {
      leave()
      return
    }
    void confirm(DISCARD_REPLY_DRAFT).then(async (discard) => {
      // Once the question has let the focus go (its trap ends as it closes).
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      if (!discard) {
        labHead?.focusHeadBack()
        return
      }
      discussion.clearDraft()
      // The question's button leaves with it: the list's own return then puts the focus on the tile just left.
      const active = document.activeElement
      if (active instanceof HTMLElement && active.closest('[role="dialog"], [role="alertdialog"]')) active.blur()
      leave()
    })
  })
  const headBack = Boolean(head?.headBack)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // The lab's delete is being asked or sent (5.12): the "…" holds its verbs, so a second Delete is never asked.
  const [labDeleting, setLabDeleting] = useState(false)
  const [closing, setClosing] = useState(false)
  const [outcome, setOutcome] = useState('')
  // An Issue opens on Comments, or on Tasks when it began as a task (the
  // send-back Blocker, R240; group D answers 2B, 7B), until a face is picked.
  const [pickedFace, setPickedFace] = useState<'comments' | 'tasks' | null>(null)
  const face: 'comments' | 'tasks' = pickedFace ?? (issue ? taskFaceForIssue(issue) : 'comments')
  const scrollRef = useRef<HTMLDivElement>(null)
  // While the middle is scrolled away from its top, a hairline edges it
  // under the head. A face opens at its top, so a switch clears it. On
  // Tasks the task list scrolls itself, and gives way to a task's detail or
  // the new-task form: the edge follows the list that is there, if any.
  const [middleScrolled, setMiddleScrolled] = useState(false)
  const showFace = (next: 'comments' | 'tasks') => {
    setPickedFace(next)
    setMiddleScrolled(false)
  }
  const middleShown = !discussion.gone && discussion.canRead && !discussion.detailPending && Boolean(issue)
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
  // A short window shrinks the head, whose scroll area (title, tags and the
  // head's notices) then scrolls on its own. A notice or status line that
  // newly appears there is scrolled into view.
  const headRef = useRef<HTMLDivElement>(null)
  const headMessages = useRef<ReadonlySet<string> | null>(null)
  // The head's scroll area marks its foot with a hairline while its content
  // overflows it; its size and its content's are watched for that.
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
  }, [middleShown])
  useLayoutEffect(() => {
    const head = headRef.current
    if (!head) { headMessages.current = null; return }
    const shown = [...head.querySelectorAll<HTMLElement>('[data-head-reveal]')]
    const before = headMessages.current
    headMessages.current = new Set(shown.map((item) => item.dataset.headReveal ?? ''))
    if (!before) return
    for (const item of shown) {
      if (!before.has(item.dataset.headReveal ?? '')) revealInHead(head, item)
    }
  })
  // The prompts give the focus back where they were asked from, as the
  // remove-pin confirm does: the delete window opens on its Cancel and
  // returns to Issue actions, the close prompt returns to Close issue.
  const closeIssueRef = useRef<HTMLButtonElement>(null)
  const issueActionsRef = useRef<HTMLButtonElement>(null)
  const deleteCancelRef = useRef<HTMLButtonElement>(null)
  // The replies shown when Reply was pressed: the own reply that lands after
  // them is brought into view, since the box sits outside the scroller.
  const markOwnReplyReveal = useOwnReplyReveal({
    actorId: discussion.actorId, messages: discussion.presentation?.messages, scrollRef,
  })
  // The new-reply chip's memory sits above the faces, so Tasks and back keeps
  // it, and a reply that lands while Tasks shows is new.
  const newReplies = useNewReplies({
    // Reaching a reply that arrived while reading posts the read again (G5c).
    onReached: () => { discussion?.acknowledgeReplies() },
    actorId: discussion.actorId,
    messages: discussion.presentation?.status === 'ready' ? discussion.presentation.messages : undefined,
    ready: Boolean(discussion.repliesRead),
    rowsShown: face === 'comments',
    scrollRef,
    selection: discussion.selectionToken ?? '',
  })
  const people = useMentionPeople(
    !discussion.gone && discussion.canRead && !discussion.detailPending && issue
      ? discussion.feature?.identity.organizationId
      : undefined,
  )
  // The Issue deleted, the viewer's own Delete included: the focus the view
  // held goes to the panel's Back to issues, never to the page (DF19, DF11).
  const goneBackRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!discussion.gone) return
    if (headBack) head?.focusHeadBack()
    else focusListReturn(goneBackRef.current, null)
  }, [discussion.gone, head, headBack])
  const moveFace = (event: ReactKeyboardEvent<HTMLButtonElement>, next: 'comments' | 'tasks') => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    showFace(next)
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[role="tab"][aria-selected="false"]`)
      ?.focus()
  }
  if (discussion.gone) return <section aria-label="Selected issue" className="mnt-viewer-issue-list__detail">
    <div className="mnt-viewer-issue-list__panel">
      <p role="alert">This issue was deleted</p>
      <div className="mnt-viewer-issue-list__panel-verbs">
        {headBack ? null : <button className="k-button k-button--ghost" onClick={() => session.selectIssue(null)}
          ref={goneBackRef} type="button">Back to issues</button>}
      </div>
    </div>
  </section>
  if (!discussion.canRead) return <section aria-label="Selected issue" className="mnt-viewer-issue-list__detail">
    <div className="mnt-viewer-issue-list__panel">
      <p role="alert">{discussion.readDisabledReason ?? 'This issue is no longer available.'}</p>
      <div className="mnt-viewer-issue-list__panel-verbs">
        {discussion.draft.text ? <button className="k-button k-button--ghost"
          onClick={() => void navigator.clipboard.writeText(discussion.draft.text)} type="button">Copy text</button> : null}
        {headBack ? null : <button className="k-button k-button--ghost" onClick={() => session.selectIssue(null)}
          type="button">Back to issues</button>}
      </div>
    </div>
  </section>
  if (discussion.detailError && !issue) return <section aria-label="Selected issue" className="mnt-viewer-issue-list__detail">
    <div className="mnt-viewer-issue-list__panel">
      <p role="alert">Could not load this issue.</p>
      <div className="mnt-viewer-issue-list__panel-verbs">
        {headBack ? null : <button className="k-button k-button--ghost" onClick={() => session.selectIssue(null)}
          type="button">Back to issues</button>}
        <button className="k-button k-button--secondary" onClick={() => void discussion.retryDetail()}
          type="button">Retry</button>
      </div>
    </div>
  </section>
  if (discussion.detailPending || !issue) return <p role="status">Loading issue…</p>
  const archived = Boolean(issue.archived_at)
  const closed = issue.status === 'closed' || issue.status === 'resolved'
  const canEdit = discussion.canWrite && !archived
  const canComment = (discussion.canComment ?? discussion.canWrite) && !archived
  const backToIssues = () => {
    pinController?.clearRemoved()
    session.selectIssue(null)
  }
  const kindLabel = KINDS.find((kind) => kind.value === issue.thread_type)?.label ?? issue.thread_type
  const statusLabel = archived ? 'Archived' : closed ? 'Closed' : 'Open'
  const fieldsEditable = canEdit && Boolean(discussion.feature?.updateFields)
  const closeControl = canEdit ? <button className="k-button k-button--secondary mnt-viewer-issue-list__small"
    disabled={discussion.busy}
    ref={closeIssueRef} onClick={() => {
      if (closed) void discussion.changeLifecycle('reopen')
      else setClosing(true)
    }} type="button">{closed ? 'Reopen' : 'Close issue'}</button> : null
  // The Issue's "…" in the sidecard header: Archive then Delete…, or Restore
  // then Delete… once archived (the canvas head's menu, §2.10).
  const issueMenu = canEdit || (archived && discussion.canWrite) ? <IssueActionsMenu busy={discussion.busy || labDeleting}
    // With no window of its own on 3D, Delete… hands the focus back to the "…", where the page's confirm returns it.
    deleteCancelRef={onDeleteIssue ? issueActionsRef : deleteCancelRef} lifecycle={canEdit ? 'archive' : 'restore'}
    onDelete={() => {
      if (!onDeleteIssue) {
        setConfirmDelete(true)
        return
      }
      // On 3D the page's one confirm asks, as the tile's trash does (R4-3A), and the lab says the line (5.12).
      if (labDeleting) return
      setLabDeleting(true)
      void onDeleteIssue(issue.id).finally(() => setLabDeleting(false))
    }}
    onLifecycle={() => {
      if (!canEdit) { void discussion.changeLifecycle('restore'); return }
      // "Issue archived · 2 tasks scrapped", with its Undo for 6 s (R127).
      void discussion.archive().then((answer) => {
        if (answer) toastIssueArchived(answer, () => returnFocus(issueActionsRef.current))
      })
    }}
    triggerRef={issueActionsRef} /> : null
  // Delete… asks in the window over the dimmed card (group D answer 8); it
  // stays while the delete runs, and Cancel or Escape brings the focus back
  // to the Issue's "…".
  const deleteConfirm = confirmDelete ? <IssueDeleteConfirm busy={discussion.busy} cancelRef={deleteCancelRef}
    error={discussion.refusal}
    onCancel={() => {
      // The view is inert while the window is open: it opens up again
      // before the focus goes back to it.
      flushSync(() => { setConfirmDelete(false) })
      returnFocus(issueActionsRef.current)
    }}
    onDelete={() => {
      void discussion.changeLifecycle('delete').then((deleted) => { if (deleted) setConfirmDelete(false) })
    }}
    replies={issue.message_count ?? 0}
    tasks={(issue.task_counts?.open ?? 0) + (issue.task_counts?.completed ?? 0)
      + (issue.task_counts?.scrapped ?? 0)} /> : null
  const closeAsk = closing ? <IssueCloseAsk busy={discussion.busy} error={discussion.refusal}
    onCancel={() => { setClosing(false); setOutcome(''); returnFocus(closeIssueRef.current) }}
    onClose={() => { void discussion.changeLifecycle('close', outcome.trim()).then((saved) => {
      if (saved) { setClosing(false); setOutcome('') }
    }) }}
    onOutcomeChange={setOutcome}
    openTasks={issue.task_counts?.open ?? 0}
    optional={issue.thread_type === 'note'}
    outcome={outcome}
  /> : null
  // The close ask and the delete window say their own refusal.
  const refusalLine = discussion.refusal && !closing && !confirmDelete
    ? <p className="k-mnt-side-card__row-refusal" role="alert">{discussion.refusal}</p> : null
  // Only a pin line that shows fills a foot slot, so the Tasks foot under
  // the close ask goes when there is none.
  const pinFoot = pinController && hasPinLine(pinController) ? <ViewerIssuePinFoot controller={pinController}
    surface={issue.pin_target === 'drawing' ? 'drawing' : 'model'} /> : null
  // The Tasks face keeps a single foot: the close ask takes + Task's place
  // under the pin line, and a refusal continues that foot
  // (viewer-takeover.css).
  const tasksFoot = face !== 'tasks' ? undefined : closeAsk ? 'close-ask' : refusalLine ? 'refusal' : undefined
  return <section aria-label="Selected issue" className="mnt-viewer-issue-list__detail" data-face={face}
    ref={captureList}
    data-foot={tasksFoot}>
    {/* The head keeps its height with room; in a short window it shrinks to
        a minimum, so the middle keeps its minimum and the foot never covers
        anything (side-card.css). The title, the tags and the head's notices
        and confirms scroll in their own area, with a hairline at its foot
        while they overflow it; the Comments · Tasks row sits under that
        area, so nothing is ever drawn under the row. */}
    <div className="mnt-viewer-issue-list__detail-head" inert={confirmDelete}>
    <div className="mnt-viewer-issue-list__head-scroll"
      data-overflowing={headOverflows ? 'true' : undefined} ref={headRef}>
    <div className="mnt-viewer-issue-list__detail-chrome" ref={chromeRef}>
    {/* Back at the left, Issue details and the Issue's "…" at the right, in
        the sidecard header. */}
    <ViewerIssueSidecardHeader>{(file) => (
      <div className="mnt-viewer-issue-list__header" inert={confirmDelete}>
        <button aria-label="Back to issues" className="k-button k-button--ghost mnt-viewer-issue-list__back"
          onClick={backToIssues} ref={backRef} type="button">
          <KyumiIcon className="mnt-viewer-issue-list__back-glyph" name="chevron" />
          Issues
        </button>
        <div className="mnt-viewer-issue-list__header-verbs">
          {/* Follow or Following, any reader's own choice (activity-inbox D8). */}
          <IssueFollowToggle session={discussion} />
          <IssueDetailsPopover file={file} issue={issue} kindLabel={kindLabel} statusLabel={statusLabel}
            triggerRef={detailsRef} />
          {issueMenu}
        </div>
      </div>
    )}</ViewerIssueSidecardHeader>
    {session.selectedExcluded ? <p data-head-reveal="excluded" role="status">
      This issue is outside the current filters.
    </p> : null}
    {/* The title in edit: the field across the full width, then Cancel ·
        Save under it at the right, as the description's edit has them. */}
    {editing?.field === 'title' ? <div className="mnt-viewer-issue-list__detail-title">
      <TitleField claimFocus={claimEditFocus('title')} onChange={(value) => setEditing({ ...editing, value })}
        value={editing.value} />
      <div className="mnt-viewer-issue-list__panel-verbs">
        <button className="k-button k-button--ghost" onClick={() => closeEdit('title')} type="button">Cancel</button>
        <button className="k-button k-button--primary" disabled={discussion.busy || !editing.value.trim()} onClick={() => {
          void discussion.saveField('title', editing.value.trim(), editing.version)
            .then((saved) => { if (saved) closeEdit('title') })
        }} type="button">Save</button>
      </div>
    </div> : <div className="mnt-viewer-issue-list__title-line">
      {/* The title runs the full width; the pencil follows its last word. */}
      <h3>{issue.title}</h3>
      {canEdit ? <button aria-label="Edit title"
        className="k-button k-button--ghost k-mnt-side-card__hit mnt-viewer-issue-list__title-edit"
        ref={editTitleRef}
        onClick={() => openEdit({ field: 'title', value: issue.title, version: issue.updated_at })}
        type="button">
        <Pencil aria-hidden="true" className="mnt-viewer-issue-list__glyph" />
      </button> : null}
    </div>}
    {raisedFrom ? <RaisedFromLine line={raisedFrom} /> : null}
    {/* Kind and severity change through their own menus, on pick; the
        status changes through Close issue (the tags' focus rule,
        `useIssueViewFocus`). */}
    <div className="mnt-viewer-issue-list__tags" {...tagsFocus}>
      <IssueTag busy={discussion.busy} editable={fieldsEditable} label={kindLabel}
        lead={<IssueKindGlyph kind={issueKind(issue.thread_type)} />} name="Kind"
        onPick={(value) => { void discussion.saveField('thread_type', value, issue.updated_at) }}
        options={KINDS.map((kind) => ({ ...kind, lead: <IssueKindGlyph kind={kind.value} /> }))}
        tone="kind" value={issue.thread_type} />
      <IssueTag busy={discussion.busy} editable={fieldsEditable} label={severityTagLabel(issue.severity)}
        lead={<span aria-hidden="true" className="mnt-viewer-issue-list__tag-mark" />} name="Severity"
        onPick={(value) => { void discussion.saveField('severity', value, issue.updated_at) }}
        options={SEVERITIES.map((severity) => ({ ...severity, lead: <SeverityMark severity={severity.value} /> }))}
        tone={severityLevel(issue.severity)} value={issue.severity} />
      <IssueTag busy={discussion.busy} editable={false} label={statusLabel}
        lead={<span aria-hidden="true" className="mnt-viewer-issue-list__tag-mark" />} name="Status"
        tone={statusLabel.toLowerCase()} />
      {/* Only an open Issue carries (EF9). */}
      {issue.carry && !closed && !archived ? <CarriesTag revision={carryRevision} /> : null}
    </div>
    </div>
    </div>
    {/* Comments · Tasks at the left, Close issue or Reopen at the right. */}
    <div className="mnt-viewer-issue-list__tabs-row">
    <div aria-label="Issue sections"
      className="mnt-viewer-issue-list__section-tabs k-mnt-side-card__preview-switcher k-mnt-side-card__switcher--inline"
      role="tablist">
      <button aria-selected={face === 'comments'} onClick={() => showFace('comments')}
        className="k-button k-button--ghost k-mnt-side-card__preview-tab" onKeyDown={(event) => moveFace(event, 'tasks')}
        role="tab" tabIndex={face === 'comments' ? 0 : -1}
        type="button">Comments</button>
      <button aria-selected={face === 'tasks'} onClick={() => showFace('tasks')}
        className="k-button k-button--ghost k-mnt-side-card__preview-tab" onKeyDown={(event) => moveFace(event, 'comments')}
        role="tab" tabIndex={face === 'tasks' ? 0 : -1}
        // The open tasks, "Tasks · 0" included (group D answers 5B, 6B).
        type="button">Tasks · {issue.task_counts?.open ?? 0}</button>
    </div>
    {closeControl}
    </div>
    </div>
    <div className="mnt-viewer-issue-list__detail-scroll" inert={confirmDelete} data-face={face}
      data-scrolled={middleScrolled ? 'true' : undefined}
      onScrollCapture={(event) => {
        // The middle itself, or on Tasks the task list; never a field or
        // a queue that scrolls inside them.
        const target = event.target
        if (target !== event.currentTarget
          && !(target instanceof HTMLElement && target.matches(TASK_LIST))) return
        setMiddleScrolled((target as HTMLElement).scrollTop > 0)
      }} ref={scrollRef}>
    {/* On Tasks the pin line sits in the task list's foot, above + Task;
        while the close ask takes + Task's place, the line stays over it. */}
    {face === 'tasks' ? <ViewerIssueTasks discussion={discussion} footLead={pinFoot}
      footLeadOnly={tasksFoot === 'close-ask'} issue={issue} people={people} /> : <>
    {/* The first post, set apart as the Issue's header (IssueFirstPost). */}
    <IssueFirstPost busy={discussion.busy} canEdit={canEdit} claimFocus={claimEditFocus('body')}
      editingValue={editing?.field === 'body' ? editing.value : null} frameRef={firstPostRef}
      getImageUrl={discussion.getImageUrl} issue={issue}
      onCancel={() => closeEdit('body')}
      onChange={(value) => { if (editing) setEditing({ ...editing, value }) }}
      onEdit={() => openEdit({ field: 'body', value: issue.body, version: issue.updated_at })}
      onSave={() => {
        if (!editing) return
        void discussion.saveField('body', editing.value.trim(), editing.version)
          .then((saved) => { if (saved) closeEdit('body') })
      }} />
    {/* A reopened Issue keeps its old outcome, dimmed, under the first post,
        as the canvas shows it (DF17; 21 "Close needs an outcome"). */}
    {issue.reopened && !closed ? <IssueOutcomeRow issue={issue}
      messages={discussion.presentation?.messages ?? []} /> : null}
    <IssueFieldConflict busy={discussion.busy} conflict={discussion.conflict}
      onKeepMine={() => {
        void discussion.saveField(discussion.conflict!.field, discussion.conflict!.mine,
          discussion.conflict!.savedVersion).then((saved) => { if (saved) setEditing(null) })
      }}
      onUseSaved={() => { discussion.clearConflict(); setEditing(null) }} />
    <ReplyList canEdit={canComment} chipHidden={Boolean(editing) || Boolean(discussion.conflict)}
      discussion={discussion} newReplies={newReplies} onFocusLost={() => returnFocus(null)} people={people}
      scrollRef={scrollRef} />
    </>}
    </div>
    {/* One foot for both faces. The lifecycle verbs sit in the chrome over
        both, so the Tasks face shows their refusal and the close ask too;
        the ask keeps its slot on a face switch, so it is never remounted.
        The pin line opens the Comments foot, over the reply box. */}
    {face === 'comments' || tasksFoot ? <div className="mnt-viewer-issue-list__detail-foot" inert={confirmDelete}>
      {face === 'comments' ? pinFoot : null}
      {refusalLine}
      {face === 'comments' && !canComment ? <div className="mnt-viewer-issue-list__foot-status" role="status">
        {discussion.commentDisabledReason ?? discussion.writeDisabledReason ?? 'Comments are unavailable.'}
        {discussion.draft.text ? <button className="k-button k-button--ghost"
          onClick={() => void navigator.clipboard.writeText(discussion.draft.text)}
          type="button">Copy text</button> : null}
      </div> : null}
      {face === 'comments' && !archived ? <PendingReplyImages discussion={discussion} /> : null}
      {face !== 'comments' ? null
        : archived ? <p className="mnt-viewer-issue-list__foot-note">Archived issues cannot receive replies.</p>
          : closing ? null : <ReplyComposer discussion={discussion} onPost={markOwnReplyReveal} people={people} />}
      {/* While closing, the ask takes the reply box's place (6F-a); the
          unsent reply stays in the discussion's draft. */}
      {closeAsk}
    </div> : null}
    {deleteConfirm}
  </section>
}
