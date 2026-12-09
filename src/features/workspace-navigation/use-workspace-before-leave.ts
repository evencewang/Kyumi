import { useCallback, useMemo, useRef } from 'react'

export type WorkspaceBeforeLeaveGuard = () => boolean | Promise<boolean>

interface GuardRegistration {
  guard: WorkspaceBeforeLeaveGuard
}

export function useWorkspaceBeforeLeave() {
  const activeRegistration = useRef<GuardRegistration | null>(null)
  const registerBeforeLeave = useCallback((guard: WorkspaceBeforeLeaveGuard) => {
    const registration = { guard }
    activeRegistration.current = registration
    return () => {
      if (activeRegistration.current === registration) activeRegistration.current = null
    }
  }, [])
  const confirmNavigation = useCallback(async () => (
    activeRegistration.current ? await activeRegistration.current.guard() : true
  ), [])

  return useMemo(() => ({
    confirmNavigation,
    registerBeforeLeave,
  }), [confirmNavigation, registerBeforeLeave])
}
