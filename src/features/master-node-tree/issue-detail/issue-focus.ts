import { useLayoutEffect, type RefObject } from 'react'

export const FOCUSABLE = [
  'button:not(:disabled)', 'input:not(:disabled)', 'select:not(:disabled)', 'textarea:not(:disabled)',
  'summary', '[href]', '[tabindex]:not([tabindex="-1"])',
].join(', ')

/**
 * A toast's Undo takes itself off the page once pressed, and sonner then puts
 * the focus back where it was before the toaster took it, which can win over
 * the view's own choice (Chrome). `leaveToast` blurs a focused toast first,
 * so that return has run before the view focuses what it chooses. True when
 * the focus was on a toast or already on the page, so the view takes it; a
 * focus left elsewhere (a click in Safari moves none) stays where it is.
 * A toast in the 3D viewer's lane (the lab's `.x-toast`, 5.8b) is left the
 * same way: it goes from the page once pressed, taking the focus with it.
 */
export function leaveToast(): boolean {
  const active = document.activeElement
  if (active instanceof HTMLElement && active.closest('[data-sonner-toaster], .x-toast')) {
    active.blur()
    return true
  }
  return !active || active === document.body
}

/** Whether `element` is on the page and can take the focus now. */
export function canTakeFocus(element: HTMLElement | null): element is HTMLElement {
  return Boolean(element?.isConnected && !element.matches(':disabled'))
}

/**
 * Where the focus goes once an Issue's view, or a task's own surface, has
 * given way to its list and the focus has dropped to the page (DF11): the
 * row it was about, else the list's first control. A focus already on
 * something stays there, unless it is `displaced`: a control that took it
 * only because the view came back (its Back's autofocus). True when it moved
 * the focus.
 */
export function focusListReturn(row: HTMLElement | null | undefined, list: HTMLElement | null | undefined,
  displaced?: HTMLElement | null): boolean {
  const active = document.activeElement
  if (active && active !== document.body && active !== displaced) return false
  const target = (row && canTakeFocus(row) ? row : null)
    ?? [...(list?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
      .find((control) => control.getAttribute('tabindex') !== '-1' && canTakeFocus(control))
  target?.focus()
  return Boolean(target)
}

/**
 * An edit field takes the focus when the person opens the edit, with the
 * caret after its text: the control that opened it (the pencil, or the "…"
 * menu) goes away, and the focus would otherwise drop to the page. Only
 * then: `claimFocus` answers yes once per opening, so a field that mounts
 * again (Comments after Tasks, with the edit still open) leaves the focus
 * where it is.
 */
export function useFocusAtEnd(fieldRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
  claimFocus: () => boolean) {
  useLayoutEffect(() => {
    const field = fieldRef.current
    if (!field || !claimFocus()) return
    field.focus()
    field.setSelectionRange(field.value.length, field.value.length)
  }, [claimFocus, fieldRef])
}
