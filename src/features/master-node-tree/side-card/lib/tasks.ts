import type { TaskProjectionWire } from '@/features/_shared'

import { bareShortName } from './collaborators'

/** A task as the card reads it: the wire's projection, unchanged. */
export type MasterNodeTreeTask = TaskProjectionWire
export type MasterNodeTreeTaskType = MasterNodeTreeTask['type']
export type MasterNodeTreeTaskState = MasterNodeTreeTask['state']
/** A Verify's answer (§2.10), in the words the ask offers. */
export type MasterNodeTreeTaskResult = 'pass' | 'pass_with_conditions' | 'fail'

/** The three types, in the order the form offers them (R60). */
export const MASTER_NODE_TREE_TASK_TYPES: readonly MasterNodeTreeTaskType[] = [
  'investigate',
  'change',
  'verify',
]

const TYPE_LABELS: Record<MasterNodeTreeTaskType, string> = {
  investigate: 'Investigate',
  change: 'Change',
  verify: 'Verify',
}

export function taskTypeLabel(type: MasterNodeTreeTaskType): string {
  return TYPE_LABELS[type]
}

/** The result, worded as the ask words it, lower case as ruled (§2.10). */
const RESULT_WORDS: Record<MasterNodeTreeTaskResult, string> = {
  pass: 'pass',
  pass_with_conditions: 'pass with conditions',
  fail: 'fail',
}

export function taskResultWord(result: MasterNodeTreeTaskResult): string {
  return RESULT_WORDS[result]
}

/** The three results, in the order the ask offers them. */
export const MASTER_NODE_TREE_TASK_RESULTS: readonly MasterNodeTreeTaskResult[] = [
  'pass',
  'pass_with_conditions',
  'fail',
]

/** One writable field of a task's type: its key, its label and its placeholder. */
export interface MasterNodeTreeTaskField {
  key: string
  label: string
  placeholder: string
}

/**
 * The fields of each type, with §2.10's labels and placeholders exactly. The
 * labels are written in sentence case and drawn in caps by the rail-label
 * rung, the way the composer's are.
 */
export const MASTER_NODE_TREE_TASK_FIELDS: Record<
  MasterNodeTreeTaskType,
  readonly MasterNodeTreeTaskField[]
> = {
  investigate: [
    { key: 'know', label: 'What we know', placeholder: 'What is known so far' },
    { key: 'finding', label: 'Finding', placeholder: 'The finding' },
  ],
  change: [
    { key: 'before', label: 'Before', placeholder: 'The value now' },
    { key: 'after', label: 'After', placeholder: 'The value after' },
    { key: 'why', label: 'Why', placeholder: 'Why it changes' },
    { key: 'parts', label: 'Parts', placeholder: 'Parts affected' },
  ],
  verify: [
    { key: 'test', label: 'Test', placeholder: 'How it is tested' },
    { key: 'criteria', label: 'Criteria', placeholder: 'What counts as a pass' },
  ],
}

/**
 * Each type's main field (E2): the one a new task needs beside its type and
 * title, and the one that carries the red `*`.
 */
const MAIN_FIELD: Record<MasterNodeTreeTaskType, string> = {
  investigate: 'know',
  change: 'why',
  verify: 'test',
}

export function taskMainFieldKey(type: MasterNodeTreeTaskType): string {
  return MAIN_FIELD[type]
}

/**
 * The fields a new task's form offers (E2), the main one first: Investigate
 * What we know and Finding; Change Why and Parts; Verify Test and Criteria.
 * Change's Before and After stay on the task view, where they are written.
 */
const FORM_FIELD_KEYS: Record<MasterNodeTreeTaskType, readonly string[]> = {
  investigate: ['know', 'finding'],
  change: ['why', 'parts'],
  verify: ['test', 'criteria'],
}

export function taskFormFields(type: MasterNodeTreeTaskType): readonly MasterNodeTreeTaskField[] {
  return FORM_FIELD_KEYS[type].map((key) =>
    MASTER_NODE_TREE_TASK_FIELDS[type].find((field) => field.key === key)!)
}

/**
 * The rules every new-task form shares (E2, EF-E12). The main field is met
 * by more than spaces; the owner is the pick, else the signed-in person; the
 * form is ready with a type, a title, the main field, an owner and, where
 * the form asks one, a severity.
 */
export function taskFormMainFilled(
  type: MasterNodeTreeTaskType | null,
  fields: Readonly<Record<string, string | undefined>>,
): boolean {
  return Boolean(type && fields[taskMainFieldKey(type)]?.trim())
}

export function taskFormOwner(ownerId: string | null, selfId: string | null | undefined): string | null {
  return ownerId ?? (selfId || null)
}

export function taskFormReady(input: {
  type: MasterNodeTreeTaskType | null
  title: string
  fields: Readonly<Record<string, string | undefined>>
  owner: string | null
  /** The form asks a severity (the "+ Task" page), and this is it. */
  severity?: { required: boolean; value: string | null }
}): boolean {
  return Boolean(input.type && input.title.trim() && taskFormMainFilled(input.type, input.fields)
    && input.owner && (!input.severity?.required || input.severity.value))
}

/** The picked type's own fields as the wire takes them: trimmed, empty as null. */
export function taskFormSentFields(
  type: MasterNodeTreeTaskType,
  fields: Readonly<Record<string, string | undefined>>,
): Record<string, string | null> {
  return Object.fromEntries(taskFormFields(type).map((field) => [
    field.key,
    fields[field.key]?.trim() || null,
  ]))
}

/** TITLE's placeholder, which names the type's own question (§2.10). */
export function taskTitlePlaceholder(type: MasterNodeTreeTaskType | null): string {
  if (type === 'investigate') return 'The question'
  if (type === 'change') return 'What changes'
  if (type === 'verify') return 'The test, in a line'
  return 'Pick the type first'
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

type DayParts = { year: number; month: number; day: number }

/**
 * One rule holds every date these surfaces read, and it turns on what the
 * value is, not on how it is spelled.
 *
 * A DATE-ONLY value (`due`, `next_due`) is a calendar day with no zone, so it
 * is read from its own text by `dayParts` and never shifts, whichever side of
 * Greenwich reads it. `new Date('2026-09-14')` is UTC midnight and reads as
 * the 13th west of Greenwich, so the text is read instead, and a server that
 * writes the same day as `2026-09-14T00:00:00.000Z` still reads the 14th.
 *
 * A TIMESTAMP (`made_at`, `done_at`, `reopened_at`) names an instant, so
 * `instantParts` reads the LOCAL day it fell on: just past UTC midnight a
 * reader here is still on the day before, and the trail says the day they are
 * on. Both are then counted from the same local today, so one view can never
 * hold two todays.
 */
function dayParts(iso: string): DayParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim())
  if (!match) return null
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return { year: Number(match[1]), month, day }
}

function instantParts(iso: string): DayParts | null {
  const text = iso.trim()
  // A bare day carries no instant, so there is nothing to place in a zone.
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return dayParts(text)
  const at = new Date(text)
  if (Number.isNaN(at.getTime())) return dayParts(text)
  return { year: at.getFullYear(), month: at.getMonth() + 1, day: at.getDate() }
}

function shortDay(parts: DayParts): string {
  return `${parts.day} ${SHORT_MONTHS[parts.month - 1]}`
}

/**
 * A timestamp's short date, on the local day it fell on (§2.10): "4 Sep". The
 * year is not written: the words rule it out and the prototype reads the same
 * (`p.js:369` `dateRead`).
 */
export function taskShortDate(iso: string): string {
  const parts = instantParts(iso)
  return parts ? shortDay(parts) : iso
}

/** A due date's short date: its own calendar day, in no zone at all. */
export function taskDayShort(iso: string): string {
  const parts = dayParts(iso)
  return parts ? shortDay(parts) : iso
}

/** Whole local days from today to the due date, negative once it is past. */
function daysFromToday(iso: string, now: number | Date): number | null {
  const parts = dayParts(iso)
  if (!parts) return null
  const at = Date.UTC(parts.year, parts.month - 1, parts.day)
  const clock = now instanceof Date ? now : new Date(now)
  const today = Date.UTC(clock.getFullYear(), clock.getMonth(), clock.getDate())
  return Math.round((at - today) / 86_400_000)
}

/**
 * A due date on an open row (`p.js:369` `dueRead`): the short date, or
 * "4d late" once it is past, in the bare units the tiles read elsewhere.
 */
export function taskDueRead(iso: string | null, now: number | Date = Date.now()): string | null {
  if (!iso) return null
  const days = daysFromToday(iso, now)
  if (days === null) return taskDayShort(iso)
  return days < 0 ? `${-days}d late` : taskDayShort(iso)
}

/** The due line of the task view: the short date, late only while open. */
export function taskViewDue(
  task: MasterNodeTreeTask,
  now: number | Date = Date.now(),
): string | null {
  if (!task.due) return null
  return task.state === 'open' ? taskDueRead(task.due, now) : taskDayShort(task.due)
}

/** A person with no name of their own reads "Someone" (R128). */
function personWord(name: string | null | undefined): string {
  const label = name?.trim()
  return label ? bareShortName(label) : 'Someone'
}

/** Where the task stands, at the head of its view (§2.10). */
export function taskStatusWord(task: MasterNodeTreeTask): string {
  if (task.state === 'completed') return 'Completed'
  if (task.state === 'scrapped') return 'Scrapped'
  return task.reopened_at ? 'Reopened' : 'Open'
}

/** The one scrapping reason worth naming (R172). */
function scrapWords(task: MasterNodeTreeTask): string | null {
  return task.scrap_reason === 'owner_removed' ? 'owner removed' : null
}

export function taskSubLine(task: MasterNodeTreeTask): string {
  if (task.state === 'scrapped' && task.scrap_reason === 'owner_removed') return 'Scrapped · owner removed'
  const lead = `${taskTypeLabel(task.type)} · ${personWord(task.owner_name)}`
  if (task.state !== 'completed' || task.fields.type !== 'verify') return lead
  const result = task.fields.result
  if (!result) return lead
  const value = task.fields.value?.trim()
  return `${lead} · ${taskResultWord(result)}${value ? ` · ${value}` : ''}`
}

/**
 * A tile's spoken name: the state, the title, then what the sub-line says
 * past the state. A scrapped tile's sub-line opens with its state, which the
 * name has already said, so the name takes only the words after it and never
 * reads "Scrapped" twice.
 */
export function taskTileName(task: MasterNodeTreeTask): string {
  const state = task.state === 'open'
    ? (task.reopened_at ? 'Reopened' : 'Open')
    : task.state === 'completed' ? 'Completed' : 'Scrapped'
  const rest = task.state === 'scrapped' && task.scrap_reason === 'owner_removed'
    ? scrapWords(task) : taskSubLine(task)
  return rest ? `${state} · ${task.title} · ${rest}` : `${state} · ${task.title}`
}

/** "Made by Alex C · 4 Sep" (§2.10), with the name shortened the tile's way. */
export function taskMadeLine(task: MasterNodeTreeTask): string {
  return `Made by ${personWord(task.made_by_name)} · ${taskShortDate(task.made_at)}`
}

/** The second line: who completed, scrapped or reopened it, and when. */
export function taskDoneLine(task: MasterNodeTreeTask): string | null {
  if (task.state === 'open') {
    if (!task.reopened_at) return null
    return `Reopened by ${personWord(task.reopened_by_name)} · ${taskShortDate(task.reopened_at)}`
  }
  if (!task.done_at) return null
  const verb = task.state === 'scrapped' ? 'Scrapped by' : 'Completed by'
  return `${verb} ${personWord(task.done_by_name)} · ${taskShortDate(task.done_at)}`
}

export type MasterNodeTreeTaskFilter = 'all' | 'scrapped' | 'completed'

/** The list the filter shows. "All" is every task, whatever its state. */
export function tasksInFilter(
  tasks: readonly MasterNodeTreeTask[],
  filter: MasterNodeTreeTaskFilter,
): MasterNodeTreeTask[] {
  if (filter === 'scrapped') return tasks.filter((task) => task.state === 'scrapped')
  if (filter === 'completed') return tasks.filter((task) => task.state === 'completed')
  return [...tasks]
}

/** The empty a filter with nothing under it reads (`p.js:4229`). */
export function taskFilterEmpty(filter: MasterNodeTreeTaskFilter): string {
  return filter === 'scrapped' ? 'No scrapped task.' : 'No completed task.'
}

/**
 * The face the issue view opens on, on both cards (group D answers 2B, 7B):
 * Comments, or Tasks for an Issue that began as a task (`born_as_task`, the
 * send-back Blocker, R240). The tasks it holds no longer decide it.
 */
export function taskFaceForIssue(issue: {
  born_as_task?: boolean | null
}): 'comments' | 'tasks' {
  return issue.born_as_task ? 'tasks' : 'comments'
}

/**
 * The signed-in person as a task's default owner (E2): a task saved with no
 * WHO is its maker's. The card stands `unknown-owner` in for a subject it
 * could not read, which owns nothing.
 */
export function taskSelfId(id: string | null | undefined): string | null {
  return id && id !== 'unknown-owner' ? id : null
}

/** WHO's words while no one is picked: the task goes to its maker (E2). */
export const OWNER_DEFAULTS_TO_YOU = 'Defaults to you'
const OWNER_PICK_HINT = 'Pick a collaborator'

/**
 * WHO's hint (EF-E11): "Defaults to you" only when the maker is known;
 * otherwise the picker's own words, and Save waits for a pick.
 */
export function taskOwnerPlaceholder(selfId: string | null | undefined): string {
  return selfId ? OWNER_DEFAULTS_TO_YOU : OWNER_PICK_HINT
}
