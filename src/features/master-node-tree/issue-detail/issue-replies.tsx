import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import { IssueImageQueue } from '../side-card/components/IssueImageQueue'
import { ISSUE_ARCHIVE_UNDO_MS } from '../side-card/lib/issue-archive'
import { issueIsClosed } from '../side-card/lib/issue-closed'
import { CommentEditor, IssuePost } from './issue-comments'
import { useMentionField } from '../side-card/components/MentionField'
import type { MasterNodeTreeIssueMessage } from '../side-card/issue-collaboration'
import type { MentionPerson } from '../side-card/lib/mentions'
import { leaveToast } from './issue-focus'
import { ReplyMenu } from './issue-menus'
import { Attachments, LongText } from './issue-post'
import { NewRepliesChip } from './NewRepliesChip'
import { replyRow, type NewReplies } from './use-new-replies'
import type { ViewerIssueDiscussionSession } from './use-selected-issue'

/** The posted replies whose images are still uploading, over the reply box. */
export function PendingReplyImages({ discussion }: { discussion: ViewerIssueDiscussionSession }) {
  return <>
    {(discussion.draft.pendingUploads ?? []).map((pending) => <div aria-label="Images for posted reply"
      className="mnt-viewer-issue-list__pending-upload" key={pending.messageId}>
      <p>Images for posted reply</p>
      <IssueImageQueue
        disabled={!discussion.canWrite || discussion.busy}
        intents={pending.files}
        onAdd={() => {}}
        onRemove={(intent) => {
          if (!discussion.busy) discussion.removePendingImage(pending.messageId, intent.id)
        }}
        showAdd={false}
      />
      <button className="k-button k-button--secondary" disabled={!discussion.canWrite || discussion.busy}
        onClick={() => void discussion.retryImages(pending.messageId)} type="button">Retry images</button>
    </div>)}
  </>
}

/**
 * The reply box at the sidecard's foot: the two-line field, then the image
 * attach control at the left and Reply at the right. The draft lives in
 * `discussion.draft`, so it survives this box giving way to the close ask.
 * On a closed Issue the field says that a reply reopens it (group D answer
 * 7A); the button stays the one word.
 */
export function ReplyComposer({ discussion, onPost, people }: {
  discussion: ViewerIssueDiscussionSession
  /** Called as Reply is pressed, so the own reply can be shown once it lands. */
  onPost: () => void
  people: readonly MentionPerson[] | undefined
}) {
  const draft = discussion.draft
  const canComment = discussion.canComment ?? discussion.canWrite
  const updateDraft = discussion.updateDraft
  const mention = useMentionField({
    people, viewerId: discussion.actorId, value: draft.text,
    onChange: (text) => updateDraft({ ...draft, text, replyOperationId: undefined }),
    initialRecords: draft.records,
    disabled: discussion.busy || !canComment,
  })
  const closed = discussion.issue ? issueIsClosed(discussion.issue) : false
  const records = JSON.stringify(mention.records)
  useEffect(() => {
    if (records !== JSON.stringify(draft.records)) updateDraft({ ...draft, records: mention.records })
  }, [records, draft, updateDraft, mention.records]) // The draft survives this composer mount.
  const canSend = canComment && !discussion.busy && Boolean(draft.text.trim())
  const post = () => { onPost(); void discussion.send(mention.mentions) }
  // The keys (DF16; Jimmy: "Enter sends reply, Cmd+enter … revert it"):
  // Enter sends, as the old canvas did; Cmd+Enter (Ctrl+Enter on Windows)
  // puts a new line at the caret; while the people menu is open Enter picks
  // the person; and nothing is sent while an input method is composing a
  // word, the Enter that ends it included (Safari's keyCode 229).
  const fieldRef = useRef<HTMLTextAreaElement | null>(null)
  const caretAfterBreak = useRef<number | null>(null)
  useLayoutEffect(() => {
    const caret = caretAfterBreak.current
    if (caret === null) return
    caretAfterBreak.current = null
    fieldRef.current?.setSelectionRange(caret, caret)
  }, [draft.text])
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    mention.fieldProps.onKeyDown(event)
    if (event.defaultPrevented || event.key !== 'Enter') return
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    // While a send is out, Enter and Cmd/Ctrl+Enter do nothing: a new line
    // would change the draft and let the next Enter post it again (EF7).
    if (discussion.busy) { event.preventDefault(); return }
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault()
      const field = event.currentTarget
      const start = field.selectionStart ?? field.value.length
      const end = field.selectionEnd ?? start
      const next = `${field.value.slice(0, start)}\n${field.value.slice(end)}`
      caretAfterBreak.current = start + 1
      mention.fieldProps.onChange({ target: { value: next, selectionStart: start + 1 } })
      return
    }
    // Shift+Enter and Alt+Enter keep the field's own new line.
    if (event.shiftKey || event.altKey) return
    event.preventDefault()
    if (canSend) post()
  }
  return <div className="mnt-viewer-issue-list__reply-box">
    <div className="k-mnt-side-card__mention-anchor k-mnt-side-card__mention-anchor--above">
      <textarea
        aria-disabled={discussion.busy || undefined}
        aria-label="Reply"
        className="mnt-viewer-issue-list__reply-field"
        // While a send is out the box keeps the focus (DF25): read only, not
        // disabled, which would drop the focus to the page.
        disabled={!canComment}
        readOnly={discussion.busy}
        id="viewer-issue-reply"
        placeholder={closed && discussion.canWrite ? 'Reply · this reopens the issue' : 'Reply or @mention someone…'}
        rows={2}
        value={draft.text}
        {...mention.fieldProps}
        onKeyDown={onKeyDown}
        ref={(field) => { fieldRef.current = field; mention.fieldProps.ref(field) }}
      />
      {mention.tokens}{mention.menu}
    </div>
    <div className="mnt-viewer-issue-list__reply-controls">
      <IssueImageQueue
        disabled={!discussion.canWrite || discussion.busy}
        intents={draft.files}
        onAdd={(files) => discussion.updateDraft({ ...draft, files: [...draft.files, ...files.map((file) => ({
          id: crypto.randomUUID(), operationId: crypto.randomUUID(), file,
          state: 'ready' as const, error: null,
        }))] })}
        onRemove={(intent) => discussion.updateDraft({ ...draft, files: draft.files.filter((item) => item.id !== intent.id) })}
      />
      <button aria-label="Post reply" className="k-button k-button--primary mnt-viewer-issue-list__reply-post"
        disabled={!canSend}
        onClick={post} type="button">Reply</button>
    </div>
  </div>
}

/** The one reply edit open, and the version it edits (DF14). */
interface OpenReplyEdit {
  commentId: string
  version: string
}

function ReplyRow({
  canEdit, message, discussion, editingVersion, onDirtyChange, onEditEnd, onEditStart, onFocusLost, people,
  scrollRef,
}: {
  canEdit: boolean
  message: MasterNodeTreeIssueMessage
  discussion: ViewerIssueDiscussionSession
  /** The version this reply's open edit edits; null while none is open. */
  editingVersion: string | null
  /** Told whether the open edit's text differs from the reply's. */
  onDirtyChange: (dirty: boolean) => void
  /** This reply's edit closes. */
  onEditEnd: () => void
  /** Asks for this reply's edit, at the version on show. */
  onEditStart: (version: string) => void
  onFocusLost?: () => void
  people: readonly MentionPerson[] | undefined
  scrollRef: RefObject<HTMLElement | null>
}) {
  if (message.activity?.type === 'issue_severity_changed') {
    return <li className="k-mnt-side-card__severity-activity" key={message.id}>{message.body}</li>
  }
  // Severity is the one visible system activity. Pin and other audit events
  // stay in their own histories instead of becoming apparent replies.
  if (message.message_type === 'system') return null
  // A refusal said at this reply: its edit's save, in the editor, or its
  // delete, right under the reply it put back (DF15).
  const ownRefusal = discussion.replyRefusal?.commentId === message.id ? discussion.replyRefusal : null
  // A reply just posted comes back without its author until the next read;
  // when it is the viewer's own, the people list the view already has names
  // it at once. Anyone else without an author still reads "Someone".
  const author = message.author?.full_name?.trim()
    || (message.author_id && message.author_id === discussion.actorId
      ? people?.find((person) => person.userId === message.author_id)?.name
      : null)
  // The new-reply chip gives the focus to the first new reply, in the design
  // system's ring.
  return <li className="k-mnt-side-card__reply k-focus-ring" data-comment-id={message.id} tabIndex={-1}>
    <IssuePost at={message.created_at} author={author} body={message.body}
      bodyContent={editingVersion ? <CommentEditor
        busy={discussion.busy}
        // Only this edit's own save speaks here; the view's line says the rest (DF7).
        error={ownRefusal?.kind === 'edit' ? ownRefusal.line : null}
        initialBody={message.body}
        initialRecords={(message.mentions ?? []).filter((mention) => Boolean(mention.name))
          .map((mention) => ({ name: mention.name ?? '', userId: mention.user_id }))}
        mentionPeople={people}
        onCancel={() => { discussion.clearReplyRefusal(); onEditEnd() }}
        onDirtyChange={onDirtyChange}
        onSave={(body, mentions) => { void discussion.saveComment(message.id, body, mentions, editingVersion)
          .then((saved) => { if (saved) onEditEnd() }) }}
        viewerId={discussion.actorId}
      /> : <LongText text={message.body} />} editedAt={message.edited_at}>
      <Attachments attachments={message.attachments ?? []} getImageUrl={discussion.getImageUrl} />
      {ownRefusal?.kind === 'delete' && !editingVersion
        ? <p className="k-mnt-side-card__row-refusal" role="alert">{ownRefusal.line}</p> : null}
      {message.message_type === 'comment' && message.author_id === discussion.actorId && canEdit && !editingVersion
        ? <ReplyMenu
          onDelete={() => {
            if (discussion.busy) return
            // The reply it leaves beside: the next one, else the one before.
            const rows = [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? [])]
            const at = rows.findIndex((row) => row.dataset.commentId === message.id)
            const beside = (rows[at + 1] ?? rows[at - 1])?.dataset.commentId ?? null
            // No confirm (R174): the reply goes at once, with an Undo for 6 s.
            const held = discussion.deleteComment(message.id)
            if (!held) return
            // Its "…" leaves with it, so the focus goes to the reply beside
            // it, else where the view says, once the menu has gone: the view
            // is inert while it is open.
            setTimeout(() => {
              const active = document.activeElement
              if (active && active !== document.body) return
              const row = beside ? replyRow(scrollRef.current, beside) : null
              if (row) row.focus({ preventScroll: true })
              else onFocusLost?.()
            }, 0)
            const toastId = toast.success('Comment deleted', {
              action: { label: 'Undo', onClick: () => {
                const refocus = leaveToast()
                flushSync(() => { held.undo() })
                if (refocus) replyRow(scrollRef.current, message.id)?.focus()
              } },
              duration: ISSUE_ARCHIVE_UNDO_MS,
            })
            void held.settled.then(() => { toast.dismiss(toastId) })
          }}
          // While a save is out, another edit waits: its editor, and the
          // refusal it may bring, stay on show (DF23).
          editHeld={discussion.busy}
          onEdit={() => { onEditStart(message.updated_at) }}
        /> : null}
      {discussion.commentConflict?.id === message.id ? <div className="mnt-viewer-issue-list__conflict" role="alert">
        <p>This reply changed while you were editing.</p>
        <p>Saved value: {discussion.commentConflict.saved.body}</p>
        <p>Your value: {discussion.commentConflict.mine}</p>
        <div className="mnt-viewer-issue-list__panel-verbs">
          <button className="k-button k-button--secondary"
            onClick={() => { discussion.useSavedComment(); onEditEnd() }} type="button">Use saved value</button>
          <button className="k-button k-button--primary" disabled={discussion.busy} onClick={() => {
            void discussion.saveComment(message.id,
              discussion.commentConflict!.mine, discussion.commentConflict!.mentions,
              discussion.commentConflict!.saved.updated_at).then((saved) => { if (saved) onEditEnd() }) }}
            type="button">Keep my edit</button>
        </div>
      </div> : null}
    </IssuePost>
  </li>
}

/** A replies read that failed: its line, and "Try again". */
function RepliesReadFailed({ discussion, line }: { discussion: ViewerIssueDiscussionSession; line: string | null }) {
  return <>
    <p role="alert">{line}</p>
    <div className="mnt-viewer-issue-list__panel-verbs">
      <button className="k-button k-button--secondary" onClick={() => void discussion.retryReplies()}
        type="button">Try again</button>
    </div>
  </>
}

/**
 * "Replies · N" (the human replies shown; no count at none). Then the
 * replies: loading, the read's error, "No replies yet" or the rows, and the
 * new-reply chip at their foot. Other people's replies arrive on their own
 * (the read is live); the card counts the new ones with `useNewReplies` above
 * its faces, over `scrollRef`, the scroller the rows sit in.
 */
export function ReplyList({
  canEdit, chipHidden = false, discussion, newReplies, onFocusLost, people, scrollRef,
}: {
  canEdit: boolean
  /** An edit or a conflict panel of the card's own is open: the chip stands aside. */
  chipHidden?: boolean
  discussion: ViewerIssueDiscussionSession
  newReplies?: NewReplies
  /** Where the focus goes when a reply it was on leaves the view. */
  onFocusLost?: () => void
  people: readonly MentionPerson[] | undefined
  scrollRef: RefObject<HTMLElement | null>
}) {
  const replies = (discussion.presentation?.messages ?? []).filter((message) => (
    message.activity?.type === 'issue_severity_changed' || message.message_type !== 'system'
  ))
  const repliesShown = discussion.presentation && discussion.presentation.status !== 'loading'
    && discussion.presentation.status !== 'error'
  const humanReplies = repliesShown ? replies.filter((message) => message.message_type !== 'system').length : 0
  // One reply edit at a time, on both cards (DF14; G5 F5/F6): opening
  // another closes the open one, at once while its text is unchanged, and
  // after "Discard your changes?" while it is not.
  // The list is on show while mounted; a refused delete whose reply sits out
  // of view also toasts its line (DF21), once.
  const showReplyList = discussion.showReplyList
  useEffect(() => showReplyList(), [showReplyList])
  // The refusal carries whether it was toasted, so a list mounted again (a
  // face switch) never says it twice (EF10); the line's own box is what must
  // be in view.
  const replyRefusal = discussion.replyRefusal
  const noteToasted = discussion.noteReplyRefusalToasted
  useLayoutEffect(() => {
    if (!replyRefusal || replyRefusal.kind !== 'delete' || replyRefusal.toasted) return
    const scroller = scrollRef.current
    const line = replyRow(scroller, replyRefusal.commentId)
      ?.querySelector<HTMLElement>('.k-mnt-side-card__row-refusal')
    if (!scroller || !line) return
    const outer = scroller.getBoundingClientRect()
    const inner = line.getBoundingClientRect()
    if (inner.bottom >= outer.top && inner.top <= outer.bottom) return
    noteToasted()
    toast.error(replyRefusal.line)
  }, [noteToasted, replyRefusal, scrollRef])
  const [openEdit, setOpenEdit] = useState<OpenReplyEdit | null>(null)
  const [asked, setAsked] = useState<OpenReplyEdit | null>(null)
  // Whether the open edit's text differs from its reply's.
  const [dirty, setDirty] = useState(false)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  // An edit whose reply has left the rows on show (a save answered gone or
  // stale, or a live read without it) is closed, and forgets its text
  // (DF18); its discard ask closes with it (EF11). While the replies are
  // still being read, the edit waits.
  const rowsOnShow = discussion.presentation?.status === 'ready' ? discussion.presentation.messages : null
  const [editsLeft, setEditsLeft] = useState(0)
  if (openEdit && rowsOnShow && !rowsOnShow.some((row) => row.id === openEdit.commentId)) {
    setOpenEdit(null)
    setDirty(false)
    setAsked(null)
    setEditsLeft((count) => count + 1)
  }
  // The focus it held, in its field or the ask, went with it: it goes where
  // the view says, as for a reply deleted with nothing beside it (EF11).
  const focusLost = useRef(onFocusLost)
  useLayoutEffect(() => { focusLost.current = onFocusLost })
  useEffect(() => {
    if (!editsLeft) return
    const timer = setTimeout(() => {
      const active = document.activeElement
      if (active && active !== document.body) return
      focusLost.current?.()
    }, 0)
    return () => clearTimeout(timer)
  }, [editsLeft])
  const startEdit = (next: OpenReplyEdit) => {
    // A held delete goes out as an edit starts, as on the canvas; not before
    // the discard ask, so Keep editing keeps its Undo (DF22).
    void discussion.flushHeldDelete()
    setDirty(false)
    discussion.clearReplyRefusal()
    setOpenEdit(next)
  }
  const requestEdit = (next: OpenReplyEdit) => {
    if (discussion.busy) return
    if (openEdit && openEdit.commentId !== next.commentId && dirty) { setAsked(next); return }
    startEdit(next)
  }
  const endEdit = (commentId: string) => {
    setOpenEdit((current) => current?.commentId === commentId ? null : current)
  }
  // Keep editing goes back to the open edit's own text.
  const keepEditing = () => {
    const kept = openEdit?.commentId
    setAsked(null)
    setTimeout(() => {
      const row = kept ? replyRow(scrollRef.current, kept) : null
      row?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
    }, 0)
  }
  return <>
    <div className="mnt-viewer-issue-list__replies-head">
      <h4 className="mnt-viewer-issue-list__replies-title">Replies{humanReplies ? ` · ${humanReplies}` : ''}</h4>
    </div>
    {discussion.presentation?.status === 'loading' ? <p role="status">Loading replies…</p>
      : discussion.presentation?.status === 'error' ? <RepliesReadFailed discussion={discussion}
        line={discussion.presentation.error} />
        : !discussion.presentation ? null
          : replies.length === 0 ? <p className="mnt-viewer-issue-list__replies-empty">No replies yet</p>
            : <ol className="k-mnt-side-card__replies">
              {discussion.presentation.messages.map((message) => <ReplyRow canEdit={canEdit}
                discussion={discussion} key={message.id} message={message}
                editingVersion={openEdit?.commentId === message.id ? openEdit.version : null}
                onDirtyChange={setDirty} onEditEnd={() => endEdit(message.id)}
                onEditStart={(version) => requestEdit({ commentId: message.id, version })}
                onFocusLost={onFocusLost} people={people} scrollRef={scrollRef} />)}
            </ol>}
    {discussion.presentation?.status === 'ready' && discussion.presentation.error
      ? <RepliesReadFailed discussion={discussion} line={discussion.presentation.error} /> : null}
    {newReplies ? <NewRepliesChip count={newReplies.count} onPress={newReplies.reveal}
      hidden={chipHidden || Boolean(openEdit) || Boolean(discussion.commentConflict)} /> : null}
    {/* The app's own words for dropping typed changes (the part name's). */}
    <Dialog onOpenChange={(open) => { if (!open) keepEditing() }} open={Boolean(asked)}>
      {/* The window hands no focus back to the "…" it came from, which has
          gone: Discard's edit opens on its field, and Keep editing goes back
          to the open edit's. */}
      <KyumiMntDialogContent aria-describedby={undefined} className="k-mnt-compact-dialog" finalFocus={false}
        initialFocus={keepEditingRef} role="alertdialog" showCloseButton={false}>
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">Discard your changes?</DialogTitle>
        </DialogHeader>
        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton onClick={() => {
            const next = asked
            setAsked(null)
            if (next) startEdit(next)
          }} variant="ghost">Discard</KyumiButton>
          <KyumiButton onClick={keepEditing} ref={keepEditingRef} variant="primary">Keep editing</KyumiButton>
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  </>
}
