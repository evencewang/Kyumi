import type { ReactNode } from 'react'
import { Outlet } from 'react-router-dom'

import { AppShell } from '@/features/app-shell'
import { useQuickReviewShellEntry } from './use-quick-review-shell-entry'

/** The signed-in shell: around its routes, or around `children` when given. */
export function AuthenticatedAppShell({ children }: { children?: ReactNode }) {
  const quickReviewEnabled = useQuickReviewShellEntry()
  return (
    <AppShell quickReviewEnabled={quickReviewEnabled}>
      {children ?? <Outlet />}
    </AppShell>
  )
}
