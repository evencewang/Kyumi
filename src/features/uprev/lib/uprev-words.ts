import { DRAFT_SHARED_LINES, emptyReleaseLine, type DraftLineMoved } from '@/features/drafts'
import { ageWord } from '@/lib/format-time'

import { UprevRuntimeError, type UprevAskEnded, type UprevRequestRead } from '../uprev-runtime-client'

/**
 * The words the up-rev windows read in (final-surfaces-words §2.3, §2.6,
 * §2.7; the spec wins). Pure, so every window reads a person, a day, a count
 * and a refusal the same way.
 */

export const SEND_FAILED = 'Couldn’t send. Try again.'
export const RELEASE_FAILED = 'Couldn’t commit. Try again.'
export const WITHDRAW_FAILED = 'Couldn’t withdraw. Try again.'

/**
 * The commit window's words (03c, picked.js T and the 7 and 8 Oct rulings).
 * `to` is the window's next number.
 */
export const COMMIT_WORDS = {
  filesEmpty: 'Drop a new model or drawing',
  /** Next off on Files with nothing in (8 Oct ruling 1). */
  filesOff: (to: number | null) => `Add the files for ${to !== null ? `Rev ${to}` : 'the next revision'}, or close to keep the draft.`,
  /** Next off on Files with related files alone (8 Oct, 1A). */
  relatedOnly: 'Add a model or drawing to go with related files.',
  /** Files brought over the window outside the Files step. */
  dropOnFiles: 'Add files on the Files step.',
  noteLabel: 'Revision Update',
  notePlaceholder: (to: number) => `What changes in Rev ${to}?`,
  noteHelp: 'The note is the one line typed at file replace.',
  noteError: 'Enter a note',
  approversHelp: (picked: number, to: number | null) => (picked > 0
    ? 'All picked approvers must approve.'
    : `Nobody picked: ${to !== null ? `Rev ${to}` : 'the revision'} commits at once.`),
  nobody: (to: number | null) => (to !== null
    ? `Nobody picked · Rev ${to} commits when you press Commit Rev ${to}.`
    : 'Nobody picked · it commits when you press Commit.'),
  commit: (to: number | null) => (to !== null ? `Commit Rev ${to}` : 'Commit'),
  uploading: 'Uploading…',
  uploadingRow: (percent: number) => `Uploading… ${percent}%`,
  saving: 'Saving…',
  waitLine: 'It goes on its own when the upload ends.',
  sent: (who: string) => `Sent to ${who} for approval.`,
  committed: (to: number) => `Rev ${to} committed.`,
} as const

/** "Dana Kim" reads "Dana K"; one word stays as it is; no name reads "Someone". */
export function shortName(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'Someone'
  if (parts.length === 1) return parts[0]!
  return `${parts[0]} ${parts.at(-1)![0]!.toUpperCase()}`
}

/** "Alex Chen" reads "Alex"; no name reads "Someone". */
function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/).find(Boolean) ?? 'Someone'
}

const LONG_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

function withinWeek(at: Date, now: number): boolean {
  const elapsed = now - at.getTime()
  return Number.isFinite(elapsed) && elapsed < 7 * 24 * 60 * 60 * 1000
}

/**
 * A day in a row's meta, the rebuild's one date word (R341): "just now",
 * "2h", "Tue" within the week, else "14 Sep".
 */
export function dayWord(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return ''
  return ageWord(iso, now)
}

/** A person's row meta with its day: "approved · Tue", "Alex C · Tue". */
export function withDay(word: string, iso: string | null | undefined, now: number = Date.now()): string {
  return [word, dayWord(iso, now)].filter(Boolean).join(' · ')
}

/** A day in a sentence: "today", "on Thursday" within the week, else "on 14 Sep". */
function dayInSentence(iso: string | null, now: number): string {
  if (!iso) return ''
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  if (new Date(now).toDateString() === at.toDateString()) return 'today'
  if (withinWeek(at, now)) return `on ${LONG_WEEKDAYS[at.getDay()]}`
  return `on ${at.getDate()} ${MONTHS[at.getMonth()]}`
}

/** "Alex released Rev 3 on Thursday. This up-rev now releases Rev 4." (R151) */
export function lineMovedLine(moved: DraftLineMoved, now: number = Date.now()): string {
  const when = dayInSentence(moved.releasedAt, now)
  const released = `${firstName(moved.releasedByName)} released Rev ${moved.releasedRevision}${when ? ` ${when}` : ''}.`
  return `${released} This up-rev now releases Rev ${moved.toRevision}.`
}

/** A `stale_target` whose details did not read: the pair comes from the revisions read again. */
export function lineMovedPlainLine(toRevision: number): string {
  return `The revision line moved. This up-rev now releases Rev ${toRevision}.`
}

/** A draft read that answers 404: someone deleted or released it. */
export const DRAFT_GONE_LINE = 'That draft is no longer open.'

/** A request read that answers 404. */
export const ASK_GONE_LINE = 'That up-rev is no longer open.'

/** Counts spell the noun: "1 issue", "2 issues". */
export function countWord(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`
}

// The up-rev commands' refusals (contract §6): the lines every draft surface
// shares, from the drafts feature, and the send's own. `already_pending` and
// `stale_target` are read from their details by the window; a revision with
// no model and no drawing (`related_files_remain`, `release_files_empty`)
// takes the drafts feature's Files lines (batch 03, 03g).
const SEND_LINES: Record<string, string> = {
  ...DRAFT_SHARED_LINES,
  // A file deleted from the project, or the draft itself gone: one code.
  RESOURCE_NOT_FOUND: DRAFT_SHARED_LINES.DRAFT_STATE_CONFLICT,
  VALIDATION_ERROR: 'Someone picked can no longer approve. Take them off and try again.',
}

/** One line for a refused command (principle 13): its §6 words, else the retry line. */
export function refusalLine(error: unknown, fallback: string): string {
  if (!(error instanceof UprevRuntimeError)) return fallback
  return emptyReleaseLine(error.code, error.details) ?? SEND_LINES[error.code] ?? fallback
}

/**
 * How an ask ended, in one sentence with Close only (Q3 a; the prototype's
 * three): "Dana K approved · Rev 3 is released", "Dana K sent it back · Tue ·
 * nothing to do", "Alex withdrew this up-rev · Tue · nothing to do".
 */
export function askEndedLine(ended: UprevAskEnded, now: number = Date.now()): string {
  // The withdraw names its person by first name alone, as the spec's
  // sentence and the prototype write it; the other two keep "Dana K".
  if (ended.state === 'withdrawn') {
    return [`${firstName(ended.closedByName)} withdrew this up-rev`, dayWord(ended.closedAt, now), 'nothing to do']
      .filter(Boolean).join(' · ')
  }
  const who = shortName(ended.closedByName)
  if (ended.state === 'approved') {
    return ended.releasedRevision !== null
      ? `${who} approved · Rev ${ended.releasedRevision} is released`
      : `${who} approved`
  }
  const did = ended.state === 'sent_back' ? 'sent it back' : 'ended this up-rev'
  return [`${who} ${did}`, dayWord(ended.closedAt, now), 'nothing to do'].filter(Boolean).join(' · ')
}

/** How a read ask ended, for the same one sentence (Q3 a). */
export function readEndedLine(ask: UprevRequestRead, now: number = Date.now()): string {
  return askEndedLine({
    state: ask.state,
    closedBy: ask.closedBy,
    closedByName: ask.closedByName,
    closedAt: ask.closedAt,
    releasedRevision: ask.state === 'approved' ? ask.targetRevisionNumber : null,
  }, now)
}

/** "What has to change?" takes at most this many characters. */
export const SEND_BACK_LIMIT = 2_000

/**
 * The Decide foot's one button (R55, R337): the picked verb, and its running
 * word while the answer is out. With nothing picked it reads "Approve" and
 * stays live, the first press picking the tile and the second committing;
 * the dock mounts no button until a tile is picked.
 */
export function answerWord(decision: 'approved' | 'sent_back' | null, running: boolean): string {
  if (decision === 'sent_back') return running ? 'Sending back…' : 'Send back'
  return running ? 'Approving…' : 'Approve'
}

/** Who an approved ask still waits on, from its answers: "Waiting on Sam L, Dana K"; none, null. */
export function waitingOnLine(ask: { state: string; approvers: readonly { name: string | null; answer: string | null }[] }): string | null {
  if (ask.state !== 'pending') return null
  const waiting = ask.approvers.filter((approver) => approver.answer === null).map((approver) => shortName(approver.name))
  return waiting.length > 0 ? `Waiting on ${waiting.join(', ')}` : null
}
