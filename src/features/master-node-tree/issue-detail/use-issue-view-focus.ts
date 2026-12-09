import { useLayoutEffect, useRef, useState, type FocusEvent as ReactFocusEvent } from 'react'

import { canTakeFocus, FOCUSABLE } from './issue-focus'

/** The title or the description, open in its edit, with the version it was opened on. */
export interface IssueViewEdit {
  field: 'title' | 'body'
  value: string
  version: string
}

/**
 * The open Issue view's focus rules, the same on both cards (viewer rounds 3
 * to 5): where a prompt, a closed edit or a tag taken off the page gives the
 * focus back. The view seats the refs this hands it on its own controls:
 * `backRef` on Back to issues, `detailsRef` on the ⓘ, `editTitleRef` on the
 * title's pencil, `firstPostRef` on the first post's frame, `captureList` on
 * the view's own section, and `tagsFocus` on the tags row.
 */
export function useIssueViewFocus() {
  const [editing, setEditing] = useState<IssueViewEdit | null>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLElement | null>(null)
  const captureList = (section: HTMLElement | null) => {
    if (section) listRef.current = section.parentElement
  }
  // A prompt gives the focus back to the verb it came from. When that verb
  // is disabled or gone (a close in flight, the Issue archived, write access
  // lost), the focus goes to Back to issues; with the Issue view gone too,
  // to the first control of the list around it. It never drops to the page,
  // where the next Escape would close the card.
  const returnFocus = (target: HTMLElement | null) => {
    for (const candidate of [target, backRef.current]) {
      if (!canTakeFocus(candidate)) continue
      candidate.focus()
      if (candidate.ownerDocument.activeElement === candidate) return
    }
    listRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
  }
  // The kind or severity tag that holds the focus, or held it until it was
  // taken off the page. A pick the server refuses for lost write access
  // turns the tag into a plain label; the focus then goes to Issue details
  // (then Back to issues) rather than dropping to the page.
  const detailsRef = useRef<HTMLButtonElement>(null)
  const focusedTag = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const tag = focusedTag.current
    if (!tag || tag.isConnected) return
    focusedTag.current = null
    const active = tag.ownerDocument.activeElement
    if (active && active !== tag.ownerDocument.body) return
    returnFocus(detailsRef.current)
  })
  // A blur lets go of the focused tag, so a later change cannot pull the
  // focus back, unless it is only the window losing the focus: a refused
  // save that lands while the app is in the background still takes the
  // fallback. A tag taken off the page sends none (React holds events while
  // it commits).
  const tagsFocus = {
    onBlur: (event: ReactFocusEvent<HTMLElement>) => {
      // A move to another control, or to nothing while the window keeps the
      // focus; not the window itself going to the background.
      if (event.relatedTarget || event.currentTarget.ownerDocument.hasFocus()) focusedTag.current = null
    },
    onFocus: (event: ReactFocusEvent<HTMLElement>) => {
      if (event.target.matches('button.mnt-viewer-issue-list__tag')) focusedTag.current = event.target
    },
  }
  // The edit the person just opened, whose field takes the focus once.
  const openedEdit = useRef<'title' | 'body' | null>(null)
  const claimEditFocus = (field: 'title' | 'body') => () => {
    if (openedEdit.current !== field) return false
    openedEdit.current = null
    return true
  }
  const openEdit = (edit: IssueViewEdit) => {
    openedEdit.current = edit.field
    setEditing(edit)
  }
  // Cancel or Save closes an edit, taking its buttons off the page: the
  // focus goes back to what opened it, the pencil or the first post's "…",
  // or with that gone the round 3 order. A focus the person already moved
  // elsewhere while a save was out stays there.
  const closedEdit = useRef<'title' | 'body' | null>(null)
  const editTitleRef = useRef<HTMLButtonElement>(null)
  const firstPostRef = useRef<HTMLDivElement>(null)
  const closeEdit = (field: 'title' | 'body') => {
    closedEdit.current = field
    setEditing(null)
  }
  useLayoutEffect(() => {
    const closed = closedEdit.current
    if (!closed || editing) return
    closedEdit.current = null
    const active = document.activeElement
    if (active && active !== document.body) return
    returnFocus(closed === 'title' ? editTitleRef.current
      : firstPostRef.current?.querySelector<HTMLElement>('.k-mnt-side-card__reply-verbs button') ?? null)
  })
  return {
    editing, setEditing, openEdit, closeEdit, claimEditFocus,
    backRef, captureList, returnFocus, detailsRef, editTitleRef, firstPostRef, tagsFocus,
  }
}
