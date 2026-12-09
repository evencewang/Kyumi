import { createContext, useContext, useLayoutEffect, useRef } from 'react'

/**
 * The Issue panel's way back to its list, told to a head that carries Back of its own (card 5.8b): on a 3D screen the
 * lab side card's head reads "‹ Issues" (40.7A, CC1, CC2), and its Back runs the content's own back, not a class-name
 * lookup. The content registers its back while an Issue or the New issue form shows.
 */
export interface IssueHeadBackRegistration {
  back: () => void
  /** The back asks its own discard question (the New issue form's guard); otherwise the head asks the app's first. */
  guarded: boolean
}

export interface IssueHeadBack {
  register(registration: IssueHeadBackRegistration): () => void
  /** The head carries Back: the content's own Back lines step aside (the deleted, read-lost and failed-read panels). */
  headBack: boolean
  /** Puts the focus on the head's Back, where a panel's own Back has stepped aside (DF19, DF11). */
  focusHeadBack(): void
}

export const IssueHeadBackContext = createContext<IssueHeadBack | null>(null)

/**
 * Registers the content's back with the head, if there is one: the latest `back` is always the one run, so it may be
 * an inline function. Returns the head, or null where the content draws its own Back only (the app's own card, 2D).
 */
export function useIssueHeadBack(back: () => void, { guarded = false, enabled = true } = {}): IssueHeadBack | null {
  const head = useContext(IssueHeadBackContext)
  const latest = useRef(back)
  useLayoutEffect(() => { latest.current = back })
  useLayoutEffect(() => {
    if (!head || !enabled) return undefined
    return head.register({ back: () => latest.current(), guarded })
  }, [enabled, guarded, head])
  return head
}
