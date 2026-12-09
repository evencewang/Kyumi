import { useSyncExternalStore } from 'react'

import type { CadPinDraft, CadPinDraftSession } from './pin-draft-controller'

const none = () => () => {}

/** The open draft, for the card that shows the New issue form while it lasts (null: the list). */
export function useCadPinDraftSession(draft: CadPinDraft | null): CadPinDraftSession | null {
  return useSyncExternalStore(
    draft ? draft.subscribe : none,
    () => draft?.session() ?? null,
    () => null,
  )
}
