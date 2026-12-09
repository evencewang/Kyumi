import { getProjectPermissionReason, issueCloseRefusal } from '@/features/_shared'

/**
 * The issue view's one refusal table (contract §6): close, reopen, archive,
 * restore, delete and the comment post all read their line here, so the same
 * code never reads two ways. The served sentence shows for a code this app
 * does not word; an unknown failure reads the view's retry line, and only
 * that one offers a second press as a fresh try (principle 13).
 *
 * The lines are §6's own words, not the served message, which may drift.
 * Where §6 gives one sentence per code, it is here; where it gives variants
 * only the server can tell apart, the served sentence is taken when it is one
 * of the §6 ones and the code's default stands otherwise (G5 fix 11).
 */
const LINES: Record<string, string> = {
  PROJECT_ARCHIVED: 'Restore this archived project before making changes.',
  PROJECT_READ_FORBIDDEN: 'You do not have permission to view this project.',
  THREADS_READ_FORBIDDEN: 'You do not have permission to view project comments.',
  THREADS_COMMENT_FORBIDDEN: getProjectPermissionReason('threads.comment'),
  THREADS_WRITE_FORBIDDEN: "You do not have permission to create or edit issues or markup.",
  collaboration_unavailable: 'Collaboration is temporarily unavailable.',
  comment_delete_forbidden: 'Only its author can delete this comment.',
  comment_edit_forbidden: 'Only its author can edit this comment.',
  issue_closed: 'This issue is closed. Reopen it to work its tasks.',
  outcome_required: 'Say how this issue ended to close it.',
  thread_action_forbidden: 'You do not have permission for this collaboration action.',
  thread_archived: 'This issue is archived and cannot be changed until it is restored.',
  thread_conflict: 'The issue is being updated. Please try again.',
  thread_stale: 'This issue changed. Refresh and try again.',
}

/**
 * A replay whose first answer could not be rebuilt (contract §6): there is no
 * user line for the four of them, so they read "Try again.".
 */
const TRY_AGAIN = 'Try again.'
const TRY_AGAIN_CODES = new Set([
  'markup_not_reconciled',
  'message_not_reconciled',
  'task_not_reconciled',
  'thread_not_reconciled',
])

/**
 * `idempotency_conflict` (409) is the store's own business, never the
 * person's: §6 says the front end words it as a generic retry, so the verb's
 * own retry line is the line.
 */
const RETRY_CODES = new Set(['idempotency_conflict'])

/**
 * `carry_not_allowed` (409) says which of the two rules the mark broke, a
 * closed Issue or one on no released revision. Only the server knows which,
 * so the served sentence is the line when it is one of these two.
 */
const CARRY_LINES = [
  'Only an open issue carries forward.',
  'Only an issue on a released revision carries forward.',
] as const

/**
 * `task_not_open` (409) names the state the task is in and the verb that was
 * pressed. The verb is known here; the state is the server's, read from
 * `details.state` or from the served sentence, and the verb's own sentence
 * stands when neither says.
 */
const TASK_STATES = ['completed', 'scrapped'] as const
const TASK_NOT_OPEN_WORDS: Partial<Record<MasterNodeTreeIssueRefusalVerb, string>> = {
  'complete-task': 'complete',
  'scrap-task': 'scrap',
  task: 'change',
}
const TASK_ALREADY_OPEN = 'This task is already open.'
function taskNotOpenLine(
  verb: MasterNodeTreeIssueRefusalVerb,
  error: unknown,
): string | null {
  if (verb === 'reopen-task') return TASK_ALREADY_OPEN
  const word = TASK_NOT_OPEN_WORDS[verb]
  if (!word) return null
  const served = servedMessage(error)
  const state = TASK_STATES.find((known) => (
    detailString(error, 'state') === known
    || served === `This task is ${known}. Reopen it to ${word} it.`
  )) ?? 'completed'
  return `This task is ${state}. Reopen it to ${word} it.`
}

/**
 * The `validation_error` (422) sentences of this family, as §6 writes them.
 * One code carries them all and only the server knows which it means, so the
 * served sentence is the line whenever it is one of these.
 */
const VALIDATION_LINES: readonly string[] = [
  'Mention people in the org.',
  'Mentions need an issue on a revision.',
  "A task's owner must be in the org.",
  'Only an issue on a revision takes tasks.',
  'A Verify task completes with its result.',
  'Name the conditions of the pass.',
  'A Verify task has no finding.',
  'Only a Verify task completes with a result.',
  'Only an Investigate task has a finding.',
  "This task's owner has left the org. Pick a new owner to reopen it.",
  'Only a comment can be edited.',
]

/** The two apostrophes read as one, so a served line matches either way. */
const plainApostrophes = (line: string) => line.replace(/’/g, "'")

/**
 * The verbs a refused issue command can be carrying. The unknown-failure line
 * names the one that was pressed, so a failed delete never says "resolve", a
 * word the rebuild retired.
 */
export type MasterNodeTreeIssueRefusalVerb =
  | 'raise'
  | 'severity'
  | 'carry'
  | 'follow'
  | 'close'
  | 'reopen'
  | 'archive'
  | 'restore'
  | 'delete'
  | 'comment'
  | 'edit'
  | 'delete-comment'
  | 'task'
  | 'complete-task'
  | 'scrap-task'
  | 'reopen-task'

/** The four verbs a task command carries; they read their own §6 lines. */
const TASK_VERBS = new Set<MasterNodeTreeIssueRefusalVerb>([
  'task',
  'complete-task',
  'scrap-task',
  'reopen-task',
])

/**
 * The task family's own ruled codes (contract §6). `thread_archived` and
 * `issue_closed` both say what a task command may do next, which is not what
 * the same codes say to a comment; `task_not_open` and the 422 lines are
 * served whole, so they fall through to the served message.
 */
const TASK_LINES: Record<string, string> = {
  thread_archived: 'This issue is archived. Restore it to work its tasks.',
}

/**
 * The one sentence a raise on a draft reads, in the composer's line and in
 * the toast the region's verbs answer with (R110, R211, R248). The number is
 * the draft's from-revision, the revision the issue belongs on (principle 5).
 */
export function raiseOnRevisionLine(revisionNumber: number): string {
  return `Raise it on Rev ${revisionNumber}.`
}

/**
 * The `raise_on_revision` refusal's own number, from `details.from_revision`
 * (contract §6). Absent or unreadable, the served sentence stands.
 */
function raiseRefusedRevision(error: unknown): number | null {
  const details = typeof error === 'object' && error !== null
    ? (error as { details?: unknown }).details
    : null
  if (!details || typeof details !== 'object') return null
  const from = (details as { from_revision?: unknown }).from_revision
  return typeof from === 'number' && Number.isFinite(from) ? from : null
}

/** One string key of a refusal's `details`, when it carries one. */
function detailString(error: unknown, key: string): string | null {
  const details = typeof error === 'object' && error !== null
    ? (error as { details?: unknown }).details
    : null
  if (!details || typeof details !== 'object') return null
  const value = (details as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : null
}

/**
 * True when a reopen was refused because the task's owner has left the org:
 * the 422 names `owner_id` in its details, and the view asks for a new owner
 * before sending it again (R172, contract §4.5).
 */
export function taskRefusalNeedsOwner(error: unknown): boolean {
  if (codeOf(error) !== 'validation_error') return false
  const details = typeof error === 'object' && error !== null
    ? (error as { details?: unknown }).details
    : null
  return Boolean(details && typeof details === 'object' && 'owner_id' in details)
}

/**
 * The retry lines, one per verb (R83's form). One is spoken only when nothing
 * else is known: no code, a network drop, or a command whose outcome the
 * transport could not settle.
 */
const RETRY_LINES: Record<MasterNodeTreeIssueRefusalVerb, string> = {
  archive: 'Couldn’t archive this issue. Try again.',
  raise: 'Couldn’t post the issue. Try again.',
  severity: 'Couldn’t save severity. Try again.',
  carry: 'Couldn’t mark this issue. Try again.',
  follow: 'Couldn’t change whether you follow this issue. Try again.',
  close: 'Couldn’t close this issue. Try again.',
  comment: 'Couldn’t post the comment. Try again.',
  delete: 'Couldn’t delete this issue. Try again.',
  'delete-comment': 'Couldn’t delete the comment. Try again.',
  edit: 'Couldn’t save the comment. Try again.',
  reopen: 'Couldn’t reopen this issue. Try again.',
  'reopen-task': 'Couldn’t reopen the task. Try again.',
  restore: 'Couldn’t restore this issue. Try again.',
  'scrap-task': 'Couldn’t scrap the task. Try again.',
  task: 'Couldn’t save the task. Try again.',
  'complete-task': 'Couldn’t complete the task. Try again.',
}

function codeOf(error: unknown): string | null {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : null
  return typeof code === 'string' && code ? code : null
}

function servedMessage(error: unknown): string | null {
  const message = error instanceof Error ? error.message.trim() : null
  return message ? message : null
}

/** True when the refusal was a version clash: the view refetches before the next press. */
export function issueRefusalIsStale(error: unknown): boolean {
  return codeOf(error) === 'thread_stale'
}

/**
 * True when the Issue is already gone: another person's delete beat this
 * one, which reads as done rather than as a refusal (contract §6).
 */
export function issueRefusalIsGone(error: unknown): boolean {
  return codeOf(error) === 'resource_not_found'
}

/**
 * The one line a refused issue command shows, wherever it is shown. The ruled
 * codes read the same for every verb; only the unknown failure names the verb
 * that was pressed.
 */
export function issueRefusalLine(
  error: unknown,
  verb: MasterNodeTreeIssueRefusalVerb,
): string {
  const retry = RETRY_LINES[verb]
  const outcome = issueCloseRefusal(error)
  if (outcome) return outcome
  const code = codeOf(error)
  if (!code) return retry
  // A raise the stage moved under: the composer says the same words the
  // region's verbs say, built from the refusal's own number (21-issues-tasks
  // F13, contract §6).
  if (code === 'raise_on_revision') {
    const from = raiseRefusedRevision(error)
    if (from !== null) return raiseOnRevisionLine(from)
  }
  // The store's own collision is nobody's business but the store's: the verb
  // asks for another press in its own words (contract §6).
  if (RETRY_CODES.has(code)) return retry
  if (TRY_AGAIN_CODES.has(code)) return TRY_AGAIN
  const ruled = TASK_VERBS.has(verb) ? TASK_LINES[code] ?? LINES[code] : LINES[code]
  if (ruled) return ruled
  const served = servedMessage(error)
  // The codes §6 words in variants: the served sentence stands when it is one
  // of them, and the code's own default sentence otherwise.
  if (code === 'carry_not_allowed') {
    return CARRY_LINES.find((line) => line === served) ?? CARRY_LINES[0]
  }
  if (code === 'task_not_open') {
    const line = taskNotOpenLine(verb, error)
    if (line) return line
  }
  if (code === 'validation_error') {
    const known = served && VALIDATION_LINES.some((line) => (
      plainApostrophes(line) === plainApostrophes(served)
    ))
    if (known && served) return served
  }
  const uncertain = typeof error === 'object' && error !== null
    && (error as { certainty?: unknown }).certainty === 'uncertain'
  if (uncertain) return retry
  return served ?? retry
}
