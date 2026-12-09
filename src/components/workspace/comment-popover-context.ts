import { createContext, useContext } from 'react'

/**
 * True once the user has drag-resized the enclosing CommentPopover (resizable
 * popovers only). Thread content consumes this to trade its fixed default
 * caps (e.g. max-h-60 on the message list) for flex growth so added height
 * shows more of the thread instead of empty space.
 */
export const CommentPopoverUserSizedContext = createContext(false)

export function useCommentPopoverUserSized() {
  return useContext(CommentPopoverUserSizedContext)
}
