import { useId, useLayoutEffect, useRef, type Ref } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiMenu, KyumiMenuItem, KyumiMenuTrigger } from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'

import type { ViewerPinMutationController } from '../snapshot-collaboration/use-viewer-pin-mutations'
import { hasPinLine, type IssuePinFootPort } from './pin-line'

/**
 * A pin verb that can be dead with a reason. While dead, its wrapper keeps a
 * keyboard stop, named by the verb and described by the reason, which the
 * caller shows as a line of its own (`reasonId`).
 */
function PinActionButton({
  buttonRef,
  busy,
  children,
  onClick,
  reason,
  reasonId,
}: {
  buttonRef?: Ref<HTMLButtonElement>
  busy: boolean
  children: string
  onClick: () => void
  reason: string | null
  reasonId: string
}) {
  return <span aria-describedby={reason ? reasonId : undefined}
    aria-label={reason ? children : undefined}
    className="mnt-viewer-issue-list__pin-action"
    data-disabled-reason={reason ? true : undefined}
    role={reason ? 'group' : undefined} tabIndex={reason ? 0 : undefined}>
    <button className="k-button k-button--secondary mnt-viewer-issue-list__small" disabled={busy || Boolean(reason)}
      onClick={onClick} ref={buttonRef} type="button">{children}</button>
  </span>
}

/**
 * One row of the Pin actions menu: the verb, the line saying what it keeps,
 * and, while a reason makes it dead, that reason, shown and read as its
 * description. A dead row still takes the keyboard's highlight.
 */
function PinMenuItem({ busy, children, help, onSelect, reason }: {
  busy: boolean
  children: string
  help?: string
  onSelect: () => void
  reason: string | null
}) {
  const labelId = useId()
  const describedId = useId()
  const disabled = busy || Boolean(reason)
  return <KyumiMenuItem
    aria-describedby={reason || help ? describedId : undefined}
    aria-labelledby={labelId}
    className="mnt-viewer-issue-list__pin-item w-full text-left"
    disabled={disabled}
    nativeButton
    onClick={() => { if (!disabled) onSelect() }}
    render={<button type="button" />}
  >
    <span id={labelId}>{children}</span>
    {help ? <span className="mnt-viewer-issue-list__pin-item-help" id={reason ? undefined : describedId}>{help}</span> : null}
    {reason ? <span className="mnt-viewer-issue-list__pin-action-reason" id={describedId}>{reason}</span> : null}
  </KyumiMenuItem>
}

/** The pin mark the list tiles draw, before the pin line's words. */
function PinGlyph() {
  return <svg aria-hidden="true" className="mnt-viewer-issue-list__pin-glyph" fill="currentColor" focusable="false"
    viewBox="0 0 16 16">
    <path fillRule="evenodd" d="M8 1.4a4.3 4.3 0 0 0-4.3 4.3c0 3.1 4.3 8.9 4.3 8.9s4.3-5.8 4.3-8.9A4.3 4.3 0 0 0 8 1.4zm0 2.5a1.85 1.85 0 1 1 0 3.7 1.85 1.85 0 0 1 0-3.7z" />
  </svg>
}

/** The pin line's words: where the pin is, and what an Issue with none reads. */
export interface IssuePinFootWording {
  /** "Pinned on this model" in the viewer; "Pinned on the model" or "Pinned on Draft 2 › 3" on the canvas. */
  pinnedOn: string
  /** "No pin on this file" in the viewer; "No pin" on the canvas. */
  noPin: string
}

/**
 * The viewer's pin line: the shared pin foot over the viewer's pin
 * controller, in the viewer's words.
 */
export function ViewerIssuePinFoot({ controller, surface }: {
  controller: ViewerPinMutationController
  surface: 'model' | 'drawing'
}) {
  return <IssuePinFoot port={controller}
    wording={{ pinnedOn: `Pinned on this ${surface}`, noPin: 'No pin on this file' }} />
}

/**
 * The pin's line at the top of the foot, under a hairline, on both cards
 * (while the model on show waits for its index, the wait's sentence alone):
 * where the pin is, with Pin actions opening upward (the viewer's Move
 * marker and Move anchor, the canvas's View pin, and Remove pin behind its
 * in-line confirm); or, with no pin (just removed, or none yet where the
 * card offers Place Pin), the "no pin" words with Place Pin and its dead
 * reason. An Issue with no line here draws none. The movement, the remove
 * confirm and the removal's refusal and Retry sit just above the line. The
 * focus moves are unchanged: Cancel on the confirm, Retry after a refusal,
 * Place Pin once removed, and back to Pin actions after Cancel.
 */
export function IssuePinFoot({ port: controller, wording }: {
  port: IssuePinFootPort
  wording: IssuePinFootWording
}) {
  const movement = controller.movement ?? null
  const removal = controller.removal
  const previousRemovalPhase = useRef(removal.phase)
  const removeTriggerRef = useRef<HTMLButtonElement>(null)
  const cancelRemoveRef = useRef<HTMLButtonElement>(null)
  const retryRemoveRef = useRef<HTMLButtonElement>(null)
  const repinRef = useRef<HTMLButtonElement>(null)
  const repinReasonId = useId()
  // Remove pin closes the menu onto the confirm's Cancel, not back onto the
  // menu's button: the confirm takes the focus it asks for.
  const removeChosen = useRef(false)
  const busy = movement?.phase === 'saving' || movement?.phase === 'unresolved'
    || removal.phase === 'saving' || removal.phase === 'unresolved'
  const hasPinIntent = Boolean(movement) || removal.phase !== 'idle'
  useLayoutEffect(() => {
    const previous = previousRemovalPhase.current
    previousRemovalPhase.current = removal.phase
    if (previous === removal.phase) return
    if (removal.phase === 'confirming') cancelRemoveRef.current?.focus()
    else if (removal.phase === 'failed' || removal.phase === 'unresolved') retryRemoveRef.current?.focus()
    else if (removal.phase === 'removed') repinRef.current?.focus()
  }, [removal.phase])
  const cancelRemove = () => {
    controller.cancelRemove()
    queueMicrotask(() => removeTriggerRef.current?.focus())
  }
  const completeRemove = async (
    run: () => Promise<'removed' | 'failed' | 'unresolved' | null>,
  ) => {
    if (await run() === 'removed') toast.success('Pin removed. Issue kept.')
  }
  const justRemoved = removal.phase === 'removed'
  // No pin: just removed, or none yet where the card offers Place Pin.
  const removed = justRemoved || !controller.pinned
  if (!hasPinLine(controller)) return null
  // The model on show waits for its index (show-cad-indexing-progress design Decision 4): the engine's sentence for the
  // pin, in the line's place, with no Pin actions, no Place Pin and no other row until the index is attached.
  if (controller.waitingReason) {
    return <div className="mnt-viewer-issue-list__pin-foot">
      <div className="mnt-viewer-issue-list__pin-bar">
        <p className="mnt-viewer-issue-list__pin-where" data-pin-waits=""><PinGlyph />{controller.waitingReason}</p>
      </div>
    </div>
  }
  // A pin off this file on a 3D screen (5.2b; 49 8A, PK21 A): where it sits, View pin when that view opens here, and
  // nothing else (no Place Pin: one pin per Issue). On an older revision's model (5.11b; 39 P4A, pins board 3) the one
  // button is "Open rev N", the revision trip, dead with its reason while it cannot go.
  const elsewhere = controller.elsewhere
  if (elsewhere && !justRemoved) {
    const viewPin = elsewhere.viewPin
    const open = elsewhere.open
    return <div className="mnt-viewer-issue-list__pin-foot">
      <div className="mnt-viewer-issue-list__pin-bar">
        <p className="mnt-viewer-issue-list__pin-where"><PinGlyph />{elsewhere.pinnedOn}</p>
        {open ? <PinActionButton busy={false} onClick={open.run} reason={open.disabledReason}
          reasonId={repinReasonId}>{open.label}</PinActionButton> : viewPin ? <KyumiMenu>
          <KyumiMenuTrigger
            className="k-button k-button--secondary mnt-viewer-issue-list__menu-button mnt-viewer-issue-list__small"
            type="button">
            Pin actions
            <KyumiIcon className="mnt-viewer-issue-list__caret mnt-viewer-issue-list__caret--up" name="chevron" />
          </KyumiMenuTrigger>
          <KyumiMntMenuContent align="end" aria-label="Pin actions" side="top">
            <PinMenuItem busy={false} onSelect={viewPin} reason={null}>View pin</PinMenuItem>
          </KyumiMntMenuContent>
        </KyumiMenu> : null}
      </div>
      {open?.disabledReason ? <p className="mnt-viewer-issue-list__pin-action-reason" id={repinReasonId}>
        {open.disabledReason}
      </p> : null}
    </div>
  }
  // A file that takes no pin for this Issue offers no Place Pin (PK21 A; 5.11b review fix 1).
  const placeOffered = controller.placeOffered !== false
  const repinReason = removed && placeOffered ? controller.repinDisabledReason : null
  // Pin actions only while the card offers a row in it.
  const labActions = controller.labActions ?? null
  const offersRows = labActions
    ? labActions.canMove
    : Boolean(controller.viewPin || controller.startMovement || controller.requestRemove)
  const status = removed || (!movement && removal.phase === 'idle') ? null
    : <div className="mnt-viewer-issue-list__pin-actions">
      {movement ? <div aria-label={`${movement.kind === 'marker' ? 'Marker' : 'Anchor'} movement`}
        className="mnt-viewer-issue-list__pin-line">
        {movement.phase === 'ready' ? <p role="status">{movement.kind === 'marker'
          ? 'Drag the marker to save its shared position.'
          : 'Choose a new point on this file.'}</p> : null}
        {movement.phase === 'saving' ? <p role="status">Saving pin…</p> : null}
        {movement.refusal ? <p role="alert">{movement.refusal}</p> : null}
        {movement.phase === 'failed' || movement.phase === 'unresolved'
          ? <button className="k-button k-button--secondary" disabled={busy && movement.phase !== 'unresolved'}
            onClick={() => { void controller.retryMovement?.() }} type="button">Retry</button> : null}
        {movement.phase === 'ready' || movement.phase === 'failed'
          ? <button className="k-button k-button--ghost" onClick={() => controller.cancelMovement?.()}
            type="button">Stop moving</button> : null}
      </div> : null}
      {removal.phase === 'confirming' ? <div aria-label="Remove this pin?"
        className="mnt-viewer-issue-list__confirm" role="alertdialog">
        <h4>Remove this pin?</h4>
        <p>The saved location will be removed. The issue, replies, tasks and severity will stay.</p>
        <div className="mnt-viewer-issue-list__confirm-verbs">
          <button className="k-button k-button--ghost" onClick={cancelRemove} ref={cancelRemoveRef}
            type="button">Cancel</button>
          <button className="k-button k-button--danger"
            onClick={() => { void completeRemove(controller.confirmRemove) }} type="button">Remove pin</button>
        </div>
      </div> : null}
      {removal.phase === 'saving' ? <p role="status">Removing pin…</p> : null}
      {removal.phase === 'failed' || removal.phase === 'unresolved' ? <div
        className="mnt-viewer-issue-list__pin-line" role="alert">
        <p>{removal.refusal ?? 'Couldn’t remove the pin. Try again.'}</p>
        <button className="k-button k-button--secondary" onClick={() => { void completeRemove(controller.retryRemove) }}
          ref={retryRemoveRef} type="button">Retry</button>
        {removal.phase === 'failed'
          ? <button className="k-button k-button--ghost" onClick={cancelRemove} type="button">Cancel</button> : null}
      </div> : null}
    </div>
  return <div className="mnt-viewer-issue-list__pin-foot">
    {status}
    <div className="mnt-viewer-issue-list__pin-bar">
      {removed ? <p className="mnt-viewer-issue-list__pin-where" role={justRemoved ? 'status' : undefined}>
        <PinGlyph />{wording.noPin}
      </p> : <p className="mnt-viewer-issue-list__pin-where">
        <PinGlyph />{wording.pinnedOn}
      </p>}
      {removed ? !placeOffered ? null : <PinActionButton busy={false} buttonRef={repinRef}
        onClick={() => { void controller.repin() }} reason={repinReason}
        reasonId={repinReasonId}>Place Pin</PinActionButton> : !offersRows ? null : <KyumiMenu>
        <KyumiMenuTrigger
          className="k-button k-button--secondary mnt-viewer-issue-list__menu-button mnt-viewer-issue-list__small"
          ref={removeTriggerRef} type="button">
          Pin actions
          <KyumiIcon className="mnt-viewer-issue-list__caret mnt-viewer-issue-list__caret--up" name="chevron" />
        </KyumiMenuTrigger>
        {/* The menu opens upward from its trigger's end, so it stays inside
            the sidecard rather than running past the foot or the window. */}
        <KyumiMntMenuContent align="end" aria-label="Pin actions" finalFocus={() => {
          if (!removeChosen.current) return true
          removeChosen.current = false
          return cancelRemoveRef.current ?? false
        }} side="top">
          {/* The lab viewer's own two actions on 3D (D7, 2.37): the words are the lab's own menu C rows. */}
          {labActions ? <>
            <PinMenuItem busy={false} onSelect={() => labActions.startMove()} reason={null}>Move spot</PinMenuItem>
            <PinMenuItem busy={labActions.headAtRest} onSelect={() => labActions.resetHead()}
              reason={null}>Reset head</PinMenuItem>
          </> : null}
          {!labActions && controller.viewPin ? <PinMenuItem busy={hasPinIntent} onSelect={() => controller.viewPin?.()}
            reason={null}>View pin</PinMenuItem> : null}
          {!labActions && controller.startMovement ? <>
            <PinMenuItem busy={hasPinIntent} help="Move the icon; keep the surface point."
              onSelect={() => controller.startMovement?.('marker')}
              reason={controller.actionDisabledReason}>Move marker</PinMenuItem>
            <PinMenuItem busy={hasPinIntent} help="Choose a new point on this file."
              onSelect={() => controller.startMovement?.('anchor')}
              reason={controller.actionDisabledReason}>Move anchor</PinMenuItem>
          </> : null}
          {!labActions && controller.requestRemove ? <PinMenuItem busy={hasPinIntent} help="Keep the issue, replies and tasks."
            onSelect={() => { removeChosen.current = true; controller.requestRemove?.() }}
            reason={controller.actionDisabledReason}>Remove pin</PinMenuItem> : null}
        </KyumiMntMenuContent>
      </KyumiMenu>}
    </div>
    {repinReason ? <p className="mnt-viewer-issue-list__pin-action-reason" id={repinReasonId}>{repinReason}</p> : null}
  </div>
}
