import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiMntDialogContent, KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'
import type { IssuePinSeverityWire } from '@/features/_shared'
import { IssueSeverityChoice } from '@/features/_shared'

import type { MentionPerson } from '../lib/mentions'
import { mentionInitials } from '../lib/mentions'
import {
  MASTER_NODE_TREE_TASK_RESULTS,
  taskDueRead,
  taskFormFields,
  taskFormMainFilled,
  taskFormOwner,
  taskFormReady,
  taskFormSentFields,
  taskMainFieldKey,
  taskOwnerPlaceholder,
  taskResultWord,
  taskSubLine,
  taskTileName,
  taskTitlePlaceholder,
  type MasterNodeTreeTask,
  type MasterNodeTreeTaskResult,
  type MasterNodeTreeTaskType,
} from '../lib/tasks'
import { TaskScrappedGlyph } from './SideCardGlyphs'
import { TaskFieldLabel, TaskGrowField, TaskTypeGlyph, TaskTypePills } from './TaskFormParts'

/** The head of the form, and of the guard it asks on Escape (§2.10). */
export const NEW_TASK_TITLE = 'New task'
const DISCARD_TASK_TITLE = 'Discard this task?'

/** The picker's placeholder, and the label of the menu it opens (§2.10). */
const PICK_OWNER_PLACEHOLDER = 'Pick a collaborator'
const OWNER_MENU_LABEL = 'COLLABORATORS'

function radioArrow<T extends string>(event: ReactKeyboardEvent<HTMLButtonElement>, values: readonly T[], current: T, pick: (value: T) => void) {
  const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
    : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
  if (!step) return
  event.preventDefault()
  const index = (values.indexOf(current) + step + values.length) % values.length
  pick(values[index])
  const radios = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role=radio]')
  radios?.[index]?.focus()
}

/**
 * The three state marks (§2.10, H:1040-1062), built from tokens: a dot while
 * the task is open, the check once it is completed, the ⊗ once it is
 * scrapped. Each is hidden from the reader: the state is spoken in the row's
 * own accessible name.
 */
export function TaskStateMark({ state }: { state: MasterNodeTreeTask['state'] }) {
  return (
    <span aria-hidden="true" className="k-mnt-side-card__task-mark" data-state={state}>
      {state === 'open' ? <span className="k-mnt-side-card__task-dot" /> : null}
      {state === 'completed' ? <KyumiIcon name="check" /> : null}
      {state === 'scrapped' ? <TaskScrappedGlyph /> : null}
    </span>
  )
}

/**
 * One task tile on the Tasks face: the state mark, the title over its
 * "Type · Owner" sub-line, and the due cell, which only an open row carries
 * (`p.js:4245`). The tile is the task view's door.
 */
export function TaskTile({
  onOpen,
  task,
}: {
  onOpen: () => void
  task: MasterNodeTreeTask
}) {
  const due = task.state === 'open' ? taskDueRead(task.due) : null
  return (
    <button
      aria-label={taskTileName(task)}
      className="k-mnt-side-card__tile k-mnt-side-card__task-tile"
      data-state={task.state}
      data-task-id={task.id}
      onClick={onOpen}
      type="button"
    >
      <TaskStateMark state={task.state} />
      <span className="k-mnt-side-card__task-lines">
        <span className="k-mnt-side-card__task-title-line">
          <TaskTypeGlyph type={task.type} />
          <span className="k-mnt-side-card__tile-title">{task.title}</span>
        </span>
        <span className="k-mnt-side-card__count">{taskSubLine(task)}</span>
      </span>
      {due ? <span className="k-mnt-side-card__count" data-overdue={due.endsWith('late') || undefined}>{due}</span> : null}
    </button>
  )
}

/**
 * The owner picker (§2.10 WHO): a single pick over the org's members, the
 * viewer among them, on the app's menu family. The "@" people menu is a
 * different control, so this one is its own.
 */
export function TaskOwnerPick({
  disabled,
  labelledBy,
  onPick,
  ownerId,
  people,
  placeholder = PICK_OWNER_PLACEHOLDER,
}: {
  disabled?: boolean
  labelledBy: string
  onPick: (userId: string) => void
  ownerId: string | null
  people: readonly MentionPerson[]
  /** The words while no one is picked. */
  placeholder?: string
}) {
  const owner = people.find((person) => person.userId === ownerId) ?? null
  return (
    <KyumiMenu>
      <KyumiMenuTrigger
        aria-labelledby={labelledBy}
        className="k-mnt-side-card__owner-hit"
        disabled={disabled}
        type="button"
      >
        {owner ? (
          <>
            <span aria-hidden="true" className="k-mnt-side-card__owner-initials">
              {mentionInitials(owner.name)}
            </span>
            <span>{owner.name?.trim() || 'Someone'}</span>
          </>
        ) : (
          <span className="k-mnt-side-card__owner-placeholder">{placeholder}</span>
        )}
      </KyumiMenuTrigger>
      <KyumiMntMenuContent align="start" aria-label={OWNER_MENU_LABEL}>
        <div className="k-mnt-side-card__rail-label">{OWNER_MENU_LABEL}</div>
        {people.map((person) => (
          <KyumiMenuItem
            aria-current={person.userId === ownerId ? 'true' : undefined}
            key={person.userId}
            onClick={() => onPick(person.userId)}
          >
            <span aria-hidden="true" className="k-mnt-side-card__owner-initials">
              {mentionInitials(person.name)}
            </span>
            <span>{person.name?.trim() || 'Someone'}</span>
          </KyumiMenuItem>
        ))}
      </KyumiMntMenuContent>
    </KyumiMenu>
  )
}

/** What the form sends: the task's own keys, ready for the wire. */
export interface MasterNodeTreeTaskDraft {
  /** Only the task-first Finding needs an independent Issue severity. */
  severity?: IssuePinSeverityWire
  type: MasterNodeTreeTaskType
  title: string
  ownerId: string
  due: string | null
  fields: Record<string, string | null>
}


/**
 * The task form (§2.10, E2): TYPE (pick below), TITLE, the type's own
 * fields, WHO and DUE, both optional, with Cancel and Save at the foot. The
 * red `*` of TYPE, TITLE and the main field shows only while that one is
 * unmet, and comes back when it is emptied (E3 10A); after a type switch the
 * main field's mark reads that type's remembered text. Save
 * stays off until a type, a trimmed title and the type's main field are in
 * (and on "+ Task" a severity, EF-E2); no WHO means the task is its maker's,
 * when the maker is known, else WHO is needed too (EF-E11). Switching type keeps the title, WHO
 * and DUE, and each type's own fields, so switching back finds them; only the
 * picked type's fields are sent. Escape with anything typed asks the guard;
 * a refusal shows one line here and the same button retries (principle 13).
 *
 * It is the same form in three places: a new task on the Issue, "+ Task"
 * from the region foot, which births a Finding with it, and a reopen that
 * has to name a new owner.
 */
export function TaskForm({
  busy,
  error,
  head,
  initial,
  onCancel,
  onSave,
  people,
  requireIssueSeverity = false,
  selfId,
}: {
  busy: boolean
  error: string | null
  /** The takeover's head, drawn by the caller so no import turns back. */
  head?: ReactNode
  initial?: Partial<MasterNodeTreeTaskDraft> | null
  onCancel: () => void
  onSave: (draft: MasterNodeTreeTaskDraft) => void
  people: readonly MentionPerson[]
  requireIssueSeverity?: boolean
  /** The signed-in person, who owns a task saved with no WHO (E2). */
  selfId?: string | null
}) {
  const ids = useId()
  const [type, setType] = useState<MasterNodeTreeTaskType | null>(initial?.type ?? null)
  const [ownerId, setOwnerId] = useState<string | null>(initial?.ownerId ?? null)
  const [title, setTitle] = useState(initial?.title ?? '')
  const [severity, setSeverity] = useState<IssuePinSeverityWire | null>(initial?.severity ?? null)
  const [due, setDue] = useState(initial?.due ?? '')
  const [values, setValues] = useState<Record<string, string>>(() => {
    const held: Record<string, string> = {}
    for (const [key, value] of Object.entries(initial?.fields ?? {})) {
      if (typeof value === 'string') held[key] = value
    }
    return held
  })
  const [guardOpen, setGuardOpen] = useState(false)
  const fields = type ? taskFormFields(type) : []
  const mainKey = type ? taskMainFieldKey(type) : null
  const [gap, setGap] = useState<string | null>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  // Only typed words make a draft worth guarding: a type or an owner alone is
  // nothing to keep, as the composer reads it (7B-b).
  const hasDraft = Boolean(title.trim() || due.trim()
    || Object.values(values).some((value) => value.trim()))

  const mainFilled = taskFormMainFilled(type, values)
  const owner = taskFormOwner(ownerId, selfId)
  // Save is off until the type, the title, the type's main field, an owner
  // (the pick, else the maker) and, on "+ Task", a severity are in.
  const ready = taskFormReady({
    type, title, fields: values, owner,
    severity: { required: requireIssueSeverity, value: severity },
  })

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || !ready || !type || !owner) return
    setGap(null)
    const sent = taskFormSentFields(type, values)
    onSave({ type, title: title.trim(), ownerId: owner, due: due.trim() || null, fields: sent,
      ...(requireIssueSeverity && severity ? { severity } : {}),
    })
  }
  const requestCancel = () => {
    if (busy) return
    if (hasDraft) {
      setGuardOpen(true)
      return
    }
    onCancel()
  }

  return (
    <section
      aria-label={NEW_TASK_TITLE}
      className="k-mnt-takeover k-mnt-side-card__compose"
      onKeyDown={(event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        if (event.target instanceof Element && event.target.closest('[role="menu"]')) return
        event.preventDefault()
        event.stopPropagation()
        requestCancel()
      }}
    >
      <div className="k-mnt-side-card__compose-stage" inert={guardOpen || undefined}>
        {head}
        <form className="k-mnt-side-card__compose-form" onSubmit={save}>
          <div className="k-mnt-takeover__body k-mnt-side-card__compose-body">
            <div className="k-mnt-side-card__field">
              <TaskFieldLabel id={`${ids}-type`} label="Type" note="(pick below)" required={!type} />
              <TaskTypePills
                disabled={busy}
                labelledBy={`${ids}-type`}
                onPick={(next) => { setType(next); setGap(null) }}
                required
                type={type}
              />
            </div>

            {requireIssueSeverity ? (
              <IssueSeverityChoice disabled={busy} onChange={(value) => { setSeverity(value); setGap(null) }}
                required tone value={severity} />
            ) : null}

            <div className="k-mnt-side-card__field">
              <TaskFieldLabel htmlFor={`${ids}-title`} label="Title" required={!title.trim()} />
              <input
                aria-required="true"
                className="k-input k-mnt-side-card__compose-input"
                disabled={busy}
                id={`${ids}-title`}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={taskTitlePlaceholder(type)}
                value={title}
              />
            </div>

            {fields.map((field) => (
              <div className="k-mnt-side-card__field" key={field.key}>
                <TaskFieldLabel
                  htmlFor={`${ids}-${field.key}`}
                  label={field.label}
                  note={field.key === mainKey ? undefined : '· optional'}
                  required={field.key === mainKey && !mainFilled}
                />
                <TaskGrowField
                  disabled={busy}
                  id={`${ids}-${field.key}`}
                  onChange={(next) => setValues((current) => ({ ...current, [field.key]: next }))}
                  placeholder={field.placeholder}
                  required={field.key === mainKey}
                  value={values[field.key] ?? ''}
                />
              </div>
            ))}

            <div className="k-mnt-side-card__field">
              <TaskFieldLabel id={`${ids}-who`} label="Who" note="· optional" />
              <TaskOwnerPick
                disabled={busy}
                labelledBy={`${ids}-who`}
                onPick={(next) => { setOwnerId(next); setGap(null) }}
                ownerId={ownerId}
                people={people}
                placeholder={taskOwnerPlaceholder(selfId)}
              />
            </div>

            <div className="k-mnt-side-card__field">
              <TaskFieldLabel htmlFor={`${ids}-due`} label="Due" note="· optional" />
              <input
                className="k-input k-mnt-side-card__compose-input"
                disabled={busy}
                id={`${ids}-due`}
                onChange={(event) => setDue(event.target.value)}
                type="date"
                value={due}
              />
            </div>

            {error || gap ? (
              <p className="k-mnt-side-card__action-reason" role="alert">{error || gap}</p>
            ) : null}
          </div>

          <footer className="k-mnt-side-card__compose-foot">
            <span className="k-mnt-side-card__compose-actions">
              <KyumiButton disabled={busy} onClick={requestCancel} variant="ghost">
                Cancel
              </KyumiButton>
              <KyumiButton disabled={busy || !ready} type="submit" variant="primary">
                Save
              </KyumiButton>
            </span>
          </footer>
        </form>
      </div>
      <Dialog open={guardOpen} onOpenChange={setGuardOpen}>
        <KyumiMntDialogContent aria-describedby={undefined} aria-labelledby={`${ids}-guard`}
          className="k-mnt-compact-dialog" initialFocus={keepEditingRef} role="alertdialog" showCloseButton={false}>
          <DialogHeader className="k-mnt-compact-dialog__header">
            <DialogTitle className="k-mnt-compact-dialog__title" id={`${ids}-guard`}>{DISCARD_TASK_TITLE}</DialogTitle>
          </DialogHeader>
          <footer className="k-mnt-compact-dialog__footer">
            <KyumiButton onClick={onCancel} variant="ghost">Discard</KyumiButton>
            <KyumiButton ref={keepEditingRef} onClick={() => setGuardOpen(false)} variant="primary">Keep editing</KyumiButton>
          </footer>
        </KyumiMntDialogContent>
      </Dialog>
    </section>
  )
}

/**
 * The Verify ask (§2.10), in the foot's place the close ask takes: the three
 * results, the measured value, and the conditions, which only a pass with
 * conditions shows and which it needs. Complete is armed by a result, and by
 * the conditions when they are asked for.
 */
export function VerifyCompleteAsk({
  busy,
  error,
  onCancel,
  onComplete,
}: {
  busy: boolean
  error: string | null
  onCancel: () => void
  onComplete: (answer: {
    result: MasterNodeTreeTaskResult
    value: string | null
    conditions: string | null
  }) => void
}) {
  const ids = useId()
  const [result, setResult] = useState<MasterNodeTreeTaskResult | null>(null)
  const [value, setValue] = useState('')
  const [conditions, setConditions] = useState('')
  const needsConditions = result === 'pass_with_conditions'
  const [gap, setGap] = useState<string | null>(null)
  return (
    <form
      aria-label="Completing this Verify"
      className="k-mnt-side-card__close-ask"
      onKeyDown={(event: ReactKeyboardEvent<HTMLFormElement>) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        if (busy) return
        if (!result || (needsConditions && !conditions.trim())) {
          setGap(!result ? 'Pick a result.' : 'Name the conditions.')
          return
        }
        setGap(null)
        onComplete({
          result,
          value: value.trim() || null,
          conditions: needsConditions ? conditions.trim() : null,
        })
      }}
    >
      <div className="k-mnt-side-card__close-ask-head">
        <KyumiIcon aria-hidden="true" className="k-mnt-side-card__outcome-tick" name="check" />
        <span>Completing this Verify</span>
      </div>
      <span className="k-mnt-side-card__rail-label" id={`${ids}-result`}>Result</span>
      <div
        aria-labelledby={`${ids}-result`}
        className="k-mnt-side-card__kind-tabs k-mnt-side-card__task-radio-group"
        role="radiogroup"
      >
        {MASTER_NODE_TREE_TASK_RESULTS.map((candidate) => (
          <button
            aria-checked={result === candidate}
            className="k-mnt-side-card__kind-tab"
            disabled={busy}
            key={candidate}
            onClick={() => { setResult(candidate); setGap(null) }}
            onKeyDown={(event) => radioArrow(event, MASTER_NODE_TREE_TASK_RESULTS, candidate, setResult)}
            tabIndex={result === candidate || (!result && candidate === MASTER_NODE_TREE_TASK_RESULTS[0]) ? 0 : -1}
            role="radio"
            type="button"
          >
            {taskResultWord(candidate)}
          </button>
        ))}
      </div>
      <label className="k-mnt-side-card__rail-label" htmlFor={`${ids}-value`}>Value</label>
      <input
        className="k-input"
        disabled={busy}
        id={`${ids}-value`}
        onChange={(event) => setValue(event.target.value)}
        placeholder="The measured value (optional)"
        value={value}
      />
      {needsConditions ? (
        <>
          <label className="k-mnt-side-card__rail-label" htmlFor={`${ids}-conditions`}>
            Conditions
          </label>
          <input
            className="k-input"
            disabled={busy}
            id={`${ids}-conditions`}
            onChange={(event) => setConditions(event.target.value)}
            placeholder="The condition line"
            value={conditions}
          />
        </>
      ) : null}
      {error || gap ? (
        <p className="k-mnt-compact-dialog__error" role="alert">{error || gap}</p>
      ) : null}
      <div className="k-mnt-side-card__close-ask-foot">
        <KyumiButton disabled={busy} onClick={onCancel} variant="ghost">Cancel</KyumiButton>
        {/* Complete keeps the focus through the command and its refusal, so
            the same button retries where it was pressed (G4 fix 5). */}
        <KyumiButton
          aria-busy={busy || undefined}
          aria-disabled={busy || undefined}
          type="submit"
          variant="primary"
        >
          Complete
        </KyumiButton>
      </div>
    </form>
  )
}

/** One readable or editable field of the task view. */
function TaskField({
  editable,
  field,
  onCommit,
  onChange,
  status,
  value,
}: {
  editable: boolean
  field: { key: string; label: string; placeholder: string }
  onCommit: (key: string, value: string) => void
  onChange: (value: string) => void
  status?: string | null
  value: string
}) {
  const ids = useId()
  if (!editable) {
    return (
      <div className="k-mnt-side-card__field">
        <span className="k-mnt-side-card__rail-label">{field.label}</span>
        <span className="k-mnt-side-card__task-read">{value || EMPTY_DISPLAY}</span>
      </div>
    )
  }
  return (
    <div className="k-mnt-side-card__field">
      <label className="k-mnt-side-card__rail-label" htmlFor={ids}>{field.label}</label>
      {status ? <span className="k-mnt-side-card__count" role="status">{status}</span> : null}
      <input
        className="k-input k-mnt-side-card__compose-input"
        id={ids}
        onBlur={() => onCommit(field.key, value)}
        onChange={(event) => onChange(event.target.value)}
        placeholder={field.placeholder}
        value={value}
      />
    </div>
  )
}

/**
 * A completed or scrapped Verify's RESULT and CONDITIONS blocks (§2.10).
 * They are the completion's own writing, never editable.
 */
function VerifyResultBlocks({ task }: { task: MasterNodeTreeTask }) {
  if (task.fields.type !== 'verify') return null
  const result = task.state !== 'open' ? task.fields.result : null
  const conditions = task.fields.conditions
  return (
    <>
      {result ? (
        <div className="k-mnt-side-card__field">
          <span className="k-mnt-side-card__rail-label">Result</span>
          <span className="k-mnt-side-card__task-read">
            {taskResultWord(result)}
            {task.fields.value ? ` · ${task.fields.value}` : ''}
          </span>
        </div>
      ) : null}
      {conditions ? (
        <div className="k-mnt-side-card__field">
          <span className="k-mnt-side-card__rail-label">Conditions</span>
          <span className="k-mnt-side-card__task-read">{conditions}</span>
        </div>
      ) : null}
    </>
  )
}

export { TaskField, VerifyResultBlocks }
