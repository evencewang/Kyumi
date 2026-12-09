import { useState } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'

import { uprevFileRows } from './lib/file-rows'
import { readGone, type UprevReadStatus } from './lib/read-status'
import { ASK_GONE_LINE, answerWord, lineMovedLine, readEndedLine, waitingOnLine } from './lib/uprev-words'
import { UprevAnswerField, UprevApprovedBody, UprevDecideTiles, UprevSeverityField, UprevStillOpenChips } from './UprevDecide'
import type { UprevReviewState } from './UprevReviewWindow'
import { UprevNotice, UprevReadState, type UprevFootLine } from './UprevWindowFrame'
import type { UprevRequest } from './uprev-runtime-client'
import { useUprevAnswer, type UprevAnswerLanding } from './use-uprev-answer'
import { useUprevRequest } from './use-uprev-request'

export interface UprevDockedReviewProps {
  projectId: string
  partId: string
  requestId: string
  nodeName: string
  partNumber: string | null
  /** Where the Review window was left when Open in 3D was pressed. */
  initial: UprevReviewState
  /** Every pick and keystroke, so any way out of the viewer brings them back (R152). */
  onState: (state: UprevReviewState) => void
  /** The answer landed: an approve reads Approved here; a send back is the host's to settle. */
  onAnswered: (ask: UprevRequest, landing: UprevAnswerLanding) => void
  onBackToReview: () => void
  /** Approved's Done and View node: the viewer gives way to the node, no window after. */
  onDone: () => void
  /** The ask ended or the answer was refused for good: the viewer gives way, no window after. */
  onClose: () => void
}

/**
 * The review docked in the viewer's side panel (tasks.md F5; the spec's
 * "Open in 3D and the docked review"; R152; the prototype's 6B-a to 6B-c):
 * the pair, "Revision Update" and the note, Still open, "Select below" with
 * the two tiles that only pick, "What has to change?" with Send back, and a
 * foot of Back to review and, mounted only on a pick, the one button reading
 * the picked verb, as the Review window commits. An approve reads Approved: "Rev 3 approved", who it still
 * waits on, the Files rows, foot View node · Done. The answer is the
 * window's hook, so the refusal lines are the same: an ended ask keeps the
 * note and says its sentence in the foot's row with Close only.
 */
export function UprevDockedReview({
  projectId,
  partId,
  requestId,
  nodeName,
  partNumber,
  initial,
  onState,
  onAnswered,
  onBackToReview,
  onDone,
  onClose,
}: UprevDockedReviewProps) {
  const read = useUprevRequest(projectId, partId, requestId)
  const ask = read.data?.id === requestId ? read.data : undefined
  const readStatus: UprevReadStatus = ask ? 'ready'
    : readGone(read.error) ? 'gone'
      : read.isError ? 'error'
        : 'loading'
  const [state, setState] = useState(initial)
  const [fieldFocus, setFieldFocus] = useState(initial.decision === 'sent_back')
  const { answer, running, refusal, answered } = useUprevAnswer(requestId, onAnswered)

  const change = (next: Partial<UprevReviewState>) => {
    const merged = { ...state, ...next }
    setState(merged)
    onState(merged)
  }

  const approved = answered?.decision === 'approved' ? answered.ask : null
  const ended = approved ? null
    : refusal?.kind === 'ended' ? refusal.line
      : ask && ask.state !== 'pending' ? readEndedLine(ask)
        : null
  const closedOnly = ended !== null || refusal?.kind === 'closed' || readStatus === 'gone'
  const live = !running && (state.decision === 'approved'
    || (state.decision === 'sent_back' && state.text.trim().length > 0))
  const footLine: UprevFootLine | null = ended ? { tone: 'quiet', text: ended }
    : refusal && !approved ? { tone: 'error', text: refusal.line }
      : null
  const toRevision = approved ? approved.targetRevisionNumber
    : ask ? ask.lineMoved?.toRevision ?? ask.targetRevisionNumber : null

  const note = ask ? (
    <div className="k-mnt-uprev-dialog__field">
      <span className="k-mnt-uprev-dialog__label">Revision Update</span>
      <p className="k-uprev-window__text">{ask.note}</p>
    </div>
  ) : null

  const body = approved ? (
    <UprevApprovedBody
      files={ask ? uprevFileRows(ask) : []}
      revision={approved.targetRevisionNumber}
      under={note}
      waitingOn={waitingOnLine(approved)}
    />
  ) : readStatus !== 'ready' ? (
    <UprevReadState goneLine={ASK_GONE_LINE} onRetry={() => { void read.refetch() }} status={readStatus} />
  ) : !ask ? null : ended ? note : (
    <>
      {note}
      <UprevStillOpenChips stillOpen={ask.stillOpen} />
      {ask.lineMoved ? <UprevNotice>{lineMovedLine(ask.lineMoved)}</UprevNotice> : null}
      <div className="k-uprev-dock__decide">
        <UprevDecideTiles
          decision={state.decision}
          disabled={running || closedOnly}
          onPick={(decision, via) => {
            change({ step: 1, decision })
            setFieldFocus(via === 'pointer')
          }}
        />
      </div>
      {state.decision === 'sent_back' ? (
        <>
          <UprevAnswerField
            autoFocus={fieldFocus}
            disabled={running || closedOnly}
            onText={(text) => change({ text })}
            text={state.text}
          />
          <UprevSeverityField disabled={running || closedOnly} onPick={(severity) => change({ severity })} value={state.severity ?? null} />
        </>
      ) : null}
    </>
  )

  return (
    <aside aria-label="Review" className="k-mnt-v1-9 k-uprev-dock">
      <header className="k-mnt-uprev-dialog__header k-uprev-dock__head">
        <KyumiIcon aria-hidden="true" className="k-uprev-window__glyph" name="up-rev" />
        <div className="k-mnt-uprev-dialog__identity">
          <h2 className="k-dialog__title">{nodeName}</h2>
          {partNumber ? <p className="k-mnt-uprev-dialog__part-number">{partNumber}</p> : null}
        </div>
        {ask && toRevision !== null ? (
          <span aria-label={`Rev ${ask.fromRevision} to Rev ${toRevision}`} className="k-mnt-uprev-dialog__revision-pair">
            <span>REV {ask.fromRevision}</span>
            <span aria-hidden="true">›</span>
            <strong>REV {toRevision}</strong>
          </span>
        ) : null}
      </header>
      <div className="k-uprev-dock__body">{body}</div>
      {/* The line sits in the foot's row, as the window's does (R337). */}
      <footer className="k-mnt-uprev-dialog__footer k-uprev-dock__foot">
        <div aria-live="polite" className="k-uprev-window__foot-line" data-tone={footLine?.tone}>
          {footLine?.text ?? null}
        </div>
        {approved ? (
          <>
            <KyumiButton onClick={onDone} variant="ghost">View node</KyumiButton>
            <KyumiButton className="k-uprev-dock__verb" onClick={onDone} variant="primary">Done</KyumiButton>
          </>
        ) : closedOnly ? (
          <KyumiButton className="k-uprev-dock__verb" onClick={onClose} variant={ended ? 'secondary' : 'ghost'}>Close</KyumiButton>
        ) : (
          <>
            <KyumiButton onClick={onBackToReview} variant="ghost">
              <KyumiIcon aria-hidden="true" className="k-uprev-dock__back-glyph" name="chevron" />
              Back to review
            </KyumiButton>
            {/* No primary before a pick (R337): the tile mounts the verb it commits. */}
            {state.decision ? (
              <KyumiButton
                aria-busy={running || undefined}
                className="k-uprev-dock__verb"
                disabled={!live}
                onClick={() => {
                  if (live && state.decision) void answer(state.decision, state.text, state.severity)
                }}
                variant="primary"
              >
                {answerWord(state.decision, running)}
              </KyumiButton>
            ) : null}
          </>
        )}
      </footer>
    </aside>
  )
}
