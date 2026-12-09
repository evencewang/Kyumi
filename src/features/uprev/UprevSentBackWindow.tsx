import { useState } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'
import { useDraft } from '@/features/drafts'

import { ASK_GONE_LINE, DRAFT_GONE_LINE, shortName, withDay } from './lib/uprev-words'
import { readGone, type UprevReadStatus } from './lib/read-status'
import { UprevReadState, UprevWindowFrame } from './UprevWindowFrame'
import { useUprevRequest } from './use-uprev-request'

const STEPS = ['Note', 'Upload', 'Approvers', 'Sent back'] as const

export interface UprevSentBackWindowProps {
  projectId: string
  partId: string
  nodeName: string
  partNumber: string | null
  /** The draft whose last ask came back; the Queue's door may name the ask alone. */
  draftId: string | null
  requestId: string | null
  /** Open draft: the host shows the draft with its Issues region. */
  onOpenDraft: (draftId: string) => void
  onClose: () => void
}

/**
 * The Sent back window (tasks.md F3; the spec's "The Sent back window";
 * final-surfaces-words §2.7; R80, R241). The rail's fourth step reads Sent
 * back; the body holds the note as sent and one tile with the approver's
 * sentence and "Blocker · Dana K · Tue". The foot reads Close · Open draft.
 * The head's pair is the draft read's, since an ended ask carries no moved
 * line. While its reads are out the window draws their rows; a refused read
 * reads one line with Retry, and an ask that is gone its sentence.
 */
export function UprevSentBackWindow({
  projectId,
  partId,
  nodeName,
  partNumber,
  draftId,
  requestId,
  onOpenDraft,
  onClose,
}: UprevSentBackWindowProps) {
  // The tile and the tag name the draft and its ask; a Queue row names the
  // ask alone, and the draft is the ask's.
  const [askFromDraft, setAskFromDraft] = useState<string | null>(null)
  const askId = requestId ?? askFromDraft
  const read = useUprevRequest(projectId, partId, askId)
  const ask = read.data?.id === askId ? read.data : undefined
  const shownDraftId = draftId ?? ask?.draftId ?? null
  const draftRead = useDraft(projectId, partId, shownDraftId)
  const pairDraft = draftRead.data?.id === shownDraftId ? draftRead.data : undefined
  if (!askId && pairDraft?.sentBackRequestId) setAskFromDraft(pairDraft.sentBackRequestId)
  const sender = ask?.approvers.find((person) => person.answer === 'sent_back') ?? null
  const readStatus: UprevReadStatus = ask ? 'ready'
    : readGone(read.error) || (!askId && readGone(draftRead.error)) ? 'gone'
      : read.isError || (!askId && draftRead.isError) ? 'error'
        : 'loading'

  return (
    <UprevWindowFrame
      current={3}
      foot={(
        <>
          <KyumiButton onClick={onClose} variant="ghost">Close</KyumiButton>
          <div className="k-mnt-uprev-dialog__footer-actions">
            <KyumiButton
              disabled={!shownDraftId || readStatus !== 'ready'}
              onClick={() => { if (shownDraftId) onOpenDraft(shownDraftId) }}
              variant="primary"
            >
              Open draft
            </KyumiButton>
          </div>
        </>
      )}
      fromRevision={pairDraft?.fromRevision ?? ask?.fromRevision ?? null}
      grow
      nodeName={nodeName}
      onDismiss={onClose}
      partNumber={partNumber}
      steps={STEPS}
      toRevision={pairDraft ? pairDraft.lineMoved?.toRevision ?? pairDraft.toRevision : null}
    >
      {readStatus !== 'ready' ? (
        <UprevReadState
          goneLine={askId ? ASK_GONE_LINE : DRAFT_GONE_LINE}
          onRetry={() => {
            if (askId) void read.refetch()
            void draftRead.refetch()
          }}
          status={readStatus}
        />
      ) : null}
      {ask ? (
        <>
          <div className="k-mnt-uprev-dialog__field">
            <span className="k-mnt-uprev-dialog__label">Revision Update</span>
            <p className="k-uprev-window__text">{ask.note}</p>
          </div>
          {sender?.answerNote ? (
            <div className="k-mnt-uprev-dialog__field">
              <span className="k-mnt-uprev-dialog__label">Sent back</span>
              <div className="k-uprev-window__tile">
                <div className="k-uprev-window__tile-head">
                  <KyumiIcon aria-hidden="true" name="thread" />
                  <span className="k-uprev-window__tile-title">{sender.answerNote}</span>
                  <span aria-hidden="true" className="k-uprev-window__sev" />
                </div>
                <span className="k-uprev-window__tile-meta">
                  {withDay(`Blocker · ${shortName(sender.name)}`, sender.answeredAt ?? ask.closedAt)}
                </span>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </UprevWindowFrame>
  )
}
