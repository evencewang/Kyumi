import { IssuePinFoot } from '../../issue-detail/IssuePinFoot'
import type { IssuePinFootPort } from '../../issue-detail/pin-line'
import type { MasterNodeTreeSideCardInteraction } from '../../snapshot-collaboration/side-card-interaction'
import type { MasterNodeTreeIssueProjection } from '../issue-collaboration'
import { issueIsClosed } from '../lib/issue-closed'
import { issuePin } from '../lib/issue-mark'
import type { CanvasPinRemoval } from '../use-canvas-pin-removal'

/**
 * The canvas's pin line (G5b; 21 "Pins", a2 4A), the viewer's pin foot with
 * the canvas's words and verbs: "Pinned on the model", "Pinned on the
 * drawing" or "Pinned on Draft 2 › 3" (R212), with Pin actions holding View
 * pin (the viewer opened at the pin) and Remove pin behind the viewer's
 * in-line confirm (answer 1, Jimmy "5A"); with no pin, "No pin" and Place
 * Pin, which opens the viewer to place one (R325). On a closed or archived
 * Issue, and for a person who cannot write, Place Pin and Remove pin are
 * dead with the reason; View pin stays. Where Place pin is not offered and
 * there is no pin, there is no line.
 */
export function CanvasIssuePinLine({ canWrite, interaction, issue, removal: removing, writeDisabledReason }: {
  canWrite: boolean
  interaction: Pick<MasterNodeTreeSideCardInteraction, 'placePin' | 'removePin'>
  issue: MasterNodeTreeIssueProjection
  /** The removal the Issue view holds, the same on both faces (EF8). */
  removal: CanvasPinRemoval
  writeDisabledReason: string | null
}) {
  const { placePin, removePin } = interaction
  const removal = removing.removal
  const pin = issuePin(issue)
  const pinned = pin !== null && removal.phase !== 'removed'
  // The words the viewer's pin line uses for the same locks.
  const lockReason = !canWrite ? writeDisabledReason ?? 'Issue changes are unavailable.'
    : issue.archived_at ? 'Archived issues cannot change pins.'
      : issueIsClosed(issue) ? 'Reopen this issue before changing its pin.'
        : null
  const viewPin = placePin && pinned
    ? () => { void placePin({ issueId: issue.id, viewOnly: true }) } : undefined
  const port: IssuePinFootPort = {
    pinned,
    lineShown: pinned || Boolean(placePin),
    removal,
    actionDisabledReason: lockReason,
    repinDisabledReason: lockReason,
    ...(viewPin ? { viewPin } : {}),
    // Pin actions only while a row in it is live (EF8): with no View pin, a
    // dead Remove pin would leave the menu with nothing to do.
    ...(removePin && (viewPin || !lockReason) ? {
      requestRemove: () => {
        if (lockReason || removal.phase !== 'idle') return false
        removing.ask()
        return true
      },
    } : {}),
    cancelRemove: removing.cancel,
    confirmRemove: removing.remove,
    retryRemove: removing.remove,
    repin: () => (placePin && !lockReason ? placePin({ issueId: issue.id }) : undefined),
  }
  const pinnedOn = pin?.draftLabel ? `Pinned on ${pin.draftLabel}` : `Pinned on the ${pin?.target ?? 'model'}`
  return <IssuePinFoot port={port} wording={{ pinnedOn, noPin: 'No pin' }} />
}
