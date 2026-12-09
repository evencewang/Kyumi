import type { MasterNodeTreeSideCardContext } from '../side-card/types'
import { selectMasterNodeTreeSideCardRegion } from '../side-card/lib/context'

/** A stage Issue takes the side card only when that exact Issue owns it. */
export function relinquishMatchingSideCardIssue(
  current: MasterNodeTreeSideCardContext | null,
  partId: string,
  issueId: string,
): MasterNodeTreeSideCardContext | null {
  if (current?.partId !== partId) return current
  const opened = [...current.layers]
    .reverse()
    .find((layer) => layer.kind === 'thread-detail')
  return opened?.kind === 'thread-detail' && opened.issueId === issueId
    ? selectMasterNodeTreeSideCardRegion(current, 'threads')
    : current
}
