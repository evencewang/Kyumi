import type { MemberRemovalPreview } from '../organization-runtime-client'

/**
 * What a removal takes, in the owner's confirm (20-uprev F9; words §2.3):
 * "2 drafts go, 1 ask is withdrawn, 1 ask is sent back, 3 tasks are
 * scrapped." Each clause drops at zero and spells its noun; with nothing to
 * name it reads "Nothing else goes.", so the answer is never the same
 * picture as the wait for it.
 */
export function memberRemovalLine(preview: MemberRemovalPreview): string {
  const clause = (count: number, noun: string, one: string, many: string) => (
    count > 0 ? `${count} ${noun}${count === 1 ? ` ${one}` : `s ${many}`}` : null
  )
  const clauses = [
    clause(preview.drafts, 'draft', 'goes', 'go'),
    clause(preview.asksWithdrawn, 'ask', 'is withdrawn', 'are withdrawn'),
    clause(preview.asksSentBack, 'ask', 'is sent back', 'are sent back'),
    clause(preview.tasksScrapped, 'task', 'is scrapped', 'are scrapped'),
  ].filter((part): part is string => part !== null)
  return clauses.length > 0 ? `${clauses.join(', ')}.` : 'Nothing else goes.'
}
