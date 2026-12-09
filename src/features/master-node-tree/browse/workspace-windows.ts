import { useCallback, useState } from 'react'

import type { UprevReviewState } from '@/features/uprev'

/**
 * The workspace's up-rev windows (20-uprev; the seam of R319): Send on an
 * open draft, Pending and Sent back on its ask, Review for an approver (G4).
 * One door for every caller: the bar, the card's verb, the drafts window's
 * tiles, the stage's tag and the Queue's deep-link reader (30-queue F4).
 */
export type UprevWindowKind = 'send' | 'pending' | 'sent-back' | 'review'

/** What a window opens on: the node, and the draft or the ask; the window reads the other. */
export interface UprevWindowIds {
  partId: string
  draftId?: string
  requestId?: string
  /** Review only: the step, pick and text a return from the docked review brings back (R152). */
  resume?: UprevReviewState
}

export interface UprevWindowTarget {
  kind: UprevWindowKind
  partId: string
  draftId: string | null
  requestId: string | null
  resume: UprevReviewState | null
  /** When it opened: a read fetched later that lacks its draft means the draft is gone. */
  at: number
}

export type OpenUprevWindow = (kind: UprevWindowKind, ids: UprevWindowIds) => void

/** The window on show, its door and its close. */
export function useWorkspaceWindows() {
  const [uprevWindow, setUprevWindow] = useState<UprevWindowTarget | null>(null)
  const openUprevWindow = useCallback<OpenUprevWindow>((kind, ids) => {
    setUprevWindow({
      kind,
      partId: ids.partId,
      draftId: ids.draftId ?? null,
      requestId: ids.requestId ?? null,
      resume: ids.resume ?? null,
      at: Date.now(),
    })
  }, [])
  const closeUprevWindow = useCallback(() => setUprevWindow(null), [])
  return { uprevWindow, openUprevWindow, closeUprevWindow }
}
