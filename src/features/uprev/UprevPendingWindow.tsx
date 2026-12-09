import { useEffect, useRef, useState } from 'react'

import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'
import { useDraft } from '@/features/drafts'
import { initialsFor } from '@/lib/author-utils'

import {
  ASK_GONE_LINE,
  DRAFT_GONE_LINE,
  WITHDRAW_FAILED,
  askEndedLine,
  dayWord,
  lineMovedLine,
  refusalLine,
  shortName,
  withDay,
} from './lib/uprev-words'
import { readGone, type UprevReadStatus } from './lib/read-status'
import {
  UprevFileRow,
  UprevNotice,
  UprevPersonRow,
  UprevReadState,
  UprevWindowFrame,
} from './UprevWindowFrame'
import {
  askEndedDetails,
  newUprevCommandIdentity,
  uprevAnswerLost,
  withdrawUprevRuntime,
  type UprevCommandIdentity,
  type UprevRequest,
  type UprevRequestRead,
} from './uprev-runtime-client'
import { useUprevRequest } from './use-uprev-request'

const STEPS = ['Note', 'Upload', 'Approvers', 'Pending'] as const

export interface UprevPendingWindowProps {
  projectId: string
  partId: string
  nodeName: string
  partNumber: string | null
  /** The draft in review; its read names the waiting ask. */
  draftId: string | null
  /** The ask, when the door knows it (a Queue row). */
  requestId: string | null
  /** The viewer's withdraw landed: the host closes the window and says so on the stage. */
  onWithdrawn: (ask: UprevRequest) => void
  onClose: () => void
}

/** How a read ask ended, for the one sentence (Q3 a). */
function endedLine(ask: UprevRequestRead): string {
  return askEndedLine({
    state: ask.state,
    closedBy: ask.closedBy,
    closedByName: ask.closedByName,
    closedAt: ask.closedAt,
    releasedRevision: ask.state === 'approved' ? ask.targetRevisionNumber : null,
  })
}

/**
 * The Pending window (tasks.md F2; the spec's "The Pending window" and
 * "Withdraw by anyone"; final-surfaces-words §2.7). The rail's fourth step
 * reads Pending; the read-back is one column holding the note as sent, the
 * Blockers raised since an approval under the people who approved,
 * "Uploaded model", the drawing, "Related files (optional)" and the moved
 * line, each file's kind in plain text beside it (R338). The rail's
 * Approvers step opens the people asked, each
 * "waiting" or "approved · Tue"; Pending leads back, and the window keeps
 * one height across the two. The foot reads "Pending approval" beside
 * Withdraw, which anyone in the org may press (R10, R79) and which asks once
 * (R113): the confirm holds its Withdraw while it runs, keeps Cancel live,
 * and keeps its line on a refusal (R83). An ask that ended, under the window
 * or at the withdraw, reads its one sentence with Close. While its reads are
 * out the window draws their rows; a refused read reads one line with Retry.
 */
export function UprevPendingWindow({
  projectId,
  partId,
  nodeName,
  partNumber,
  draftId,
  requestId,
  onWithdrawn,
  onClose,
}: UprevPendingWindowProps) {
  const draftRead = useDraft(projectId, partId, requestId ? null : draftId)
  const draft = draftRead.data?.id === draftId ? draftRead.data : undefined
  // The ask the window opened on: kept once known, so a withdrawal by
  // someone else reads as ended rather than as nothing.
  const [heldId, setHeldId] = useState<string | null>(requestId)
  if (!heldId && draft?.pendingRequestId) setHeldId(draft.pendingRequestId)
  const read = useUprevRequest(projectId, partId, heldId)
  const ask = read.data?.id === heldId ? read.data : undefined
  const readStatus: UprevReadStatus = ask ? 'ready'
    : readGone(read.error) || (!heldId && readGone(draftRead.error)) ? 'gone'
      : read.isError || (!heldId && draftRead.isError) ? 'error'
        : 'loading'
  const goneLine = heldId ? ASK_GONE_LINE : DRAFT_GONE_LINE

  const [view, setView] = useState<'readback' | 'approvers'>('readback')
  const [confirm, setConfirm] = useState<{ line: string | null } | null>(null)
  const [withdrawing, setWithdrawing] = useState(false)
  const [endedAtWithdraw, setEndedAtWithdraw] = useState<string | null>(null)
  const identity = useRef<{ key: string; identity: UprevCommandIdentity } | null>(null)
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  // Cancel stays live while a withdraw runs: a refusal after it was pressed
  // says nothing, since the person chose to leave the ask as it was.
  const confirmOpen = useRef(false)
  useEffect(() => {
    confirmOpen.current = confirm !== null
  }, [confirm])

  // A draft that names no waiting ask: nothing is pending, the window goes.
  const nothingPending = !heldId && draft !== undefined && draft.pendingRequestId === null
  useEffect(() => {
    if (nothingPending) onClose()
  }, [nothingPending, onClose])

  const ended = endedAtWithdraw ?? (ask && ask.state !== 'pending' ? endedLine(ask) : null)

  const withdraw = async () => {
    if (!heldId || withdrawing) return
    const key = `withdraw:${heldId}`
    if (identity.current?.key !== key) identity.current = { key, identity: newUprevCommandIdentity() }
    setWithdrawing(true)
    setConfirm({ line: null })
    try {
      const withdrawn = await withdrawUprevRuntime({ requestId: heldId, identity: identity.current.identity })
      identity.current = null
      onWithdrawn(withdrawn)
    } catch (error) {
      if (!uprevAnswerLost(error)) identity.current = null
      const over = askEndedDetails(error)
      if (over) {
        setConfirm(null)
        setEndedAtWithdraw(askEndedLine(over))
      } else if (confirmOpen.current) setConfirm({ line: refusalLine(error, WITHDRAW_FAILED) })
    } finally {
      setWithdrawing(false)
    }
  }

  const byName = (name: string | null) => shortName(name)
  const model = ask?.files.find((file) => file.slot === 'model') ?? null
  const drawing = ask?.files.find((file) => file.slot === 'drawing') ?? null
  const related = ask?.files
    .filter((file) => file.slot === 'related')
    .sort((left, right) => left.fileName.localeCompare(right.fileName)) ?? []
  const kept = ask ? `kept from Rev ${ask.fromRevision}` : ''
  const approved = ask?.approvers.filter((person) => person.answer === 'approved') ?? []
  const toRevision = ask ? ask.lineMoved?.toRevision ?? ask.targetRevisionNumber : null

  const readback = ask ? (
    <>
      <div className="k-mnt-uprev-dialog__field">
        <span className="k-mnt-uprev-dialog__label">Revision Update</span>
        <p className="k-uprev-window__text">{ask.note}</p>
      </div>
      {ask.raisedSince.length > 0 ? (
        <>
          <div className="k-mnt-uprev-dialog__field">
            <span className="k-mnt-uprev-dialog__label">Approved</span>
            <div className="k-uprev-window__rows">
              {approved.map((person) => {
                const name = byName(person.name)
                return (
                  <UprevPersonRow
                    initials={initialsFor(name)}
                    key={person.userId}
                    meta={dayWord(person.answeredAt)}
                    name={name}
                  />
                )
              })}
            </div>
          </div>
          <div className="k-mnt-uprev-dialog__field">
            <span className="k-mnt-uprev-dialog__label">Raised since</span>
            <div className="k-uprev-window__rows">
              {ask.raisedSince.map((blocker) => (
                <div className="k-uprev-window__tile" key={blocker.threadId}>
                  <div className="k-uprev-window__tile-head">
                    <KyumiIcon aria-hidden="true" name="thread" />
                    <span className="k-uprev-window__tile-title">{blocker.title}</span>
                    <span aria-hidden="true" className="k-uprev-window__sev" />
                  </div>
                  <span className="k-uprev-window__tile-meta">
                    {withDay(`Blocker · ${byName(blocker.authorName)}`, blocker.raisedAt)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}
      {model || ask.keptModel ? (
        <div className="k-mnt-uprev-dialog__field">
          <span className="k-mnt-uprev-dialog__label">Uploaded model</span>
          {model
            ? <UprevFileRow meta="model" name={model.fileName} />
            : <UprevFileRow meta={kept} name={ask.keptModel!.fileName} />}
        </div>
      ) : null}
      {drawing || ask.keptDrawing ? (
        <div className="k-mnt-uprev-dialog__field">
          <span className="k-mnt-uprev-dialog__label">Drawing</span>
          {drawing
            ? <UprevFileRow meta="drawing" name={drawing.fileName} />
            : <UprevFileRow meta={kept} name={ask.keptDrawing!.fileName} />}
        </div>
      ) : null}
      {related.length > 0 ? (
        <div className="k-mnt-uprev-dialog__field">
          <span className="k-mnt-uprev-dialog__label">Related files (optional)</span>
          <div className="k-uprev-window__rows">
            {related.map((file) => <UprevFileRow key={file.id} name={file.fileName} />)}
          </div>
        </div>
      ) : null}
      {ask.lineMoved ? <UprevNotice>{lineMovedLine(ask.lineMoved)}</UprevNotice> : null}
    </>
  ) : null

  const approversView = ask ? (
    <div className="k-mnt-uprev-dialog__field">
      <span className="k-mnt-uprev-dialog__label">Approvers</span>
      <div className="k-uprev-window__rows">
        {ask.approvers.map((person) => {
          const name = byName(person.name)
          return (
            <UprevPersonRow
              initials={initialsFor(name)}
              key={person.userId}
              meta={person.answer === 'approved' ? (
                <span className="k-uprev-window__answered">
                  <KyumiIcon aria-hidden="true" name="check" />
                  {withDay('approved', person.answeredAt)}
                </span>
              ) : 'waiting'}
              name={name}
            />
          )
        })}
      </div>
    </div>
  ) : null

  const body = ended ? (
    <p className="k-uprev-window__ended" role="status">{ended}</p>
  ) : readStatus !== 'ready' ? (
    <UprevReadState
      goneLine={goneLine}
      onRetry={() => {
        if (heldId) void read.refetch()
        else void draftRead.refetch()
      }}
      status={readStatus}
    />
  ) : (
    // Both views share one cell, so the window keeps one height between them.
    <div className="k-uprev-window__views">
      <div aria-hidden={view !== 'readback' || undefined} className="k-uprev-window__view" data-hidden={view !== 'readback' || undefined} inert={view !== 'readback' || undefined}>
        {readback}
      </div>
      <div aria-hidden={view !== 'approvers' || undefined} className="k-uprev-window__view" data-hidden={view !== 'approvers' || undefined} inert={view !== 'approvers' || undefined}>
        {approversView}
      </div>
    </div>
  )

  return (
    <UprevWindowFrame
      current={ended ? 3 : view === 'approvers' ? 2 : 3}
      doors={ended || !ask ? [] : view === 'approvers' ? [3] : [2]}
      foot={ended || readStatus !== 'ready' ? (
        <div className="k-mnt-uprev-dialog__footer-actions k-uprev-window__foot-end">
          <KyumiButton onClick={onClose} variant={ended ? 'secondary' : 'ghost'}>Close</KyumiButton>
        </div>
      ) : (
        <div className="k-mnt-uprev-dialog__footer-actions k-uprev-window__foot-end k-uprev-window__foot-wide">
          <span className="k-uprev-window__status">
            <KyumiIcon aria-hidden="true" name="recent" />
            Pending approval
          </span>
          <KyumiButton onClick={() => setConfirm({ line: null })} variant="ghost">
            Withdraw
          </KyumiButton>
        </div>
      )}
      fromRevision={ask?.fromRevision ?? draft?.fromRevision ?? null}
      grow
      nodeName={nodeName}
      onDismiss={onClose}
      onStep={(index) => setView(index === 2 ? 'approvers' : 'readback')}
      overlays={confirm ? (
        <Dialog open onOpenChange={(next) => { if (!next) setConfirm(null) }}>
          <KyumiMntDialogContent
            className="k-mnt-compact-dialog k-uprev-guard"
            initialFocus={cancelRef}
            showCloseButton={false}
          >
            <DialogHeader className="k-mnt-compact-dialog__header">
              <DialogTitle className="k-mnt-compact-dialog__title">Withdraw this up-rev?</DialogTitle>
              <DialogDescription className="k-mnt-remove-dialog__copy">
                Every approver is asked again when you send.
              </DialogDescription>
            </DialogHeader>
            {confirm.line ? <p className="k-mnt-compact-dialog__error" role="alert">{confirm.line}</p> : null}
            <footer className="k-mnt-compact-dialog__footer">
              <KyumiButton onClick={() => setConfirm(null)} ref={cancelRef} variant="ghost">
                Cancel
              </KyumiButton>
              <KyumiButton disabled={withdrawing} onClick={() => void withdraw()} variant="primary">
                {withdrawing ? 'Withdrawing…' : 'Withdraw'}
              </KyumiButton>
            </footer>
          </KyumiMntDialogContent>
        </Dialog>
      ) : null}
      partNumber={partNumber}
      steps={STEPS}
      toRevision={toRevision}
    >
      {body}
    </UprevWindowFrame>
  )
}
