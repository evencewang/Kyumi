import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
} from 'react'

import { IssueImageCell } from '../side-card/components/IssueImageCell'
import { CommentRowMenu } from './issue-comments'
import type { MasterNodeTreeIssueAttachment } from '../side-card/issue-collaboration'
import { bareRelativeTime, bareShortName } from '../side-card/lib/collaborators'
import { useFocusAtEnd } from './issue-focus'
import type { ViewerIssueDiscussionSession } from './use-selected-issue'

const PREVIEW_LENGTH = 320
const INITIAL_ATTACHMENTS = 4

function fieldLabel(field: 'title' | 'body' | 'thread_type' | 'severity') {
  return field === 'body' ? 'description' : field === 'thread_type' ? 'kind' : field
}

export function LongText({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  return <div className="k-mnt-side-card__thread-body">
    {expanded || text.length <= PREVIEW_LENGTH ? text : `${text.slice(0, PREVIEW_LENGTH)}…`}
    {text.length > PREVIEW_LENGTH ? <button className="k-button k-button--ghost mnt-viewer-issue-list__inline-verb"
      onClick={() => setExpanded((value) => !value)} type="button">
      {expanded ? 'Read less' : 'Read more'}
    </button> : null}
  </div>
}

/**
 * Escape in an edit field stays there: it would otherwise reach the
 * sidecard and collapse it. The edit and its text stay; Cancel discards.
 */
function holdEscape(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
}

/** The title's field while it is edited. */
export function TitleField({ claimFocus, onChange, value }: {
  claimFocus: () => boolean
  onChange: (value: string) => void
  value: string
}) {
  const fieldRef = useRef<HTMLInputElement>(null)
  useFocusAtEnd(fieldRef, claimFocus)
  return <input aria-label="Edit issue title" className="k-input"
    onChange={(event) => onChange(event.target.value)} onKeyDown={holdEscape} ref={fieldRef} value={value} />
}

/** Sizes a text area to its text; the sheet's max-height caps it. */
function fitToText(field: HTMLTextAreaElement) {
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight}px`
}

/**
 * The description's text area, in the first post's frame while it is
 * edited. It sizes to its text on open, on each change and whenever its
 * width changes (the sidecard docks or turns into the phone overlay); past
 * about twelve lines it stops growing and scrolls (viewer-takeover.css).
 */
function DescriptionField({ claimFocus, onChange, value }: {
  claimFocus: () => boolean
  onChange: (value: string) => void
  value: string
}) {
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  useFocusAtEnd(fieldRef, claimFocus)
  useLayoutEffect(() => {
    if (fieldRef.current) fitToText(fieldRef.current)
  }, [value])
  useLayoutEffect(() => {
    const field = fieldRef.current
    if (!field || typeof ResizeObserver === 'undefined') return
    let width = field.clientWidth
    // Only a new width refits: the height this sets must not loop back.
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return
      width = field.clientWidth
      fitToText(field)
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [])
  return <textarea aria-label="Edit description" className="mnt-viewer-issue-list__description-field"
    onChange={(event) => onChange(event.target.value)} onKeyDown={holdEscape} ref={fieldRef} rows={1}
    value={value} />
}

export function Attachments({ attachments, getImageUrl }: {
  attachments: readonly MasterNodeTreeIssueAttachment[]
  getImageUrl?: (attachmentId: string) => Promise<string>
}) {
  const [all, setAll] = useState(false)
  const visible = all ? attachments : attachments.slice(0, INITIAL_ATTACHMENTS)
  if (!attachments.length) return null
  return <div aria-label="Attachments" className="mnt-viewer-issue-list__attachments">
    {visible.map((attachment) => <div className="mnt-viewer-issue-list__attachment" key={attachment.attachment_id}>
      {attachment.content_type.startsWith('image/')
        ? <IssueImageCell image={attachment} onGetImageUrl={getImageUrl} /> : null}
      <span>{attachment.file_name}</span>
    </div>)}
    {attachments.length > INITIAL_ATTACHMENTS ? <button className="k-button k-button--ghost mnt-viewer-issue-list__inline-verb"
      onClick={() => setAll((value) => !value)} type="button">
      {all ? 'Show fewer attachments' : `Show all attachments (${attachments.length})`}
    </button> : null}
  </div>
}

type SelectedIssue = NonNullable<ViewerIssueDiscussionSession['issue']>

/**
 * The first post, set apart as the Issue's header: no avatar, the
 * description and its attachments in a quiet frame, and who posted it under
 * them. Its "…" stays at the frame's top right. While the description is
 * edited (`editingValue` is its text), the frame itself is the field: the
 * text area has no box of its own, and Cancel · Save take the byline's place
 * at the frame's bottom right.
 */
export function IssueFirstPost({
  busy, canEdit, claimFocus, editingValue, frameRef, getImageUrl, issue, onCancel, onChange, onEdit, onSave,
}: {
  busy: boolean
  canEdit: boolean
  claimFocus: () => boolean
  editingValue: string | null
  frameRef: Ref<HTMLDivElement>
  getImageUrl?: (attachmentId: string) => Promise<string>
  issue: SelectedIssue
  onCancel: () => void
  onChange: (value: string) => void
  onEdit: () => void
  onSave: () => void
}) {
  const attachments = (issue.attachments ?? []) as readonly MasterNodeTreeIssueAttachment[]
  const postedBy = (issue.author?.full_name ?? issue.author_display_name ?? '').trim()
  const postedWhen = bareRelativeTime(issue.created_at)
  // Once the description is edited the line says who last edited it, the
  // author included (a1 9A, "Description only"): "Edited by Dana K · 2m", or
  // "Edited · 2m" with no name on the wire.
  const editedAt = issue.body_edited_at ?? null
  const editor = (issue.body_editor_display_name ?? '').trim()
  const editedWhen = editedAt ? bareRelativeTime(editedAt) : null
  return <div className="mnt-viewer-issue-list__first-post"
    data-editing={editingValue !== null ? 'true' : undefined} ref={frameRef}>
    {canEdit && editingValue === null ? <CommentRowMenu editLabel="Edit description"
      label="Initial entry actions" onDelete={null}
      onEdit={onEdit} /> : null}
    {editingValue !== null ? <DescriptionField claimFocus={claimFocus}
      onChange={onChange} value={editingValue} />
      : <LongText text={issue.body} />}
    <Attachments attachments={attachments} getImageUrl={getImageUrl} />
    {editingValue !== null ? <div className="mnt-viewer-issue-list__panel-verbs mnt-viewer-issue-list__first-post-verbs">
      <button className="k-button k-button--ghost" onClick={onCancel} type="button">Cancel</button>
      <button className="k-button k-button--primary" disabled={busy || !editingValue.trim()} onClick={onSave}
        type="button">Save</button>
    </div> : <p className="mnt-viewer-issue-list__posted-by">
      {editedAt ? <>
        {editor ? `Edited by ${bareShortName(editor)}` : 'Edited'}
        {editedWhen ? <> · <time dateTime={editedAt}>{editedWhen}</time></> : null}
      </> : <>
        Posted by {postedBy ? bareShortName(postedBy) : 'Someone'}
        {postedWhen ? <> · <time dateTime={issue.created_at}>{postedWhen}</time></> : null}
      </>}
    </p>}
  </div>
}

/**
 * A field saved elsewhere while it was edited: the saved value and the
 * edit, with Use saved value and Keep my edit.
 */
export function IssueFieldConflict({ busy, conflict, onKeepMine, onUseSaved }: {
  busy: boolean
  conflict: ViewerIssueDiscussionSession['conflict']
  onKeepMine: () => void
  onUseSaved: () => void
}) {
  if (!conflict) return null
  return <div role="alert" className="mnt-viewer-issue-list__conflict">
    <p>The saved {fieldLabel(conflict.field)} changed while you were editing.</p>
    <p>Saved value: {conflict.saved ?? 'Unassessed'}</p>
    <p>Your value: {conflict.mine}</p>
    <div className="mnt-viewer-issue-list__panel-verbs">
      <button className="k-button k-button--secondary"
        onClick={onUseSaved} type="button">Use saved value</button>
      <button className="k-button k-button--primary" disabled={busy} onClick={onKeepMine}
        type="button">Keep my edit</button>
    </div>
  </div>
}
