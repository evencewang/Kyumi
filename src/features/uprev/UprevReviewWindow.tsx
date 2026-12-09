import { useRef, useState } from 'react'

import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'
import { useDraft } from '@/features/drafts'
import { initialsFor } from '@/lib/author-utils'

import { askModelFile, uprevFileRows } from './lib/file-rows'
import { readGone, type UprevReadStatus } from './lib/read-status'
import {
  ASK_GONE_LINE,
  DRAFT_GONE_LINE,
  answerWord,
  dayWord,
  lineMovedLine,
  readEndedLine,
  shortName,
  waitingOnLine,
} from './lib/uprev-words'
import { UprevAnswerField, UprevApprovedBody, UprevDecideTiles, UprevSeverityField, UprevStillOpenChips } from './UprevDecide'
import type { IssuePinSeverityWire } from '@/features/_shared'
import {
  UprevNotice,
  UprevPersonRow,
  UprevReadState,
  UprevWindowFrame,
  type UprevFootLine,
} from './UprevWindowFrame'
import type { UprevRequest, UprevRequestRead } from './uprev-runtime-client'
import { useUprevAnswer, type UprevAnswerLanding, type UprevDecision } from './use-uprev-answer'
import { useUprevRequest } from './use-uprev-request'

const STEPS = ['Review', 'Decide'] as const
const OPEN_FAILED = 'Couldn’t open the model. Try again.'
/** A press that lands this soon after Next is the same press, not a commit. */
const ARRIVAL_BEAT_MS = 500

/** Where the approver left the window: the step, the pick and the typed line (R152). */
export interface UprevReviewState {
  step: 0 | 1
  decision: UprevDecision | null
  text: string
  severity?: IssuePinSeverityWire | null
}

export interface UprevReviewWindowProps {
  projectId: string
  partId: string
  nodeName: string
  partNumber: string | null
  /** The ask, when the door knows it (a Queue row, the node's door). */
  requestId: string | null
  /** The draft in review; its read names the waiting ask. */
  draftId: string | null
  /** The state a return from the docked review brings back (R152). */
  initial?: UprevReviewState
  /**
   * Open in 3D (F5): the host docks the review beside the model's viewer and
   * answers whether the viewer opened. Absent, nothing is drawn.
   */
  onOpenIn3D?: (
    state: UprevReviewState,
    model: { fileId: string; fileVersionId: string },
    ask: UprevRequestRead,
  ) => Promise<boolean> | void
  /** The Review step foot's "Withdraw" link: the Pending window, where Withdraw is, for an approver too (R79). */
  onPending?: () => void
  /**
   * The answer landed. An approve moves the window to Approved and the host
   * refreshes the node behind it; a send back, or any answer the window
   * outlived, is the host's to settle and say.
   */
  onAnswered: (ask: UprevRequest, landing: UprevAnswerLanding) => void
  /** View node: the node selected and the window closed. */
  onViewNode: () => void
  onClose: () => void
}

/**
 * The Review window (tasks.md F4; the spec's "Review and Decide" and
 * "Approve, and the last answer releases"; final-surfaces-words §2.7).
 * Review: "Revision Update" and the note, "Request from" with the sender,
 * the Still open chips, the moved line; foot Open in 3D (where a model is to
 * open) · View node · Withdraw · Cancel · Next. Decide: "Select below", the
 * two tiles that only pick, "What has to change?" with Send back, and the
 * foot's one button reading the pick, "Approve" and live before one, where
 * the first press picks Approve and the second commits (R337). An approve
 * moves to Approved: the note, "Rev 3 approved", who it still waits on, the
 * Files rows, foot View node · Done. The guard "Discard what you wrote?" when Send
 * back has text. An ask that ended keeps its read-back and says its one
 * sentence in the foot's row with Close only (the prototype's 6C);
 * `already_answered` and the forbidden answer say their line and leave
 * nothing live but Close; anything else one line with the same button
 * retrying (R83). One height throughout.
 */
export function UprevReviewWindow({
  projectId,
  partId,
  nodeName,
  partNumber,
  requestId,
  draftId,
  initial,
  onOpenIn3D,
  onPending,
  onAnswered,
  onViewNode,
  onClose,
}: UprevReviewWindowProps) {
  const draftRead = useDraft(projectId, partId, requestId ? null : draftId)
  const draft = draftRead.data?.id === draftId ? draftRead.data : undefined
  const [heldId, setHeldId] = useState<string | null>(requestId)
  if (!heldId && draft?.pendingRequestId) setHeldId(draft.pendingRequestId)
  const read = useUprevRequest(projectId, partId, heldId)
  const ask = read.data?.id === heldId ? read.data : undefined
  const readStatus: UprevReadStatus = ask ? 'ready'
    : readGone(read.error) || (!heldId && readGone(draftRead.error)) ? 'gone'
      : read.isError || (!heldId && draftRead.isError) ? 'error'
        : 'loading'

  const [step, setStep] = useState<0 | 1>(initial?.step ?? 0)
  const [decision, setDecision] = useState<UprevDecision | null>(initial?.decision ?? null)
  const [text, setText] = useState(initial?.text ?? '')
  const [severity, setSeverity] = useState<IssuePinSeverityWire | null>(initial?.severity ?? null)
  const [guard, setGuard] = useState<'close' | 'view' | null>(null)
  const [fieldFocus, setFieldFocus] = useState(initial?.decision === 'sent_back')
  const [openFailed, setOpenFailed] = useState(false)
  const arrivedAt = useRef(0)
  const keepEditing = useRef<HTMLButtonElement | null>(null)
  const { answer, running, refusal, answered } = useUprevAnswer(heldId, onAnswered)

  const approved = answered?.decision === 'approved' ? answered.ask : null
  // An ask that ended under the window, or before it opened (not by this
  // window's own approve, which reads Approved).
  const ended = approved ? null
    : refusal?.kind === 'ended' ? refusal.line
      : ask && ask.state !== 'pending' ? readEndedLine(ask)
        : null
  const closedOnly = ended !== null || refusal?.kind === 'closed'
  const dirty = decision === 'sent_back' && text.trim().length > 0
  const live = !running && (decision === 'approved' || (decision === 'sent_back' && text.trim().length > 0))

  const leave = (then: 'close' | 'view') => {
    if (guard) return
    if (running || !dirty || closedOnly || approved) {
      if (then === 'view') onViewNode()
      else onClose()
      return
    }
    setGuard(then)
  }

  const next = () => {
    arrivedAt.current = Date.now()
    setStep(1)
  }

  const commit = () => {
    if (running) return
    // A second press of Next, or Enter held on it, is not a commit.
    if (Date.now() - arrivedAt.current < ARRIVAL_BEAT_MS) return
    // With nothing picked the button reads Approve and the press only picks
    // it (R337); the beat is stamped again so the same gesture, a double
    // press, cannot select and commit at once.
    if (!decision) {
      setDecision('approved')
      arrivedAt.current = Date.now()
      return
    }
    if (!live) return
    void answer(decision, text, severity)
  }

  const sender = ask ? shortName(ask.sentByName) : ''
  const model = ask ? askModelFile(ask) : null
  const toRevision = approved
    ? approved.targetRevisionNumber
    : ask ? ask.lineMoved?.toRevision ?? ask.targetRevisionNumber : null

  const noteField = ask ? (
    <div className="k-mnt-uprev-dialog__field">
      <span className="k-mnt-uprev-dialog__label">Revision Update</span>
      <p className="k-uprev-window__text">{ask.note}</p>
    </div>
  ) : null

  const readBack = ask ? (
    <>
      {noteField}
      <div className="k-mnt-uprev-dialog__field">
        <span className="k-mnt-uprev-dialog__label">Request from</span>
        <UprevPersonRow initials={initialsFor(sender)} meta={dayWord(ask.sentAt)} name={sender} />
      </div>
    </>
  ) : null

  const body = approved ? (
    <>
      {noteField}
      <UprevApprovedBody
        files={ask ? uprevFileRows(ask) : []}
        revision={approved.targetRevisionNumber}
        waitingOn={waitingOnLine(approved)}
      />
    </>
  ) : readStatus !== 'ready' ? (
    <UprevReadState
      goneLine={heldId ? ASK_GONE_LINE : DRAFT_GONE_LINE}
      onRetry={() => {
        if (heldId) void read.refetch()
        else void draftRead.refetch()
      }}
      status={readStatus}
    />
  ) : !ask ? null : ended ? readBack : step === 0 ? (
    <>
      {readBack}
      <UprevStillOpenChips stillOpen={ask.stillOpen} />
      {ask.lineMoved ? <UprevNotice>{lineMovedLine(ask.lineMoved)}</UprevNotice> : null}
    </>
  ) : (
    <>
      <UprevDecideTiles
        decision={decision}
        disabled={running || closedOnly}
        focusOnArrival={decision !== 'sent_back'}
        onPick={(picked, via) => {
          setDecision(picked)
          setFieldFocus(via === 'pointer')
        }}
      />
      {decision === 'sent_back' ? (
        <>
          <UprevAnswerField autoFocus={fieldFocus} disabled={running || closedOnly} onText={setText} text={text} />
          <UprevSeverityField disabled={running || closedOnly} onPick={setSeverity} value={severity} />
        </>
      ) : null}
    </>
  )

  const footLine: UprevFootLine | null = ended ? { tone: 'quiet', text: ended }
    : refusal && !approved ? { tone: 'error', text: refusal.line }
      : openFailed ? { tone: 'error', text: OPEN_FAILED }
        : null

  const openIn3D = async (open: NonNullable<typeof onOpenIn3D>, found: { fileId: string; fileVersionId: string }, read: UprevRequestRead) => {
    setOpenFailed(false)
    // A viewer that did not open leaves the window as it was, with its line.
    if (await open({ step, decision, text, ...(severity ? { severity } : {}) }, found, read) === false) setOpenFailed(true)
  }

  const foot = approved ? (
    <>
      <div className="k-mnt-uprev-dialog__footer-actions">
        <KyumiButton onClick={onViewNode} variant="ghost">View node</KyumiButton>
      </div>
      <div className="k-mnt-uprev-dialog__footer-actions">
        <KyumiButton key="done" onClick={onClose} variant="primary">Done</KyumiButton>
      </div>
    </>
  ) : closedOnly || readStatus !== 'ready' ? (
    <div className="k-mnt-uprev-dialog__footer-actions k-uprev-window__foot-end">
      {/* An ask that ended takes the filled pill; a read that has not landed keeps the ghost. */}
      <KyumiButton onClick={onClose} variant={ended ? 'secondary' : 'ghost'}>Close</KyumiButton>
    </div>
  ) : (
    <>
      <div className="k-mnt-uprev-dialog__footer-actions k-uprev-window__foot-tight">
        {onOpenIn3D && ask && model ? (
          <KyumiButton disabled={running} onClick={() => { void openIn3D(onOpenIn3D, model, ask) }} variant="ghost">
            <KyumiIcon aria-hidden="true" name="view-3d" />
            Open in 3D
          </KyumiButton>
        ) : null}
        <KyumiButton onClick={() => leave('view')} variant="ghost">View node</KyumiButton>
        {step === 0 && onPending ? (
          <button className="k-uprev-window__quiet-link" onClick={onPending} type="button">Withdraw</button>
        ) : null}
      </div>
      <div className="k-mnt-uprev-dialog__footer-actions">
        {step === 0 ? (
          <>
            <KyumiButton onClick={() => leave('close')} variant="ghost">Cancel</KyumiButton>
            <KyumiButton key="next" onClick={next} variant="primary">Next</KyumiButton>
          </>
        ) : (
          <>
            <KyumiButton disabled={running} onClick={() => setStep(0)} variant="ghost">Back</KyumiButton>
            <KyumiButton
              aria-busy={running || undefined}
              disabled={running || (decision !== null && !live)}
              key="commit"
              onClick={commit}
              variant="primary"
            >
              {answerWord(decision, running)}
            </KyumiButton>
          </>
        )}
      </div>
    </>
  )

  return (
    <UprevWindowFrame
      current={approved ? 1 : ended ? 0 : step}
      foot={foot}
      footLine={footLine}
      fromRevision={ask?.fromRevision ?? draft?.fromRevision ?? null}
      nodeName={nodeName}
      onDismiss={() => leave('close')}
      overlays={guard ? (
        <Dialog open onOpenChange={(open) => { if (!open) setGuard(null) }}>
          <KyumiMntDialogContent
            className="k-mnt-compact-dialog k-uprev-guard"
            initialFocus={keepEditing}
            showCloseButton={false}
          >
            <DialogHeader className="k-mnt-compact-dialog__header">
              <DialogTitle className="k-mnt-compact-dialog__title">Discard what you wrote?</DialogTitle>
            </DialogHeader>
            <footer className="k-mnt-compact-dialog__footer">
              <KyumiButton onClick={guard === 'view' ? onViewNode : onClose} variant="ghost">Discard</KyumiButton>
              <KyumiButton
                onClick={() => {
                  // Back to the field the words promise.
                  setGuard(null)
                  setStep(1)
                }}
                ref={keepEditing}
                variant="primary"
              >
                Keep editing
              </KyumiButton>
            </footer>
          </KyumiMntDialogContent>
        </Dialog>
      ) : null}
      partNumber={partNumber}
      steps={approved ? ['Review', 'Approved'] : ended ? ['Review'] : STEPS}
      toRevision={toRevision}
    >
      {body}
    </UprevWindowFrame>
  )
}
