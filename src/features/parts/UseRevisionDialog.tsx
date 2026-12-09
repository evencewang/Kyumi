import { useRef, useState } from 'react'
import { AlertTriangle, Check } from 'lucide-react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import type { RevisionChoice } from './lib/existing-component-rows'
import { lostAnswer, refusalCode } from './lib/structure-refusals'
import type { ManualPartReuseTool } from './use-manual-part-reuse'

const PIN_FAILED = 'Couldn’t change the revision. Try again.'
const PLACE_GONE = 'That place is gone.'
/** The §6 refusals a pin can meet, in their words; any other reads PIN_FAILED. */
const PIN_REFUSALS: Readonly<Record<string, string>> = {
  PIN_NOT_A_RELEASE: 'A place can show only a released revision of its node.',
}

/** One place's pin, as the rail row's or the node menu's "Use revision…" opens it. */
export interface UseRevisionRequest {
  partName: string
  parentName: string
  usageId: string
  usageRowVersion: number
  /** The root-to-place usage path the place was opened from. */
  occurrencePath: readonly string[]
  /** The revision the place is pinned to; null follows the latest. */
  pinnedReleaseNodeId: string | null
  /** Newest first. */
  revisions: readonly RevisionChoice[]
  /** The latest tree read no longer holds the place. */
  gone: boolean
}

/**
 * "Use revision…" (R252, R253): Latest, then each released revision of the
 * node, with the place's own choice marked; Use sends the place's `pin`
 * through the operations protocol, preview then execute. The parent gets no
 * signal (R251). A refusal keeps the window open with one line and re-reads
 * the tree, so Use tries again from the place as it stands (R83); a place
 * that went reads "That place is gone." with Close. Cancel and Escape stay
 * live while Use is on its way.
 */
export function UseRevisionDialog({
  request,
  tool,
  onClose,
}: {
  request: UseRevisionRequest
  tool: ManualPartReuseTool
  onClose: () => void
}) {
  const [chosen, setChosen] = useState<string | null>(request.pinnedReleaseNodeId)
  const [failure, setFailure] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const closed = useRef(false)
  // A retry of the same pin on the same place version executes the same
  // command again; anything else previews afresh.
  const preparedPlan = useRef<string | null>(null)
  const busy = sending || tool.isPreviewing || tool.isExecuting
  const changed = chosen !== request.pinnedReleaseNodeId

  const close = () => {
    closed.current = true
    if (busy) tool.abandon()
    else tool.closePrepared()
    onClose()
  }

  // The refusal's line, once the tree is read again: the next Use previews
  // the place's version as it stands.
  const refuse = async (code: string | null) => {
    preparedPlan.current = null
    tool.closePrepared()
    await tool.rereadStructure().catch(() => undefined)
    if (closed.current) return
    if (code === 'ALREADY_THERE') {
      // The place already shows that revision: nothing is left to do.
      onClose()
      return
    }
    setFailure(code && PIN_REFUSALS[code] ? PIN_REFUSALS[code] : PIN_FAILED)
  }

  const use = async () => {
    if (!changed || busy || request.gone) return
    const plan = JSON.stringify([request.usageId, request.usageRowVersion, chosen])
    setSending(true)
    setFailure(null)
    try {
      const operation = preparedPlan.current === plan && tool.preparedOperation
        ? tool.preparedOperation
        : await tool.prepare({
            title: `Use revision of ${request.partName}`,
            items: [{
              kind: 'pin',
              usageId: request.usageId,
              expectedRowVersion: request.usageRowVersion,
              pinnedReleaseNodeId: chosen,
            }],
            occurrenceContext: [...request.occurrencePath],
          })
      if (closed.current) return
      preparedPlan.current = plan
      const blocker = operation.preview.blockers[0]?.code ?? null
      if (blocker || operation.preview.missingActions.length > 0) {
        await refuse(blocker?.toLocaleUpperCase() ?? null)
        return
      }
      await tool.executePrepared(operation)
      if (closed.current) return
      tool.closeOperationSummary()
      onClose()
    } catch (error) {
      if (closed.current) return
      if (lostAnswer(error)) setFailure(PIN_FAILED)
      else await refuse(refusalCode(error))
    } finally {
      if (!closed.current) setSending(false)
    }
  }

  if (request.gone) {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close() }}>
        <KyumiMntDialogContent className="k-mnt-compact-dialog" showCloseButton={false}>
          <DialogHeader className="k-mnt-compact-dialog__header">
            <DialogTitle className="k-mnt-compact-dialog__title">Use revision</DialogTitle>
            <DialogDescription className="k-mnt-compact-dialog__subtitle">{PLACE_GONE}</DialogDescription>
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
      <KyumiMntDialogContent className="k-mnt-compact-dialog" showCloseButton={false}>
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">Use revision</DialogTitle>
          <DialogDescription className="k-mnt-compact-dialog__subtitle">
            {request.partName} in {request.parentName}
          </DialogDescription>
        </DialogHeader>

        <div className="k-mnt-compact-dialog__body">
          <ul aria-label="Revisions" className="k-mnt-pick-list">
            {[{ releaseNodeId: null, label: 'Latest' }, ...request.revisions].map((choice) => {
              const selected = choice.releaseNodeId === chosen
              return (
                <li className="k-mnt-pick-list__row" data-selected={selected || undefined} key={choice.releaseNodeId ?? 'latest'}>
                  <button
                    aria-pressed={selected}
                    className="k-mnt-pick-list__pick"
                    disabled={busy}
                    onClick={() => {
                      setChosen(choice.releaseNodeId)
                      setFailure(null)
                    }}
                    type="button"
                  >
                    <span className="k-mnt-pick-list__name">{choice.label}</span>
                  </button>
                  <Check aria-hidden="true" className="k-mnt-pick-list__check" data-visible={selected || undefined} />
                </li>
              )
            })}
          </ul>
          {failure ? (
            <p className="k-mnt-compact-dialog__error" role="alert">
              <AlertTriangle aria-hidden="true" />
              {failure}
            </p>
          ) : null}
        </div>

        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton onClick={close} variant="ghost">Cancel</KyumiButton>
          <KyumiButton disabled={!changed || busy} onClick={() => void use()} variant="primary">
            {busy ? 'Using…' : 'Use'}
          </KyumiButton>
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}
