import { useCallback, type Dispatch, type SetStateAction } from 'react'

import {
  pushMasterNodeTreeSideCardLayer,
  selectMasterNodeTreeSideCardRegion,
} from '../side-card/lib/context'
import type { MasterNodeTreeSideCardContext } from '../side-card/types'

/**
 * The issue's door (R55, R171): the side card's Issues region on that issue,
 * the way the region opens one itself. A thread id alone names no node, so
 * the reader selects it and waits for the card to settle there; the door is
 * the plain push. 21 F3 makes this the full door.
 */
export function useWorkspaceIssueDoor(
  setContext: Dispatch<SetStateAction<MasterNodeTreeSideCardContext | null>>,
) {
  return useCallback((threadId: string, face?: 'comments' | 'tasks') => {
    setContext((current) => (current
      ? pushMasterNodeTreeSideCardLayer(
        selectMasterNodeTreeSideCardRegion(current, 'threads'),
        { kind: 'thread-detail', issueId: threadId, focusOrigin: null, ...(face ? { face } : {}) },
      )
      : current))
  }, [setContext])
}
