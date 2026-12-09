import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AlertTriangle, Check } from 'lucide-react'

import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import {
  buildPlacementLifecycleOperation,
  placementLifecycleRequestKey,
  type PlacementLifecycleRequest,
} from './lib/placement-lifecycle'
import { lostAnswer, refusalCode } from './lib/structure-refusals'
import type { ManualStructureRemoval } from './manual-reuse-runtime-client'
import type { ManualPartReuseTool } from './use-manual-part-reuse'

export type {
  PlacementLifecycleDestination,
  PlacementLifecycleRequest,
  PlacementLifecycleTarget,
} from './lib/placement-lifecycle'

/** What a completed Remove took: the place, or at its last place the node. */
export interface PlacementRemoved {
  partName: string
  parentName: string
  lastPlace: boolean
}

/** Move and Remove, each one small window on one place. */
export interface PlacementLifecycleDialogProps {
  request: PlacementLifecycleRequest | null
  tool: ManualPartReuseTool
  onClose: () => void
  onRemoveCompleted?: (removed: PlacementRemoved) => void
}

export function PlacementLifecycleDialog(props: PlacementLifecycleDialogProps) {
  if (!props.request) return null
  const requestKey = placementLifecycleRequestKey(props.request)
  if (props.request.kind === 'remove-from-assembly') {
    return <RemovePlacementDialog key={requestKey} {...props} request={props.request} />
  }
  return <MovePlacementDialog key={requestKey} {...props} request={props.request} />
}

const MOVE_FAILED = 'Couldn’t move. Try again.'
const PLACE_MISSING = {
  gone: 'That place is gone.',
  moved: 'That place moved.',
} as const

/**
 * Move (R77, R248): "Move <node> from <parent>", then the master and every
 * component the place can go to, the parent it sits in now reading "here".
 * With nowhere else to go the window says so, with Cancel alone. Move
 * sends one `move` item for this one place, preview then execute, and
 * touches no revision; the row lands under its destination, selected. A
 * refusal keeps the window open with one line and re-reads the tree, and
 * Move tries again (R83). Cancel and Escape stay live while Move is on its way.
 */
function MovePlacementDialog({
  request,
  tool,
  onClose,
}: {
  request: Extract<PlacementLifecycleRequest, { kind: 'move-to-assembly' }>
  tool: ManualPartReuseTool
  onClose: () => void
}) {
  const [chosen, setChosen] = useState<string | null>(null)
  // A pick the fresh read no longer offers (someone moved or removed that
  // parent) is let go, so Move never stays armed on it.
  if (chosen !== null && !request.destinations.some((destination) => destination.partId === chosen)) {
    setChosen(null)
  }
  const [failure, setFailure] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const closed = useRef(false)
  // A retry of the same move on the same place version executes the same
  // command again; anything else previews afresh.
  const preparedPlan = useRef<string | null>(null)
  const busy = sending || tool.isPreviewing || tool.isExecuting
  const changed = chosen !== null && chosen !== request.target.parentPartId
  const elsewhere = request.destinations.some((destination) => (
    destination.partId !== request.target.parentPartId
  ))
  const title = `Move ${request.target.partName} from ${request.target.parentName}`

  const close = () => {
    closed.current = true
    if (busy) tool.abandon()
    else tool.closePrepared()
    onClose()
  }

  const refuse = async () => {
    preparedPlan.current = null
    tool.closePrepared()
    await tool.rereadStructure().catch(() => undefined)
    if (!closed.current) setFailure(MOVE_FAILED)
  }

  const move = async () => {
    if (!changed || chosen === null || busy || request.missing) return
    const built = buildPlacementLifecycleOperation({ request, destinationPartId: chosen })
    if ('error' in built) {
      setFailure(MOVE_FAILED)
      return
    }
    const plan = JSON.stringify([request.target.usageId, request.target.usageRowVersion, chosen])
    setSending(true)
    setFailure(null)
    try {
      const operation = preparedPlan.current === plan && tool.preparedOperation
        ? tool.preparedOperation
        : await tool.prepare(built.input)
      if (closed.current) return
      preparedPlan.current = plan
      if (operation.preview.blockers.length > 0 || operation.preview.missingActions.length > 0) {
        await refuse()
        return
      }
      await tool.executePrepared(operation)
      if (closed.current) return
      tool.closeOperationSummary()
      onClose()
    } catch (error) {
      if (closed.current) return
      if (lostAnswer(error)) setFailure(MOVE_FAILED)
      else await refuse()
    } finally {
      if (!closed.current) setSending(false)
    }
  }

  if (request.missing && !busy) {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close() }}>
        <KyumiMntDialogContent className="k-mnt-compact-dialog k-mnt-move-dialog" showCloseButton={false}>
          <DialogHeader className="k-mnt-compact-dialog__header">
            <DialogTitle className="k-mnt-compact-dialog__title">{title}</DialogTitle>
            <DialogDescription className="k-mnt-compact-dialog__subtitle">
              {PLACE_MISSING[request.missing]}
            </DialogDescription>
          </DialogHeader>
          <footer className="k-mnt-compact-dialog__footer">
            <KyumiButton onClick={close} variant="primary">Close</KyumiButton>
          </footer>
        </KyumiMntDialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <KyumiMntDialogContent className="k-mnt-compact-dialog k-mnt-move-dialog" showCloseButton={false}>
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">{title}</DialogTitle>
          {/* The guidance is drawn as its siblings draw theirs (wave 1 walk
              item 6); with nowhere else to go the body says so, and the
              read line says the same, once. */}
          <DialogDescription className={elsewhere ? 'k-mnt-compact-dialog__subtitle' : 'sr-only'}>
            {elsewhere ? 'Pick where it goes.' : 'No other place for it yet.'}
          </DialogDescription>
        </DialogHeader>

        <div className="k-mnt-compact-dialog__body">
          {elsewhere ? (
            <ul aria-label="Destinations" className="k-mnt-pick-list">
              {request.destinations.map((destination) => {
                const selected = destination.partId === chosen
                // The place's parent now: where it is, not a pick.
                const here = destination.partId === request.target.parentPartId
                const parents = destination.parentNames.join(', ')
                const meta = [destination.partNumber, parents ? `in ${parents}` : null, here ? 'here' : null]
                  .filter(Boolean).join(' · ')
                return (
                  <li className="k-mnt-pick-list__row" data-selected={selected || undefined} key={destination.partId}>
                    <button
                      aria-pressed={selected}
                      className="k-mnt-pick-list__pick"
                      disabled={busy || here}
                      onClick={() => {
                        setChosen(destination.partId)
                        setFailure(null)
                      }}
                      type="button"
                    >
                      <span className="k-mnt-pick-list__name">{destination.name}</span>
                      {meta ? (
                        <span className="k-mnt-pick-list__meta" title={parents || undefined}>{meta}</span>
                      ) : null}
                    </button>
                    <Check aria-hidden="true" className="k-mnt-pick-list__check" data-visible={selected || undefined} />
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="k-mnt-pick-list__empty">No other place for it yet.</p>
          )}
          {failure ? (
            <p className="k-mnt-compact-dialog__error" role="alert">
              <AlertTriangle aria-hidden="true" />
              {failure}
            </p>
          ) : null}
        </div>

        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton onClick={close} variant="ghost">Cancel</KyumiButton>
          {elsewhere ? (
            <KyumiButton disabled={!changed || busy} onClick={() => void move()} variant="primary">
              {busy ? 'Moving…' : 'Move'}
            </KyumiButton>
          ) : null}
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}

const REMOVE_FAILED = 'Couldn’t remove. Try again.'
const COUNTS_CHANGED = 'The counts changed. Look again.'
// One word for this act, everywhere in the dialog (R340).
const CONFIRM_WORD = 'remove'

function counted(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

/** "This removes the node, 1 child, 1 draft and 1 open ask." (R143, R243, R340) */
function removesSentence(removal: ManualStructureRemoval) {
  const parts = [
    'the node',
    removal.childrenDeleted > 0 ? counted(removal.childrenDeleted, 'child', 'children') : null,
    removal.drafts > 0 ? counted(removal.drafts, 'draft', 'drafts') : null,
    removal.openAsks > 0 ? counted(removal.openAsks, 'open ask', 'open asks') : null,
  ].filter((part): part is string => part !== null)
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
  return `This removes ${list}.`
}

/** "1 child stays where it is also used.", or nothing when none stays (R76). */
function keptSentence(removal: ManualStructureRemoval) {
  if (removal.childrenKept === 0) return null
  return removal.childrenKept === 1
    ? '1 child stays where it is also used.'
    : `${removal.childrenKept} children stay where they are also used.`
}

/**
 * Remove (R112, R143, R213, R243): the preview first. At a place that is not
 * the node's last, one confirm, "Remove Axle Block from Drivetrain Assembly?
 * It stays in 2 other places."; at the last place, "Remove Axle Block?" with
 * what goes and what stays, and remove typed to confirm. The remove sends
 * the preview's counts back; counts that moved read "The counts changed.
 * Look again." with Try again, which runs the preview again (R83).
 */
function RemovePlacementDialog({
  request,
  tool,
  onClose,
  onRemoveCompleted,
}: {
  request: Extract<PlacementLifecycleRequest, { kind: 'remove-from-assembly' }>
  tool: ManualPartReuseTool
  onClose: () => void
  onRemoveCompleted?: (removed: PlacementRemoved) => void
}) {
  const [typed, setTyped] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  // After a refusal the counts must be read again before anything is sent.
  const [stalePreview, setStalePreview] = useState(false)
  // The counts last read. A refusal keeps them on screen under its line
  // until Try again reads the new ones.
  const [lastRemoval, setLastRemoval] = useState<ManualStructureRemoval | null>(null)
  const [phase, setPhase] = useState<'checking' | 'removing' | null>(null)
  const closed = useRef(false)
  const opened = useRef(false)
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const fieldRef = useRef<HTMLInputElement | null>(null)
  const fieldId = useId()
  const { partName, parentName, usageId } = request.target
  const operation = tool.preparedOperation
  const removal = operation?.preview.removals.find((entry) => entry.usageId === usageId) ?? null
  const counts = removal ?? (stalePreview ? lastRemoval : null)
  const busy = phase !== null || tool.isPreviewing || tool.isExecuting
  const lastPlace = counts ? counts.isLastPlace : request.otherPlaces === 0
  const confirmed = !lastPlace || typed.trim().toLocaleLowerCase() === CONFIRM_WORD
  const canRemove = Boolean(removal) && confirmed && !busy && !stalePreview
  const kept = counts && lastPlace ? keptSentence(counts) : null
  const showField = Boolean(removal) && lastPlace
  const fieldReady = showField && !busy

  const close = () => {
    closed.current = true
    if (busy) tool.abandon()
    else tool.closePrepared()
    onClose()
  }

  // A refusal re-reads the tree, then asks for the counts again. The counts
  // on screen stay until Try again reads new ones.
  const refuse = async (line: string) => {
    setStalePreview(true)
    tool.closePrepared()
    await tool.rereadStructure().catch(() => undefined)
    if (closed.current) return
    setFailure(line)
  }

  const check = async () => {
    const built = buildPlacementLifecycleOperation({ request, destinationPartId: '' })
    if ('error' in built) {
      setFailure(REMOVE_FAILED)
      setStalePreview(true)
      return
    }
    setPhase('checking')
    try {
      const prepared = await tool.prepare(built.input)
      if (closed.current) return
      if (prepared.preview.blockers.length > 0
        || prepared.preview.missingActions.length > 0
        || !prepared.preview.removals.some((entry) => entry.usageId === usageId)) {
        await refuse(REMOVE_FAILED)
        return
      }
      // New counts take the word afresh.
      setLastRemoval(prepared.preview.removals.find((entry) => entry.usageId === usageId) ?? null)
      setTyped('')
      setFailure(null)
      setStalePreview(false)
    } catch {
      if (!closed.current) await refuse(REMOVE_FAILED)
    } finally {
      if (!closed.current) setPhase(null)
    }
  }

  useEffect(() => {
    if (opened.current || request.missing) return
    opened.current = true
    void check()
  })

  // Focus sits on Cancel while the counts load, then moves to the field once
  // it takes the word. The dialog's first focus lands a frame after it opens,
  // so it names the field when the field is already ready, and the move to
  // the field waits a frame too, landing after it.
  const fieldReadyRef = useRef(false)
  useLayoutEffect(() => {
    fieldReadyRef.current = fieldReady
  })
  useEffect(() => {
    if (!fieldReady) return undefined
    const frame = window.requestAnimationFrame(() => fieldRef.current?.focus())
    return () => window.cancelAnimationFrame(frame)
  }, [fieldReady])

  const remove = async () => {
    if (!canRemove || !operation) return
    setPhase('removing')
    setFailure(null)
    try {
      await tool.executePrepared(operation)
      if (closed.current) return
      tool.closeOperationSummary()
      onRemoveCompleted?.({ partName, parentName, lastPlace })
      onClose()
    } catch (error) {
      if (closed.current) return
      // A lost answer keeps the command: Remove sends it again.
      if (lostAnswer(error)) setFailure(REMOVE_FAILED)
      else await refuse(refusalCode(error) === 'STALE_TARGET' ? COUNTS_CHANGED : REMOVE_FAILED)
    } finally {
      if (!closed.current) setPhase(null)
    }
  }

  if (request.missing && !busy) {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close() }}>
        <KyumiMntDialogContent className="k-mnt-compact-dialog k-mnt-remove-dialog" showCloseButton={false}>
          <DialogHeader className="k-mnt-compact-dialog__header">
            <DialogTitle className="k-mnt-compact-dialog__title">Remove {partName}</DialogTitle>
            <DialogDescription className="k-mnt-compact-dialog__subtitle">
              {PLACE_MISSING[request.missing]}
            </DialogDescription>
          </DialogHeader>
          <footer className="k-mnt-compact-dialog__footer">
            <KyumiButton onClick={close} variant="primary">Close</KyumiButton>
          </footer>
        </KyumiMntDialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <KyumiMntDialogContent
        className="k-mnt-compact-dialog k-mnt-remove-dialog"
        initialFocus={() => (fieldReadyRef.current ? fieldRef.current : cancelRef.current)}
        showCloseButton={false}
        tone="destructive"
      >
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">
            {lastPlace ? `Remove ${partName}?` : `Remove ${partName} from ${parentName}?`}
          </DialogTitle>
          {counts && lastPlace ? (
            <DialogDescription className="k-mnt-remove-dialog__copy">
              {removesSentence(counts)}{kept ? ` ${kept}` : null}
            </DialogDescription>
          ) : counts && request.otherPlaces > 0 ? (
            <DialogDescription className="k-mnt-remove-dialog__copy">
              It stays in {counted(request.otherPlaces, 'other place', 'other places')}.
            </DialogDescription>
          ) : null}
        </DialogHeader>

        <div className="k-mnt-compact-dialog__body">
          {showField ? (
            <div className="k-mnt-uprev-dialog__field">
              <label className="k-mnt-uprev-dialog__label" htmlFor={fieldId}>Type remove to confirm.</label>
              <input
                autoComplete="off"
                className="k-mnt-uprev-dialog__input"
                disabled={busy}
                id={fieldId}
                onChange={(event) => setTyped(event.target.value)}
                ref={fieldRef}
                value={typed}
              />
            </div>
          ) : null}
          {failure ? (
            <p className="k-mnt-compact-dialog__error" role="alert">
              <AlertTriangle aria-hidden="true" />
              {failure}
            </p>
          ) : null}
        </div>

        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton onClick={close} ref={cancelRef} variant="ghost">Cancel</KyumiButton>
          {stalePreview ? (
            <KyumiButton disabled={busy} onClick={() => void check()} variant="primary">
              {phase === 'checking' ? 'Checking…' : 'Try again'}
            </KyumiButton>
          ) : (
            <KyumiButton disabled={!canRemove} onClick={() => void remove()} variant="danger">
              {phase === 'removing' ? 'Removing…' : removal ? 'Remove' : 'Checking…'}
            </KyumiButton>
          )}
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}
