import { useEffect } from 'react'

/**
 * Arm the browser's native unsaved-changes prompt (tab close, reload, and
 * hard navigation) while `when` is true.
 *
 * In-app route changes cannot be intercepted here: `useBlocker` requires a
 * data router and the app mounts `<BrowserRouter>`, so the exits we control
 * are guarded case-by-case with `useConfirm()` and every other exit is made
 * non-destructive by keeping drafts in a module store.
 */
export function useUnsavedChangesGuard(when: boolean) {
  useEffect(() => {
    if (!when) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      // Chromium still requires a set returnValue for the prompt to appear.
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [when])
}
