import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent, KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

import {
  masterNodeTreeIssueDetailKey,
  masterNodeTreePartCollaborationKeyPrefix,
  viewerIssueListKeyPrefix,
} from '../../lib/revision-collaboration-query'
import type { MasterNodeTreeIssueFeaturePort } from '../../snapshot-collaboration'
import type { MasterNodeTreeIssueProjection } from '../../side-card/issue-collaboration'
import { useMentionPeople } from '../../side-card/components/MentionField'
import {
  TaskOwnerPick,
  TaskStateMark,
  VerifyCompleteAsk,
  type MasterNodeTreeTaskDraft,
} from '../../side-card/components/SideCardTaskSurfaces'
import { keepInOwnView } from '../../side-card/lib/keep-in-own-view'
import {
  TaskFieldLabel,
  TaskGrowField,
  TaskTypeGlyph,
  TaskTypePills,
} from '../../side-card/components/TaskFormParts'
import { createIssueCommandIdentities, type IssueCommandIdentities } from '../../side-card/lib/command-identity'
import {
  ISSUE_ARCHIVE_UNDO_MS,
  issueArchiveScrapped,
  issueArchivedLine,
} from '../../side-card/lib/issue-archive'
import { issueIsClosed } from '../../side-card/lib/issue-closed'
import {
  issueRefusalIsGone,
  issueRefusalIsStale,
  issueRefusalLine,
  taskRefusalNeedsOwner,
} from '../../side-card/lib/issue-refusals'
import {
  MASTER_NODE_TREE_TASK_FIELDS,
  taskDoneLine,
  taskDueRead,
  taskFormFields,
  taskFormMainFilled,
  taskFormOwner,
  taskFormReady,
  taskFormSentFields,
  taskMainFieldKey,
  taskOwnerPlaceholder,
  taskSelfId,
  taskMadeLine,
  taskResultWord,
  taskStatusWord,
  taskSubLine,
  taskTitlePlaceholder,
  taskTypeLabel,
  taskViewDue,
  type MasterNodeTreeTask,
  type MasterNodeTreeTaskResult,
  type MasterNodeTreeTaskType,
} from '../../side-card/lib/tasks'
import { useIssueCommand } from '../../side-card/lib/use-issue-command'

import '../../side-card/side-card.css'

const ISSUE_DETAIL_READ = { messageLimit: 1, attachmentLimit: 1 } as const

interface NewTaskDraft {
  type: MasterNodeTreeTaskType | null
  ownerId: string | null
  title: string
  due: string
  fields: Record<string, string>
}

const EMPTY_TASK: NewTaskDraft = {
  type: null,
  ownerId: null,
  title: '',
  due: '',
  fields: {},
}

function taskDraftDirty(draft: NewTaskDraft): boolean {
  return Boolean(
    draft.type
      || draft.ownerId
      || draft.title.trim()
      || draft.due
      || Object.values(draft.fields).some((value) => value.trim()),
  )
}

function patchTask(
  issue: MasterNodeTreeIssueProjection,
  task: MasterNodeTreeTask,
): MasterNodeTreeIssueProjection {
  const tasks = issue.tasks ?? []
  const found = tasks.some((candidate) => candidate.id === task.id)
  const next = found
    ? tasks.map((candidate) => candidate.id === task.id ? task : candidate)
    : [...tasks, task]
  return {
    ...issue,
    tasks: next,
    task_counts: {
      open: next.filter((candidate) => candidate.state === 'open').length,
      completed: next.filter((candidate) => candidate.state === 'completed').length,
      scrapped: next.filter((candidate) => candidate.state === 'scrapped').length,
    },
  }
}

function patchTaskField(
  issue: MasterNodeTreeIssueProjection,
  answer: MasterNodeTreeTask,
  fieldKey: string,
): MasterNodeTreeIssueProjection {
  const current = (issue.tasks ?? []).find((candidate) => candidate.id === answer.id)
  if (!current) return patchTask(issue, answer)
  const currentFields = current.fields as unknown as Record<string, string | null | undefined>
  const answeredFields = answer.fields as unknown as Record<string, string | null | undefined>
  return patchTask(issue, {
    ...answer,
    fields: {
      ...answeredFields,
      ...currentFields,
      [fieldKey]: answeredFields[fieldKey] ?? null,
    } as MasterNodeTreeTask['fields'],
  })
}

function StageTaskRow({
  onOpen,
  selected,
  task,
}: {
  onOpen: (origin: HTMLButtonElement) => void
  selected: boolean
  task: MasterNodeTreeTask
}) {
  const due = task.state === 'open' ? taskDueRead(task.due) : null
  return (
    <button
      aria-pressed={selected}
      className="k-mnt-stage-work__task-row"
      data-state={task.state}
      onClick={(event) => onOpen(event.currentTarget)}
      type="button"
    >
      <TaskStateMark state={task.state} />
      <span className="k-mnt-stage-work__task-lines">
        <span className="k-mnt-stage-work__task-title">
          <TaskTypeGlyph type={task.type} />
          {task.title}
        </span>
        <span className="k-mnt-stage-work__task-sub">{taskSubLine(task)}</span>
      </span>
      {due ? (
        <span className="k-mnt-stage-work__task-due" data-overdue={due.endsWith('late') || undefined}>
          {due}
        </span>
      ) : null}
    </button>
  )
}

/**
 * The canvas's compact new-task form (E2): the side card's form in the
 * stage's frame, with the same order, glyphs and rules. TYPE (pick below),
 * TITLE, the type's own fields, WHO and DUE, both optional; each red `*`
 * shows only while its field is unmet (E3). Save stays off
 * until the type, the title and the main field are in, and WHO too when the
 * maker is not known; no WHO means the task is its maker's. The rules are the
 * side card's own (`taskFormReady` and its siblings, EF-E12). Each type keeps its own fields across a switch. The form
 * grows in place once a type is picked, and the list keeps Save in view.
 */
function StageNewTaskForm({
  busy,
  draft,
  error,
  onCancel,
  onChange,
  onSave,
  people,
  selfId,
}: {
  busy: boolean
  draft: NewTaskDraft
  error: string | null
  onCancel: () => void
  onChange: (draft: NewTaskDraft) => void
  onSave: (draft: MasterNodeTreeTaskDraft) => void
  people: ReturnType<typeof useMentionPeople>
  selfId: string | null
}) {
  const ids = useId()
  const [gap, setGap] = useState<string | null>(null)
  const footRef = useRef<HTMLElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const fields = draft.type ? taskFormFields(draft.type) : []
  const mainKey = draft.type ? taskMainFieldKey(draft.type) : null
  const mainFilled = taskFormMainFilled(draft.type, draft.fields)
  const owner = taskFormOwner(draft.ownerId, selfId)
  const ready = taskFormReady({ type: draft.type, title: draft.title, fields: draft.fields, owner })
  // The list keeps Save in view whenever the type changes or a field grows
  // (EF-E9), scrolling only its own container.
  const shownType = useRef(draft.type)
  useEffect(() => {
    if (shownType.current === draft.type) return
    shownType.current = draft.type
    const foot = footRef.current
    if (foot) keepInOwnView(foot)
  }, [draft.type])
  useEffect(() => {
    const form = formRef.current
    if (!form || typeof ResizeObserver === 'undefined') return
    let height = form.getBoundingClientRect().height
    const observer = new ResizeObserver(() => {
      const next = form.getBoundingClientRect().height
      const grewBy = next - height
      height = next
      if (grewBy > 0 && footRef.current) keepInOwnView(footRef.current, grewBy)
    })
    observer.observe(form)
    return () => observer.disconnect()
  }, [])
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy || !ready || !draft.type || !owner) return
    setGap(null)
    onSave({
      type: draft.type,
      ownerId: owner,
      title: draft.title.trim(),
      due: draft.due || null,
      fields: taskFormSentFields(draft.type, draft.fields),
    })
  }
  return (
    <form className="k-mnt-stage-task__form" onSubmit={save} ref={formRef}>
      <div className="k-mnt-stage-task__head">
        <span className="k-mnt-stage-task__label">New task</span>
      </div>
      <div className="k-mnt-stage-task__body">
        <div className="k-mnt-stage-task__field">
          <TaskFieldLabel className="k-mnt-stage-task__label" id={`${ids}-type`} label="Type" note="(pick below)"
            required={!draft.type} />
          <TaskTypePills
            disabled={busy}
            labelledBy={`${ids}-type`}
            onPick={(type) => onChange({ ...draft, type })}
            required
            type={draft.type}
          />
        </div>
        <div className="k-mnt-stage-task__field">
          <TaskFieldLabel className="k-mnt-stage-task__label" htmlFor={`${ids}-title`} label="Title"
            required={!draft.title.trim()} />
          <input
            aria-required="true"
            className="k-input"
            disabled={busy}
            id={`${ids}-title`}
            onChange={(event) => onChange({ ...draft, title: event.target.value })}
            placeholder={taskTitlePlaceholder(draft.type)}
            value={draft.title}
          />
        </div>
        {fields.map((field) => (
          <div className="k-mnt-stage-task__field" key={field.key}>
            <TaskFieldLabel
              className="k-mnt-stage-task__label"
              htmlFor={`${ids}-${field.key}`}
              label={field.label}
              note={field.key === mainKey ? undefined : '· optional'}
              required={field.key === mainKey && !mainFilled}
            />
            <TaskGrowField
              disabled={busy}
              id={`${ids}-${field.key}`}
              onChange={(value) => onChange({
                ...draft,
                fields: { ...draft.fields, [field.key]: value },
              })}
              placeholder={field.placeholder}
              required={field.key === mainKey}
              value={draft.fields[field.key] ?? ''}
            />
          </div>
        ))}
        <div className="k-mnt-stage-task__field">
          <TaskFieldLabel className="k-mnt-stage-task__label" id={`${ids}-who`} label="Who" note="· optional" />
          <TaskOwnerPick
            disabled={busy}
            labelledBy={`${ids}-who`}
            onPick={(ownerId) => { setGap(null); onChange({ ...draft, ownerId }) }}
            ownerId={draft.ownerId}
            people={people ?? []}
            placeholder={taskOwnerPlaceholder(selfId)}
          />
        </div>
        <div className="k-mnt-stage-task__field">
          <TaskFieldLabel className="k-mnt-stage-task__label" htmlFor={`${ids}-due`} label="Due" note="· optional" />
          <input
            className="k-input"
            disabled={busy}
            id={`${ids}-due`}
            onChange={(event) => onChange({ ...draft, due: event.target.value })}
            type="date"
            value={draft.due}
          />
        </div>
        {error || gap ? <p className="k-mnt-stage-work__refusal" role="alert">{error || gap}</p> : null}
      </div>
      <footer className="k-mnt-stage-task__foot" ref={footRef}>
        <KyumiButton disabled={busy} onClick={onCancel} variant="ghost">Cancel</KyumiButton>
        <KyumiButton aria-busy={busy || undefined} aria-disabled={busy || undefined} disabled={!ready}
          type="submit" variant="primary">Save</KyumiButton>
      </footer>
    </form>
  )
}

function StageTaskField({
  commands,
  editable,
  feature,
  field,
  onChanged,
  projectId,
  task,
}: {
  commands: IssueCommandIdentities
  editable: boolean
  feature: MasterNodeTreeIssueFeaturePort
  field: { key: string; label: string; placeholder: string }
  onChanged: (task: MasterNodeTreeTask, fieldKey?: string) => void
  projectId: string
  task: MasterNodeTreeTask
}) {
  const held = task.fields as unknown as Record<string, string | null | undefined>
  const served = held[field.key] ?? ''
  const [value, setValue] = useState(served)
  const [observed, setObserved] = useState(served)
  const [dirty, setDirty] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const currentValue = useRef(served)
  const active = useRef<string | null>(null)
  const queued = useRef<string | null>(null)
  if (served !== observed) {
    setObserved(served)
    if (!dirty) {
      setValue(served)
      setSaved((previous) => previous !== null && previous.trim() === served ? served : null)
    }
  }
  useLayoutEffect(() => { currentValue.current = value }, [value])
  const command = useIssueCommand('task', async (next: string) => {
    const body = { fields: { [field.key]: next.trim() || null } }
    const answer = await commands.run('update-task', `${task.id}:field:${field.key}`, body, (operationId) => feature.updateTask!({
      projectId,
      taskId: task.id,
      command: body,
      operationId,
    }))
    return { answer, accepted: next }
  }, {
    blocked: () => !editable || !feature.updateTask,
    onDone: ({ answer }) => { onChanged(answer, field.key) },
  })
  const drain = async () => {
    if (active.current !== null) return
    while (queued.current !== null) {
      const next = queued.current
      queued.current = null
      active.current = next
      const accepted = await command.run(next)
      active.current = null
      if (!accepted) break
      if (queued.current === null && currentValue.current === accepted.accepted) {
        setDirty(false)
        setSaved(accepted.accepted)
      }
    }
  }
  return (
    <div className="k-mnt-stage-task__field">
      <span className="k-mnt-stage-task__field-head">
        {/* Only an editable field has a <label>; a read-only pair keeps the small label. */}
        {editable
          ? <label className="k-mnt-stage-task__label" htmlFor={`${task.id}-${field.key}`}>{field.label}</label>
          : <span className="k-mnt-stage-task__label">{field.label}</span>}
        {command.line ? <span className="k-mnt-stage-work__refusal" role="alert">{command.line}</span> : null}
        {!command.line && saved !== null && saved === value ? <span className="k-mnt-stage-work__saved" role="status">Saved</span> : null}
      </span>
      {editable ? (
        <input
          className="k-input"
          id={`${task.id}-${field.key}`}
          onBlur={() => {
            if (!dirty && !command.line) return
            if (active.current === value) {
              queued.current = null
              return
            }
            queued.current = value
            setSaved(null)
            void drain()
          }}
          onChange={(event) => {
            const next = event.target.value
            setDirty(true)
            currentValue.current = next
            setValue(next)
            setSaved(null)
          }}
          placeholder={field.placeholder}
          value={value}
        />
      ) : <span className="k-mnt-stage-task__read">{served || EMPTY_DISPLAY}</span>}
    </div>
  )
}

function StageTaskDetail({
  canWork,
  commands,
  feature,
  issue,
  onChanged,
  onClose,
  people,
  projectId,
  readOnlyReason,
  task,
}: {
  canWork: boolean
  commands: IssueCommandIdentities
  feature: MasterNodeTreeIssueFeaturePort
  issue: MasterNodeTreeIssueProjection
  onChanged: (task: MasterNodeTreeTask, fieldKey?: string) => void
  onClose: () => void
  people: ReturnType<typeof useMentionPeople>
  projectId: string
  readOnlyReason: string
  task: MasterNodeTreeTask
}) {
  const [verifyAsk, setVerifyAsk] = useState(false)
  const [askingOwner, setAskingOwner] = useState(false)
  const [newOwnerId, setNewOwnerId] = useState<string | null>(null)
  const [gap, setGap] = useState<string | null>(null)
  const actionHold = useRef(false)
  const editable = canWork && !issueIsClosed(issue) && !issue.archived_at && task.state === 'open'
  const due = taskViewDue(task)
  const completeTask = useIssueCommand('complete-task', async () => {
    const body = task.fields.type === 'investigate' && task.fields.finding?.trim()
      ? { finding: task.fields.finding.trim() }
      : null
    return commands.run('complete-task', task.id, body, (operationId) => feature.completeTask!({
      projectId,
      taskId: task.id,
      ...(body ? { command: body } : {}),
      operationId,
    }))
  }, {
    blocked: () => !editable || !feature.completeTask,
    hold: actionHold,
    onDone: (answer) => { onChanged(answer); onClose() },
  })
  const completeVerify = useIssueCommand('complete-task', async (answer: {
    result: MasterNodeTreeTaskResult
    value: string | null
    conditions: string | null
  }) => commands.run('complete-task', task.id, answer, (operationId) => feature.completeTask!({
    projectId,
    taskId: task.id,
    command: answer,
    operationId,
  })), {
    blocked: () => !editable || !feature.completeTask,
    hold: actionHold,
    onDone: (answer) => { onChanged(answer); onClose() },
  })
  const scrap = useIssueCommand('scrap-task', async () => commands.run(
    'scrap-task', task.id, null, (operationId) => feature.scrapTask!({
      projectId,
      taskId: task.id,
      operationId,
    }),
  ), {
    blocked: () => !editable || !feature.scrapTask,
    hold: actionHold,
    onDone: (answer) => { onChanged(answer); onClose() },
  })
  const reopen = useIssueCommand('reopen-task', async (ownerId: string | null) => commands.run(
    'reopen-task', task.id, { ownerId }, (operationId) => feature.reopenTask!({
      projectId,
      taskId: task.id,
      ...(ownerId ? { ownerId } : {}),
      operationId,
    }),
  ), {
    blocked: () => !canWork || issueIsClosed(issue) || Boolean(issue.archived_at) || !feature.reopenTask,
    hold: actionHold,
    onDone: (answer) => {
      setAskingOwner(false)
      setNewOwnerId(null)
      onChanged(answer)
    },
    onRefused: (error) => { if (taskRefusalNeedsOwner(error)) setAskingOwner(true) },
  })
  const busy = completeTask.pending || completeVerify.pending || scrap.pending || reopen.pending
  const error = completeTask.line ?? completeVerify.line ?? scrap.line ?? reopen.line ?? gap
  const clearLines = () => {
    completeTask.clearLine()
    completeVerify.clearLine()
    scrap.clearLine()
    reopen.clearLine()
    setGap(null)
  }
  const completedChange = task.type === 'change' && task.state === 'completed'
  const fields = MASTER_NODE_TREE_TASK_FIELDS[task.type].filter((field) => (
    !completedChange || (field.key !== 'before' && field.key !== 'after')
  ))
  const taskFields = task.fields as unknown as Record<string, string | null | undefined>
  return (
    <>
      <div className="k-mnt-stage-task__head">
        <span className="k-mnt-stage-task__label">{taskTypeLabel(task.type)}</span>
        <TaskStateMark state={task.state} />
        <span className="k-mnt-stage-task__state">{taskStatusWord(task)}</span>
      </div>
      <div className="k-mnt-stage-task__title">
        <TaskTypeGlyph type={task.type} />
        <span>{task.title}</span>
      </div>
      <div className="k-mnt-stage-task__body">
        <div className="k-mnt-stage-task__meta">
          <span>{task.owner_name?.trim() || 'Someone'}</span>
          {due ? <span data-overdue={due.endsWith('late') || undefined}>{due}</span> : null}
        </div>
        {task.type === 'investigate' ? (
          <div className="k-mnt-stage-task__field">
            <span className="k-mnt-stage-task__label">Question</span>
            <span className="k-mnt-stage-task__read">{task.title}</span>
          </div>
        ) : null}
        {completedChange ? (
          <div className="k-mnt-stage-task__field">
            <span className="k-mnt-stage-task__label">Change</span>
            <span className="k-mnt-stage-task__read">
              {taskFields.before?.trim() || EMPTY_DISPLAY}
              {' → '}
              {taskFields.after?.trim() || EMPTY_DISPLAY}
            </span>
          </div>
        ) : null}
        {fields.map((field) => (
          <StageTaskField
            commands={commands}
            editable={editable && Boolean(feature.updateTask)}
            feature={feature}
            field={field}
            key={field.key}
            onChanged={onChanged}
            projectId={projectId}
            task={task}
          />
        ))}
        {task.fields.type === 'investigate' && task.fields.previous_finding ? (
          <div className="k-mnt-stage-task__field">
            <span className="k-mnt-stage-task__label">Previous finding</span>
            <span className="k-mnt-stage-task__read">{task.fields.previous_finding}</span>
          </div>
        ) : null}
        {task.fields.type === 'verify' && task.state !== 'open' && task.fields.result ? (
          <div className="k-mnt-stage-task__field">
            <span className="k-mnt-stage-task__label">Result</span>
            <span className="k-mnt-stage-task__read">
              {taskResultWord(task.fields.result)}{task.fields.value ? ` · ${task.fields.value}` : ''}
            </span>
          </div>
        ) : null}
        {task.fields.type === 'verify' && task.fields.conditions ? (
          <div className="k-mnt-stage-task__field">
            <span className="k-mnt-stage-task__label">Conditions</span>
            <span className="k-mnt-stage-task__read">{task.fields.conditions}</span>
          </div>
        ) : null}
        {askingOwner ? (
          <div className="k-mnt-stage-task__field">
            <span className="k-mnt-stage-task__label" id={`${task.id}-reopen-who`}>Who</span>
            <TaskOwnerPick
              disabled={busy}
              labelledBy={`${task.id}-reopen-who`}
              onPick={setNewOwnerId}
              ownerId={newOwnerId}
              people={people ?? []}
            />
          </div>
        ) : null}
        <div className="k-mnt-stage-task__trail">
          <span>{taskMadeLine(task)}</span>
          {taskDoneLine(task) ? <span>{taskDoneLine(task)}</span> : null}
        </div>
        {!verifyAsk && error ? <p className="k-mnt-stage-work__refusal" role="alert">{error}</p> : null}
      </div>
      {verifyAsk && feature.completeTask ? (
        <VerifyCompleteAsk
          busy={busy}
          error={completeVerify.line}
          onCancel={() => { setVerifyAsk(false); clearLines() }}
          onComplete={(answer) => { clearLines(); void completeVerify.run(answer) }}
        />
      ) : !canWork || issueIsClosed(issue) || issue.archived_at ? (
        <footer className="k-mnt-stage-task__read-only">
          {issue.archived_at ? 'Archived · read only' : issueIsClosed(issue) ? 'Closed · read only' : readOnlyReason}
        </footer>
      ) : task.state === 'open' ? (
        <footer className="k-mnt-stage-task__verbs">
          <KyumiButton
            aria-busy={(completeTask.pending || completeVerify.pending) || undefined}
            aria-disabled={busy || !feature.completeTask || undefined}
            className="k-mnt-stage-task__complete"
            onClick={() => {
              if (busy || !feature.completeTask) return
              clearLines()
              if (task.type === 'verify') setVerifyAsk(true)
              else void completeTask.run()
            }}
            variant="secondary"
          >
            Complete
          </KyumiButton>
          <KyumiButton
            aria-busy={scrap.pending || undefined}
            aria-disabled={busy || !feature.scrapTask || undefined}
            className="k-mnt-stage-task__scrap"
            onClick={() => { if (!busy && feature.scrapTask) { clearLines(); void scrap.run() } }}
            variant="secondary"
          >
            Scrap
          </KyumiButton>
        </footer>
      ) : (
        <footer className="k-mnt-stage-task__verbs">
          <KyumiButton
            aria-busy={reopen.pending || undefined}
            aria-disabled={busy || !feature.reopenTask || undefined}
            onClick={() => {
              if (busy || !feature.reopenTask) return
              clearLines()
              if (askingOwner && !newOwnerId) { setGap('Pick who.'); return }
              void reopen.run(newOwnerId)
            }}
            variant="secondary"
          >
            Reopen
          </KyumiButton>
        </footer>
      )}
    </>
  )
}

function StageTaskCard({
  canWork,
  commands,
  feature,
  issue,
  mode,
  newTask,
  onChanged,
  onClose,
  onNewTaskChange,
  onRequestClose,
  people,
  projectId,
  readOnlyReason,
}: {
  canWork: boolean
  commands: IssueCommandIdentities
  feature: MasterNodeTreeIssueFeaturePort
  issue: MasterNodeTreeIssueProjection
  mode: { kind: 'new' } | { kind: 'task'; taskId: string }
  newTask: NewTaskDraft
  onChanged: (task: MasterNodeTreeTask, fieldKey?: string) => void
  onClose: () => void
  onNewTaskChange: (draft: NewTaskDraft) => void
  onRequestClose: () => void
  people: ReturnType<typeof useMentionPeople>
  projectId: string
  readOnlyReason: string
}) {
  const cardRef = useRef<HTMLElement>(null)
  useEffect(() => { cardRef.current?.focus() }, [])
  const create = useIssueCommand('task', async (draft: MasterNodeTreeTaskDraft) => {
    const body = {
      type: draft.type,
      title: draft.title,
      owner_id: draft.ownerId,
      due: draft.due,
      fields: draft.fields,
    }
    return commands.run('task', issue.id, body, (operationId) => feature.createTask!({
      projectId,
      issueId: issue.id,
      command: body,
      operationId,
    }))
  }, {
    blocked: () => !canWork || !feature.createTask,
    onDone: (answer) => { onChanged(answer); onNewTaskChange(EMPTY_TASK); onClose() },
  })
  const task = mode.kind === 'task'
    ? (issue.tasks ?? []).find((candidate) => candidate.id === mode.taskId) ?? null
    : null
  return (
    <section
      aria-label={mode.kind === 'new' ? 'New task' : `${task?.title ?? 'Task'} task`}
      className="k-mnt-side-card k-mnt-stage-task"
      data-level="4"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onRequestClose()
      }}
      onPointerDown={(event) => event.stopPropagation()}
      ref={cardRef}
      tabIndex={-1}
    >
      <span aria-hidden="true" className="k-mnt-stage-work__join" />
      <button aria-label="Close the task" className="k-mnt-stage-work__port" onClick={onRequestClose} type="button" />
      {mode.kind === 'new' ? (
        <StageNewTaskForm
          busy={create.pending}
          draft={newTask}
          error={create.line}
          onCancel={onRequestClose}
          onChange={(draft) => { create.clearLine(); onNewTaskChange(draft) }}
          onSave={(draft) => { void create.run(draft) }}
          people={people}
          selfId={taskSelfId(feature.identity.ownerKey)}
        />
      ) : task ? (
        <StageTaskDetail
          canWork={canWork}
          commands={commands}
          feature={feature}
          issue={issue}
          onChanged={onChanged}
          onClose={onClose}
          people={people}
          projectId={projectId}
          readOnlyReason={readOnlyReason}
          task={task}
        />
      ) : (
        <div className="k-mnt-stage-task__body">Task unavailable.</div>
      )}
    </section>
  )
}

export interface MasterNodeTreeStageIssueProps {
  canWork: boolean
  commands?: IssueCommandIdentities
  feature: MasterNodeTreeIssueFeaturePort
  initialCloseAsk?: boolean
  issueId: string
  onClose: () => void
  onOpenComments: () => void
  registerLeaveGuard?: (guard: ((after: () => void) => void) | null) => void
  partId: string
  projectId: string
  readOnlyReason: string
  shownDraft: boolean
}

/** Level 3 works one Issue; its nested card is level 4 and works one task. */
export function MasterNodeTreeStageIssue({
  canWork,
  commands: suppliedCommands,
  feature,
  initialCloseAsk = false,
  issueId,
  onClose,
  onOpenComments,
  registerLeaveGuard,
  partId,
  projectId,
  readOnlyReason,
  shownDraft,
}: MasterNodeTreeStageIssueProps) {
  const queryClient = useQueryClient()
  const [ownCommands] = useState(() => createIssueCommandIdentities())
  const commands = suppliedCommands ?? ownCommands
  const levelRef = useRef<HTMLElement>(null)
  const [closeAsk, setCloseAsk] = useState(initialCloseAsk)
  const [outcome, setOutcome] = useState('')
  const [level4, setLevel4] = useState<{ kind: 'new' } | { kind: 'task'; taskId: string } | null>(null)
  const [newTask, setNewTask] = useState<NewTaskDraft>(EMPTY_TASK)
  const [deleteAsk, setDeleteAsk] = useState(false)
  const [discardAsk, setDiscardAsk] = useState(false)
  const [discardAnchor, setDiscardAnchor] = useState<{ left: number; top: number } | null>(null)
  const afterDiscard = useRef<(() => void) | null>(null)
  const level4Origin = useRef<HTMLButtonElement | null>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  const issueActionHold = useRef(false)
  const people = useMentionPeople(feature.identity.organizationId)
  useEffect(() => { levelRef.current?.focus() }, [])
  const detail = useQuery({
    enabled: Boolean(feature.readIssue),
    queryKey: masterNodeTreeIssueDetailKey(issueId),
    queryFn: ({ signal }) => feature.readIssue!({ issueId, ...ISSUE_DETAIL_READ, signal }),
    retry: false,
    staleTime: 30_000,
  })
  const issue = detail.data ?? null
  const refreshLists = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: masterNodeTreePartCollaborationKeyPrefix(projectId, partId) }),
    queryClient.invalidateQueries({ queryKey: viewerIssueListKeyPrefix(projectId, partId) }),
  ])
  const holdIssue = (next: MasterNodeTreeIssueProjection) => {
    queryClient.setQueryData(masterNodeTreeIssueDetailKey(issueId), next)
  }
  const holdTask = (task: MasterNodeTreeTask, fieldKey?: string) => {
    queryClient.setQueryData<MasterNodeTreeIssueProjection>(
      masterNodeTreeIssueDetailKey(issueId),
      (current) => current
        ? fieldKey ? patchTaskField(current, task, fieldKey) : patchTask(current, task)
        : current,
    )
    void refreshLists()
  }
  const refusal = useCallback(async (
    error: unknown,
    verb: Parameters<typeof issueRefusalLine>[1],
  ) => {
    if (issueRefusalIsStale(error)) {
      await Promise.all([
        detail.refetch(),
        queryClient.refetchQueries({
          queryKey: masterNodeTreePartCollaborationKeyPrefix(projectId, partId),
          type: 'active',
        }),
      ])
    }
    return issueRefusalLine(error, verb)
  }, [detail, partId, projectId, queryClient])
  const workable = Boolean(issue && canWork && !issueIsClosed(issue) && !issue.archived_at)
  const closeIssue = useIssueCommand('close', async (text: string) => {
    const body = { outcome: text.trim() || null, expectedVersion: issue!.updated_at }
    return commands.run('close', issue!.id, body, (operationId) => feature.setStatus({
      projectId,
      issueId: issue!.id,
      status: 'resolved',
      ...(text.trim() ? { statusMessage: text.trim() } : {}),
      expectedVersion: issue!.updated_at,
      operationId,
    }))
  }, {
    blocked: () => !workable || !issue,
    hold: issueActionHold,
    onDone: (answer) => { holdIssue(answer); void refreshLists(); onClose() },
    word: refusal,
  })
  const carry = useIssueCommand('carry', async (on: boolean) => commands.run(
    'carry', issue!.id, { on }, (operationId) => feature.carry!({
      projectId,
      issueId: issue!.id,
      on,
      operationId,
    }),
  ), {
    blocked: () => !workable || shownDraft || !feature.carry,
    hold: issueActionHold,
    onDone: (answer) => { holdIssue(answer); void refreshLists() },
  })
  const archive = useIssueCommand('archive', async () => {
    const body = { expectedVersion: issue!.updated_at }
    return commands.run('archive', issue!.id, body, (operationId) => feature.archive({
      projectId,
      issueId: issue!.id,
      expectedVersion: issue!.updated_at,
      operationId,
    }))
  }, {
    blocked: () => !workable || !issue,
    hold: issueActionHold,
    onDone: (answer) => {
      const before = issue!.task_counts
      holdIssue(answer)
      void refreshLists()
      onClose()
      toast.success(issueArchivedLine(issueArchiveScrapped(before, answer.task_counts)), {
        duration: ISSUE_ARCHIVE_UNDO_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            const body = { expectedVersion: answer.updated_at }
            void commands.run('restore', answer.id, body, (operationId) => feature.restore({
              projectId,
              issueId: answer.id,
              expectedVersion: answer.updated_at,
              operationId,
            })).then((restored) => {
              holdIssue(restored)
              void refreshLists()
            }).catch((error) => toast.error(issueRefusalLine(error, 'restore')))
          },
        },
      })
    },
    word: refusal,
  })
  const deleteIssue = useIssueCommand('delete', async () => commands.run(
    'delete', issue!.id, null, async (operationId) => {
      try {
        await feature.delete({ projectId, issueId: issue!.id, operationId })
      } catch (error) {
        if (!issueRefusalIsGone(error)) throw error
      }
      return true
    },
  ), {
    blocked: () => !canWork || !issue,
    hold: issueActionHold,
    onDone: () => {
      queryClient.removeQueries({ queryKey: masterNodeTreeIssueDetailKey(issueId) })
      void refreshLists()
      setDeleteAsk(false)
      onClose()
    },
  })
  const tasks = issue?.tasks ?? []
  const openTasks = tasks.filter((task) => task.state === 'open').length
  const deleteTaskTotal = issue?.task_counts
    ? issue.task_counts.open + issue.task_counts.completed + issue.task_counts.scrapped
    : 0
  const deleteTaskTitles = tasks.map((task) => task.title).filter(Boolean)
  const deleteComments = issue?.message_count ?? 0
  const deleteTitle = deleteComments
    ? `Delete this issue and its ${deleteComments} ${deleteComments === 1 ? 'comment' : 'comments'}?`
    : 'Delete this issue?'
  const deleteTaskLead = deleteTaskTotal === 1
    ? 'Its 1 task goes with it'
    : `Its ${deleteTaskTotal} tasks go with it`
  const deleteTaskLine = deleteTaskTitles.length
    ? `${deleteTaskLead}: ${deleteTaskTitles.join(' · ')}.`
    : `${deleteTaskLead}.`
  const allDone = workable
    && tasks.length > 0
    && openTasks === 0
    && tasks.some((task) => task.state === 'completed')
  const optionalOutcome = issue?.thread_type === 'note'
  const [outcomeGap, setOutcomeGap] = useState<string | null>(null)
  const commitClose = () => {
    if (!optionalOutcome && !outcome.trim()) { setOutcomeGap('Add some text.'); return }
    setOutcomeGap(null)
    void closeIssue.run(outcome)
  }
  const closeLevel4 = () => {
    setLevel4(null)
    queueMicrotask(() => {
      if (level4Origin.current?.isConnected) level4Origin.current.focus()
    })
  }
  const requestTransition = useCallback((after: () => void) => {
    if (level4?.kind === 'new' && taskDraftDirty(newTask)) {
      afterDiscard.current = after
      const taskCard = levelRef.current?.querySelector<HTMLElement>('[data-level="4"]')
      const box = taskCard?.getBoundingClientRect()
      setDiscardAnchor(box ? {
        left: box.left + box.width / 2,
        top: box.top + box.height / 2,
      } : null)
      setDiscardAsk(true)
      return
    }
    after()
  }, [level4, newTask])
  const requestLevel4Close = () => requestTransition(closeLevel4)
  useEffect(() => {
    registerLeaveGuard?.(requestTransition)
    return () => registerLeaveGuard?.(null)
  }, [registerLeaveGuard, requestTransition])
  return (
    <section
      aria-label={issue ? `${issue.title} tasks` : 'Issue tasks'}
      className="k-mnt-region k-mnt-stage-work"
      data-level="3"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        if (level4) { requestLevel4Close(); return }
        if (closeAsk) { setCloseAsk(false); setOutcome(''); closeIssue.clearLine(); return }
        onClose()
      }}
      onPointerDown={(event) => event.stopPropagation()}
      ref={levelRef}
      tabIndex={-1}
    >
      <span aria-hidden="true" className="k-mnt-stage-work__join" />
      <button aria-label="Close the tasks" className="k-mnt-stage-work__port" onClick={() => requestTransition(onClose)} type="button" />
      {level4 ? (
        <button aria-label="Close the task" className="k-mnt-stage-work__port k-mnt-stage-work__port--right" onClick={requestLevel4Close} type="button" />
      ) : null}
      <header className="k-mnt-region__head k-mnt-stage-work__head">
        <span className="k-mnt-stage-work__heading">{issue?.title ?? 'Issue'}</span>
        {issue ? (
          <button className="k-mnt-stage-work__comments" onClick={() => requestTransition(onOpenComments)} title="Open comments in the side card" type="button">
            <KyumiIcon aria-hidden="true" name="thread" />
            <span>{issue.message_count}</span>
          </button>
        ) : null}
      </header>
      <div className="k-mnt-region__body k-mnt-stage-work__body">
        {detail.isPending ? (
          <p className="k-mnt-stage-work__note" role="status">Loading issue…</p>
        ) : detail.isError || !issue ? (
          <p className="k-mnt-stage-work__note" role="alert">
            Issue could not be loaded.
            <button className="k-mnt-stage-issues__retry" onClick={() => void detail.refetch()} type="button">Try again</button>
          </p>
        ) : (
          <>
            {closeAsk ? (
              <form className="k-mnt-stage-work__close" onSubmit={(event) => { event.preventDefault(); commitClose() }}>
                <div className="k-mnt-stage-work__close-head">
                  <KyumiIcon aria-hidden="true" name="check" />
                  <span>Closing this issue</span>
                </div>
                {openTasks > 0 ? (
                  <span className="k-mnt-stage-work__close-tasks">
                    {openTasks === 1 ? '1 task still open · it will be scrapped' : `${openTasks} tasks still open · they will be scrapped`}
                  </span>
                ) : null}
                <input
                  autoFocus
                  aria-label="Outcome"
                  className="k-input"
                  onChange={(event) => { setOutcome(event.target.value); setOutcomeGap(null); closeIssue.clearLine() }}
                  placeholder={optionalOutcome ? 'How did it end? (optional)' : 'How did it end?'}
                  value={outcome}
                />
                {closeIssue.line || outcomeGap ? <p className="k-mnt-stage-work__refusal" role="alert">{closeIssue.line || outcomeGap}</p> : null}
                <div className="k-mnt-stage-work__close-actions">
                  <KyumiButton disabled={closeIssue.pending} onClick={() => { setCloseAsk(false); setOutcome(''); closeIssue.clearLine() }} variant="ghost">Cancel</KyumiButton>
                  <KyumiButton aria-busy={closeIssue.pending || undefined} aria-disabled={closeIssue.pending || undefined} type="submit" variant="primary">Close</KyumiButton>
                </div>
              </form>
            ) : null}
            {tasks.map((task) => (
              <StageTaskRow
                key={task.id}
                onOpen={(origin) => requestTransition(() => {
                  level4Origin.current = origin
                  setCloseAsk(false)
                  setLevel4({ kind: 'task', taskId: task.id })
                })}
                selected={level4?.kind === 'task' && level4.taskId === task.id}
                task={task}
              />
            ))}
            {tasks.length === 0 && !closeAsk ? <p className="k-mnt-stage-work__note">No tasks yet</p> : null}
            {allDone && !closeAsk ? (
              <div className="k-mnt-stage-work__all-done">
                <KyumiIcon aria-hidden="true" name="check" />
                <span>All done</span>
                <span>·</span>
                <button onClick={() => requestTransition(() => setCloseAsk(true))} type="button">Close with an outcome</button>
              </div>
            ) : null}
          </>
        )}
      </div>
      {issue && workable && !closeAsk ? (
        <footer className="k-mnt-region__foot k-mnt-stage-work__foot">
          <button className="k-mnt-stage-work__add" onClick={(event) => {
            const origin = event.currentTarget
            requestTransition(() => {
              level4Origin.current = origin
              setNewTask(EMPTY_TASK)
              setLevel4({ kind: 'new' })
            })
          }} type="button">
            <KyumiIcon aria-hidden="true" name="plus" />
            Task
          </button>
          <KyumiMenu>
            <KyumiMenuTrigger aria-label="Issue actions" className="k-button k-button--ghost k-icon-button" type="button">
              <KyumiIcon name="more" />
            </KyumiMenuTrigger>
            <KyumiMntMenuContent align="end" side="top">
              {!shownDraft && feature.carry ? (
                <KyumiMenuItem onClick={() => { carry.clearLine(); void carry.run(!issue.carry) }}>
                  {issue.carry ? 'Unmark' : 'Carry forward'}
                </KyumiMenuItem>
              ) : null}
              <KyumiMenuItem onClick={() => requestTransition(() => { archive.clearLine(); void archive.run() })}>Archive</KyumiMenuItem>
              <KyumiMenuItem className="s-danger" onClick={() => requestTransition(() => setDeleteAsk(true))}>Delete…</KyumiMenuItem>
            </KyumiMntMenuContent>
          </KyumiMenu>
          {carry.line || archive.line ? <p className="k-mnt-stage-work__foot-line" role="alert">{carry.line || archive.line}</p> : null}
        </footer>
      ) : issue && !closeAsk ? (
        <footer className="k-mnt-region__foot k-mnt-stage-work__read-only">
          {issue.archived_at ? 'Archived · read only' : issueIsClosed(issue) ? 'Closed · read only · Reopen on the row' : readOnlyReason}
        </footer>
      ) : null}
      {issue && level4 ? (
        <StageTaskCard
          canWork={canWork}
          commands={commands}
          feature={feature}
          issue={issue}
          key={level4.kind === 'new' ? 'new' : `task:${level4.taskId}`}
          mode={level4}
          newTask={newTask}
          onChanged={holdTask}
          onClose={closeLevel4}
          onNewTaskChange={setNewTask}
          onRequestClose={requestLevel4Close}
          people={people}
          projectId={projectId}
          readOnlyReason={readOnlyReason}
        />
      ) : null}
      <Dialog
        open={discardAsk}
        onOpenChange={(open) => {
          if (!open) {
            afterDiscard.current = null
            setDiscardAnchor(null)
          }
          setDiscardAsk(open)
        }}
      >
        <KyumiMntDialogContent
          aria-describedby={undefined}
          className="k-mnt-compact-dialog k-mnt-stage-task-guard"
          initialFocus={keepEditingRef}
          role="alertdialog"
          showCloseButton={false}
          style={discardAnchor ?? undefined}
        >
          <DialogHeader className="k-mnt-compact-dialog__header">
            <DialogTitle className="k-mnt-compact-dialog__title">Discard this task?</DialogTitle>
            <DialogDescription className="sr-only">The task form has unsaved changes.</DialogDescription>
          </DialogHeader>
          <footer className="k-mnt-compact-dialog__footer">
            <KyumiButton
              onClick={() => {
                const after = afterDiscard.current
                afterDiscard.current = null
                setDiscardAsk(false)
                setDiscardAnchor(null)
                setNewTask(EMPTY_TASK)
                closeLevel4()
                after?.()
              }}
              variant="ghost"
            >
              Discard
            </KyumiButton>
            <KyumiButton ref={keepEditingRef} onClick={() => {
              afterDiscard.current = null
              setDiscardAsk(false)
              setDiscardAnchor(null)
            }} variant="primary">Keep editing</KyumiButton>
          </footer>
        </KyumiMntDialogContent>
      </Dialog>
      {issue ? (
        <Dialog open={deleteAsk} onOpenChange={(open) => { if (!deleteIssue.pending) setDeleteAsk(open) }}>
          <KyumiMntDialogContent className="k-mnt-compact-dialog" showCloseButton={false} tone="destructive">
            <DialogHeader className="k-mnt-compact-dialog__header">
              <DialogTitle className="k-mnt-compact-dialog__title">{deleteTitle}</DialogTitle>
              <DialogDescription className="sr-only">{issue.title}</DialogDescription>
              {deleteTaskTotal > 0 ? (
                <p className="k-mnt-compact-dialog__subtitle k-mnt-side-card__delete-tasks">
                  {deleteTaskLine}
                </p>
              ) : null}
              <p className="k-mnt-compact-dialog__subtitle">
                This can’t be undone. Archiving keeps it and takes it out of the list.
              </p>
            </DialogHeader>
            <p className="k-mnt-compact-dialog__error" role="alert">{deleteIssue.line}</p>
            <footer className="k-mnt-compact-dialog__footer">
              <KyumiButton disabled={deleteIssue.pending} onClick={() => setDeleteAsk(false)} variant="ghost">Cancel</KyumiButton>
              <KyumiButton aria-busy={deleteIssue.pending || undefined} aria-disabled={deleteIssue.pending || undefined} onClick={() => { if (!deleteIssue.pending) void deleteIssue.run() }} variant="danger">
                {deleteIssue.pending ? 'Deleting…' : 'Delete issue'}
              </KyumiButton>
            </footer>
          </KyumiMntDialogContent>
        </Dialog>
      ) : null}
    </section>
  )
}
