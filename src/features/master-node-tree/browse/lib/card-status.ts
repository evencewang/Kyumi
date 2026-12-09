/**
 * The card's status slot (the seam of R319): one word for the node the card
 * shows. Blocked wins, then In review, then Sent back (R118, R327):
 * "Blocked · 2" while open Blockers stand on the revision the card's place
 * shows, "In review" while one of the node's drafts waits on its ask
 * (20-uprev G3), "Sent back" while one of them stands sent back. All three
 * come from the tree read.
 */
export type MasterNodeTreeCardStatus =
  | { kind: 'blocked'; count: number; label: string }
  | { kind: 'in-review'; label: 'In review' }
  | { kind: 'sent-back'; label: 'Sent back' }

export function masterNodeTreeCardStatus({
  draftState,
  sentBack = false,
  openBlockerCount,
}: {
  /** In review when one of the node's live drafts waits; open when it has drafts; null with none. */
  draftState: 'open' | 'in_review' | null
  /** One of the node's open drafts carries a sent-back ask (R241, R327). */
  sentBack?: boolean
  /** Open Blockers on the revision the card's place shows. */
  openBlockerCount: number
}): MasterNodeTreeCardStatus | null {
  if (openBlockerCount > 0) return { kind: 'blocked', count: openBlockerCount, label: `Blocked · ${openBlockerCount}` }
  if (draftState === 'in_review') return { kind: 'in-review', label: 'In review' }
  if (sentBack) return { kind: 'sent-back', label: 'Sent back' }
  return null
}
