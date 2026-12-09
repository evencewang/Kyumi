import './drafts.css'

export type DraftStageFootMessage =
  | { kind: 'moved'; toRevision: number }
  | { kind: 'withdrawn' }
  | { kind: 'sent-back'; to: string }
  | { kind: 'approved'; revision: number }

/**
 * The stage-foot message of a draft (R151; final-surfaces-words §2.4):
 * "This draft now goes to Rev 4." when a draft whose line moved is opened;
 * "Up-rev withdrawn. Every approver is asked again when you send." after the
 * viewer withdraws its ask (20-uprev); "Sent back to Alex C." after the
 * viewer's send back lands, and "Rev 3 approved." after an approve whose
 * window had already gone (20-uprev G4 fix). A new draft lands with no foot:
 * the New draft window named it (03b). A line stays until its draft goes or
 * the node is left, which is the host's.
 */
export function DraftStageFoot({ message }: { message: DraftStageFootMessage }) {
  return (
    <div
      className="k-drafts-foot"
      data-kind={message.kind}
      onPointerDown={(event) => event.stopPropagation()}
      role="status"
    >
      {message.kind === 'moved' ? (
        <span className="k-drafts-foot__text">This draft now goes to Rev {message.toRevision}.</span>
      ) : message.kind === 'sent-back' ? (
        <span className="k-drafts-foot__text">Sent back to {message.to}.</span>
      ) : message.kind === 'approved' ? (
        <span className="k-drafts-foot__text">Rev {message.revision} approved.</span>
      ) : (
        <span className="k-drafts-foot__text">Up-rev withdrawn. Every approver is asked again when you send.</span>
      )}
    </div>
  )
}
