import { useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'

import { TaskDetailTakeover, TakeoverHeader } from '../../side-card/components/SideCardTakeovers'
import { TaskForm, TaskTile } from '../../side-card/components/SideCardTaskSurfaces'
import { focusListReturn } from '../../issue-detail/issue-focus'
import type { MentionPerson } from '../../side-card/lib/mentions'
import {
  taskFilterEmpty,
  taskSelfId,
  tasksInFilter,
  type MasterNodeTreeTask,
  type MasterNodeTreeTaskFilter,
} from '../../side-card/lib/tasks'
import { useViewerIssueTasks, type ViewerIssueTaskSource } from '../use-viewer-issue-tasks'
import type { ViewerIssueDiscussionSession } from '../../issue-detail/use-selected-issue'

type Surface = { kind: 'list' } | { kind: 'create' } | { kind: 'detail'; taskId: string }
const FILTERS = ['all', 'scrapped', 'completed'] as const

export function ViewerIssueTasks({ discussion, footLead, footLeadOnly = false, issue, people }: {
  discussion: ViewerIssueDiscussionSession
  /** Shown directly above + Task in the list's foot, and nowhere else. */
  footLead?: ReactNode
  /**
   * The Issue's close ask stands in for + Task under the list: the foot
   * keeps only its lead, or goes when it has none.
   */
  footLeadOnly?: boolean
  issue: ViewerIssueTaskSource
  people: readonly MentionPerson[] | undefined
}) {
  const tasks = useViewerIssueTasks({ discussion, issue })
  const [filter, setFilter] = useState<MasterNodeTreeTaskFilter>('all')
  const [surface, setSurface] = useState<Surface>({ kind: 'list' })
  const [completedOpen, setCompletedOpen] = useState(true)
  const [outsideFilterTaskId, setOutsideFilterTaskId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const returnPoint = useRef<{ scrollTop: number; taskId: string | null } | null>(null)
  const reveal = useRef<string | null>(null)
  const surfaceGeneration = useRef(0)
  // A task's surface giving way puts the focus on that task's row, or on
  // + Task for a form that made none, never on the page (DF11).
  const focusAfter = useRef<{ taskId: string | null } | null>(null)

  const counts = tasks.counts ?? { open: 0, completed: 0, scrapped: 0 }
  const total = counts.open + counts.completed + counts.scrapped
  const all = tasks.tasks as readonly MasterNodeTreeTask[]
  const selected = surface.kind === 'detail' ? all.find((task) => task.id === surface.taskId) ?? null : null

  useLayoutEffect(() => {
    if (surface.kind !== 'list') return
    const list = listRef.current
    const point = returnPoint.current
    if (list && point) {
      list.scrollTop = point.scrollTop
      const row = point.taskId ? [...list.querySelectorAll<HTMLElement>('[data-viewer-task-id]')]
        .find((item) => item.dataset.viewerTaskId === point.taskId) : null
      if (row) {
        const outer = list.getBoundingClientRect()
        const inner = row.getBoundingClientRect()
        if (inner.top < outer.top || inner.bottom > outer.bottom) row.scrollIntoView({ block: 'nearest' })
      }
      returnPoint.current = null
    }
    if (list && reveal.current) {
      const revealRow = [...list.querySelectorAll<HTMLElement>('[data-viewer-task-id]')]
        .find((item) => item.dataset.viewerTaskId === reveal.current)
      revealRow?.scrollIntoView({ block: 'nearest' })
      reveal.current = null
    }
    const after = focusAfter.current
    focusAfter.current = null
    const face = list?.closest<HTMLElement>('.mnt-viewer-issue-tasks') ?? null
    if (after && face) {
      const row = after.taskId ? [...face.querySelectorAll<HTMLElement>('[data-task-id]')]
        .find((item) => item.dataset.taskId === after.taskId) : null
      focusListReturn(row ?? face.querySelector<HTMLElement>('.mnt-viewer-issue-tasks__foot .k-mnt-side-card__add-thread'), face)
    }
  }, [surface])

  const navigate = (next: Surface) => {
    surfaceGeneration.current += 1
    setSurface(next)
  }
  const back = () => {
    if (surface.kind === 'detail' && selected) {
      if (filter === 'all' && selected.state === 'completed') setCompletedOpen(true)
      setOutsideFilterTaskId(filter === 'all' ? null : selected.id)
    }
    focusAfter.current = { taskId: surface.kind === 'detail' ? surface.taskId : null }
    navigate({ kind: 'list' })
  }
  if (surface.kind === 'create') {
    return <div className="mnt-viewer-issue-tasks">
      <TaskForm
        busy={tasks.creating || !tasks.workable}
        error={!tasks.workable ? tasks.disabledReason : tasks.createRefusal}
        head={<TakeoverHeader autoFocusBack={false} backLabel="Back to Tasks" onBack={back} title="New task" />}
        onCancel={back}
        onSave={(draft) => {
          const createGeneration = surfaceGeneration.current
          void tasks.create(draft).then((created) => {
            if (!created || surfaceGeneration.current !== createGeneration) return
            returnPoint.current = null
            reveal.current = created.id
            focusAfter.current = { taskId: created.id }
            setFilter('all')
            navigate({ kind: 'list' })
          })
        }}
        people={people ?? []}
        selfId={taskSelfId(discussion.actorId)}
      />
    </div>
  }
  if (surface.kind === 'detail' && selected) {
    return <div className="mnt-viewer-issue-tasks">
      <TaskDetailTakeover
        autoFocusBack={false}
        footNote={tasks.disabledReason ?? 'Task changes are unavailable.'}
        interaction={tasks.interaction}
        onBack={back}
        people={people ?? []}
        refusal={tasks.refusal}
        task={selected}
        workable={tasks.workable}
      />
    </div>
  }

  const shown = tasksInFilter(all, filter)
  const ordinary = filter === 'all' ? shown.filter((task) => task.state !== 'completed') : shown
  const completed = filter === 'all' ? shown.filter((task) => task.state === 'completed') : []
  const outsideFilterTask = filter === 'all' ? null : all.find((task) => (
    task.id === outsideFilterTaskId && !shown.some((shownTask) => shownTask.id === task.id)
  )) ?? null
  const openTask = (task: MasterNodeTreeTask) => {
    returnPoint.current = { scrollTop: listRef.current?.scrollTop ?? 0, taskId: task.id }
    setOutsideFilterTaskId(null)
    navigate({ kind: 'detail', taskId: task.id })
  }
  const moveFilter = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const next = (index + step + FILTERS.length) % FILTERS.length
    setOutsideFilterTaskId(null)
    setFilter(FILTERS[next]!)
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus()
  }
  const rows = (items: readonly MasterNodeTreeTask[]) => <ul className="mnt-viewer-issue-tasks__rows">
    {items.map((task) => <li data-viewer-task-id={task.id} key={task.id}>
      <TaskTile onOpen={() => openTask(task)} task={task} />
    </li>)}
  </ul>

  // With no task on the Issue there is nothing to count or filter: one quiet
  // line and + Task. The count and the filter come back with the first task.
  const empty = total === 0 && all.length === 0
  // + Task, or why the tasks cannot be worked; the close ask takes its place.
  const footVerb = footLeadOnly ? null : tasks.workable ? <KyumiButton className="k-mnt-side-card__add-thread"
    onClick={() => {
      tasks.clearCreateRefusal()
      returnPoint.current = { scrollTop: listRef.current?.scrollTop ?? 0, taskId: null }
      setOutsideFilterTaskId(null)
      navigate({ kind: 'create' })
    }}
    variant="secondary">+ Task</KyumiButton>
    : tasks.disabledReason ? <span role="status">{tasks.disabledReason}</span> : null
  return <section aria-label="Issue tasks" className="mnt-viewer-issue-tasks">
    {empty ? null : <header className="mnt-viewer-issue-tasks__head">
      <strong>{counts.completed} of {total} complete</strong>
      <div aria-label="Tasks shown"
        className="k-mnt-side-card__preview-switcher k-mnt-side-card__switcher--inline k-mnt-side-card__task-filter"
        role="radiogroup">
        {FILTERS.map((value, index) => {
          const count = value === 'all' ? total : counts[value]
          const label = value === 'all' ? 'All' : value === 'scrapped' ? 'Scrapped' : 'Completed'
          return <button
            aria-checked={filter === value}
            aria-label={`${label} ${count}`}
            // The app button lays the word and its count out with the
            // filter's gap, as the canvas side card's filter does.
            className="k-button k-button--ghost k-mnt-side-card__preview-tab"
            key={value}
            onClick={() => { setOutsideFilterTaskId(null); setFilter(value) }}
            onKeyDown={(event) => moveFilter(event, index)}
            role="radio"
            tabIndex={filter === value ? 0 : -1}
            type="button"
          >{label}<span className="k-mnt-side-card__count">{count}</span></button>
        })}
      </div>
    </header>}
    <div className="mnt-viewer-issue-tasks__list" ref={listRef}>
      {empty ? null : ordinary.length ? rows(ordinary) : filter !== 'all' ? <p>{taskFilterEmpty(filter)}</p> : null}
      {!empty && filter === 'all' && completed.length ? <details onToggle={(event) => setCompletedOpen(event.currentTarget.open)}
        open={completedOpen}>
        <summary>Completed ({completed.length})</summary>
        {rows(completed)}
      </details> : null}
      {!empty && outsideFilterTask ? <div>
        <p role="status">Selected task is now outside the {filter === 'completed' ? 'Completed' : 'Scrapped'} filter.</p>
        {rows([outsideFilterTask])}
      </div> : null}
      {empty || (!shown.length && filter === 'all')
        ? <p className="mnt-viewer-issue-tasks__empty">No tasks yet</p> : null}
    </div>
    {/* The foot renders nothing when it has nothing to hold (EF14). */}
    {footLead || footVerb ? <footer className="mnt-viewer-issue-tasks__foot">
      {footLead}
      {footVerb}
    </footer> : null}
  </section>
}
