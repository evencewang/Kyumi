import { absoluteTimestamp, ageWord } from '@/lib/format-time'

import type { MasterNodeTreeActivityEntry } from '../types'
import { bareShortName } from './collaborators'

/**
 * Who an Activity line names: the short name the prototype writes ("Dana K
 * withdrew the up-rev of Draft 2 › 3"), "Someone" for a person with no name
 * and "Kyumi" for a line with no person, which the reader has already given.
 */
function activityActor(name: string): string {
  return bareShortName(name) || 'Someone'
}

/** When, by the words' one relative time: "just now", "2h", "Tue", "Fri 28". */
export function activityAge(iso: string, now: number = Date.now()): string {
  return ageWord(iso, now)
}

/** The exact moment, for the time's tooltip. */
export function activityMoment(iso: string): string {
  return absoluteTimestamp(iso)
}

/**
 * One run of an Activity line, as the prototype marks it (`mnt.html:744`):
 * the actor and the object in emphasis, the verb and the detail (an outcome,
 * a note) in the secondary ink. The object that is the line's subject names
 * its kind, so the row can make it the subject's door.
 */
export type ActivityRun =
  | { tone: 'actor'; text: string }
  | { tone: 'verb'; text: string }
  | { tone: 'detail'; text: string }
  | { tone: 'object'; text: string; subject: 'file' | 'thread' | null }

function detail(text: string | null): ActivityRun[] {
  const trimmed = text?.trim()
  return trimmed ? [{ tone: 'detail', text: ` · ${trimmed}` }] : []
}

/**
 * The line's runs in the spec's words (21 F12; issues-tasks.md "Activity";
 * final-surfaces-words §2.9): "Alex C raised T", "X commented on T", "X
 * closed T · outcome", "X added file", "X released Rev 3 · note", "Dana K
 * withdrew the up-rev of Draft 2 › 3". A Related file reads as any file
 * (prototype.js:3754); a replace names the file it put in, and the one it
 * replaced when the names differ. Rev 1's "created" and "deleted" are the
 * reader's words. A kind the app does not know reads as who and the
 * subject, with no verb (G6a fix 1).
 */
export function activityRuns(entry: MasterNodeTreeActivityEntry): ActivityRun[] {
  const actor: ActivityRun = { tone: 'actor', text: activityActor(entry.actorName) }
  const semantic = entry.semantic
  // The subject's name where the semantic has none, while its link stands.
  const named = (name: string | null) => name ?? (entry.link ? entry.subjectLabel : null)
  const file = (name: string | null, subject = true): ActivityRun => ({
    tone: 'object', text: named(name) ?? 'a file', subject: subject ? 'file' : null,
  })
  const issue = (title: string | null): ActivityRun => ({
    tone: 'object', text: named(title) ?? 'an issue', subject: 'thread',
  })
  const verb = (text: string): ActivityRun => ({ tone: 'verb', text })
  switch (semantic.type) {
    case 'revision_created':
      return [actor, verb(' created '), { tone: 'object', text: semantic.revisionLabel ?? 'a revision', subject: null },
        ...detail(semantic.note)]
    case 'revision_released':
      return [actor, verb(' released '), { tone: 'object', text: semantic.revisionLabel ?? 'a revision', subject: null },
        ...detail(semantic.note)]
    case 'file_added':
    case 'related_added':
      return [actor, verb(' added '), file(semantic.fileName)]
    case 'file_replaced': {
      const previous = semantic.previousFileName?.trim()
      return previous && previous !== semantic.fileName
        ? [actor, verb(' replaced '), { tone: 'object', text: previous, subject: null }, verb(' with '), file(semantic.fileName)]
        : [actor, verb(' replaced '), file(semantic.fileName)]
    }
    case 'file_removed':
    case 'related_removed':
      return [actor, verb(' removed '), file(semantic.fileName, false)]
    case 'file_deleted':
      return [actor, verb(' deleted '), file(semantic.fileName, false)]
    case 'thread_opened':
      return [actor, verb(' raised '), issue(semantic.issueTitle)]
    case 'thread_commented':
      return [actor, verb(' commented on '), issue(semantic.issueTitle)]
    case 'thread_closed':
      return [actor, verb(' closed '), issue(semantic.issueTitle), ...detail(semantic.outcome)]
    case 'thread_reopened':
      return [actor, verb(' reopened '), issue(semantic.issueTitle)]
    case 'thread_archived':
      return [actor, verb(' archived '), issue(semantic.issueTitle)]
    case 'thread_restored':
      return [actor, verb(' restored '), issue(semantic.issueTitle)]
    case 'uprev_withdrawn':
      return [actor, verb(' withdrew the up-rev of '), { tone: 'object', text: semantic.draftLabel ?? 'a draft', subject: null }]
    case 'other':
      return semantic.subjectLabel
        ? [actor, verb(' · '), { tone: 'object', text: semantic.subjectLabel, subject: null }]
        : [actor]
  }
}

/** The whole line as one string: the row's tooltip. */
export function activityLineText(entry: MasterNodeTreeActivityEntry): string {
  return activityRuns(entry).map((run) => run.text).join('')
}
