import { useRef, useState } from 'react'

import type { IssuePinRemovalState } from '../issue-detail/pin-line'
import { PIN_REMOVE_FAILED, pinRefusalLine } from '../snapshot-collaboration/lib/pin-words'
import type { MasterNodeTreeSideCardInteraction } from '../snapshot-collaboration/side-card-interaction'

const IDLE: IssuePinRemovalState = { phase: 'idle', refusal: null }

/**
 * The canvas pin line's removal, held by the Issue view rather than by the
 * line, so a face switch keeps it (EF8): asked, out, refused or done. Once
 * done it holds until the Issue has shown no pin and then shows one again (a
 * new pin placed), when it starts over.
 */
export function useCanvasPinRemoval({ hasPin, issueId, removePin }: {
  /** The Issue's projection names a pin now. */
  hasPin: boolean
  issueId: string | null
  removePin: MasterNodeTreeSideCardInteraction['removePin']
}) {
  const [state, setState] = useState<{ removal: IssuePinRemovalState; pinGone: boolean }>(
    { removal: IDLE, pinGone: false })
  // Adjusted while rendering: the read that drops the pin, then the one that
  // brings a new one back.
  if (state.removal.phase === 'removed') {
    if (!hasPin && !state.pinGone) setState({ removal: state.removal, pinGone: true })
    else if (hasPin && state.pinGone) setState({ removal: IDLE, pinGone: false })
  }
  const flight = useRef<Promise<'removed' | 'failed'> | null>(null)
  const set = (removal: IssuePinRemovalState) => { setState({ removal, pinGone: false }) }
  const remove = (): Promise<'removed' | 'failed' | null> => {
    if (!removePin || !issueId) return Promise.resolve(null)
    if (flight.current) return flight.current
    set({ phase: 'saving', refusal: null })
    const out = removePin(issueId).then(
      () => { set({ phase: 'removed', refusal: null }); return 'removed' as const },
      (error: unknown) => {
        set({ phase: 'failed', refusal: pinRefusalLine(error, PIN_REMOVE_FAILED) })
        return 'failed' as const
      },
    ).finally(() => { flight.current = null })
    flight.current = out
    return out
  }
  return {
    removal: state.removal,
    ask: () => { set({ phase: 'confirming', refusal: null }) },
    cancel: () => { set(IDLE) },
    remove,
  }
}

export type CanvasPinRemoval = ReturnType<typeof useCanvasPinRemoval>
