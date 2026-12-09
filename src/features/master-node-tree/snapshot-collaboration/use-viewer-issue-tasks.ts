import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type {
  CompleteTaskCommandWire,
  NewTaskWire,
  TaskProjectionWire,
  UpdateTaskCommandWire,
} from '@/features/_shared'

import type { TaskDetailInteraction } from '../side-card/components/SideCardTakeovers'
import type { MasterNodeTreeTaskDraft } from '../side-card/components/SideCardTaskSurfaces'
import { createIssueCommandIdentities, type IssueCommandIdentities } from '../side-card/lib/command-identity'
import { issueRefusalLine, type MasterNodeTreeIssueRefusalVerb } from '../side-card/lib/issue-refusals'
import type { MasterNodeTreeTask } from '../side-card/lib/tasks'
import type { ViewerIssueDiscussionSession } from '../issue-detail/use-selected-issue'

export interface ViewerIssueTaskSource {
  id: string
  project_id: string | null
  status: string
  archived_at?: string | null
  tasks?: readonly MasterNodeTreeTask[] | null
  task_counts?: { open: number; completed: number; scrapped: number } | null
}

function taskCommand(draft: MasterNodeTreeTaskDraft): NewTaskWire {
  return {
    type: draft.type,
    title: draft.title,
    owner_id: draft.ownerId,
    due: draft.due,
    fields: draft.fields,
  }
}

function localRefusal(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

export function useViewerIssueTasks({ discussion, issue }: {
  discussion: ViewerIssueDiscussionSession
  issue: ViewerIssueTaskSource
}) {
  const queryClient = useQueryClient()
  const issueId = issue.id
  const projectId = issue.project_id ?? ''
  const organizationId = discussion.feature?.identity.organizationId ?? ''
  const scope = JSON.stringify([discussion.actorId, organizationId, projectId])
  const commandScope = useRef(scope)
  const commandsRef = useRef<IssueCommandIdentities | null>(null)
  if (!commandsRef.current || commandScope.current !== scope) {
    commandScope.current = scope
    commandsRef.current = createIssueCommandIdentities()
  }
  const commands = commandsRef.current
  const active = useRef({ selectionToken: discussion.selectionToken, canRead: discussion.canRead,
    canWrite: discussion.canWrite, archived: Boolean(issue.archived_at), closed: issue.status === 'closed'
      || issue.status === 'resolved' })
  const [creating, setCreating] = useState(false)
  const [createRefusal, setCreateRefusal] = useState<string | null>(null)
  const feature = discussion.feature
  const archived = Boolean(issue.archived_at)
  const closed = issue.status === 'closed' || issue.status === 'resolved'
  const hasCommands = Boolean(feature?.createTask && feature.updateTask && feature.completeTask
    && feature.scrapTask && feature.reopenTask)
  const workable = Boolean(discussion.canRead && discussion.canWrite && !archived && !closed && hasCommands)
  const disabledReason = archived
    ? 'This issue is archived. Restore it to work its tasks.'
    : closed
      ? 'This issue is closed. Reopen it to work its tasks.'
      : discussion.writeDisabledReason ?? (!hasCommands ? 'Task changes are unavailable.' : null)

  useLayoutEffect(() => {
    active.current = { selectionToken: discussion.selectionToken, canRead: discussion.canRead,
      canWrite: discussion.canWrite, archived, closed }
    return () => {
      if (active.current.selectionToken === discussion.selectionToken) {
        active.current = { ...active.current, selectionToken: '', canRead: false, canWrite: false }
      }
    }
  }, [archived, closed, discussion.canRead, discussion.canWrite, discussion.selectionToken])

  const current = useCallback((selectionToken: string) => {
    const now = active.current
    return now.selectionToken === selectionToken && now.canRead && now.canWrite && !now.archived && !now.closed
  }, [])

  // The session's detail key, at the selection the command was sent from.
  const detailKey = discussion.detailKey
  const refreshIssue = useCallback(async (selectionToken: string) => {
    if (!current(selectionToken)) return false
    await queryClient.invalidateQueries({
      exact: true,
      queryKey: detailKey(issueId, selectionToken),
      refetchType: 'active',
    })
    return current(selectionToken)
  }, [current, detailKey, issueId, queryClient])

  const authorityError = useCallback(() => {
    const now = active.current
    if (now.archived) return localRefusal('thread_archived', 'Archived issues cannot change tasks.')
    if (now.closed) return localRefusal('issue_closed', 'This issue is closed. Reopen it to work its tasks.')
    return localRefusal('thread_action_forbidden', discussion.writeDisabledReason
      ?? 'Task changes are unavailable.')
  }, [discussion.writeDisabledReason])
  const reportCommandRefusal = discussion.reportCommandRefusal

  const run = useCallback(async <T,>(verb: string, subjectId: string, body: unknown,
    send: (operationId: string) => Promise<T>): Promise<T> => {
    const selectionToken = discussion.selectionToken
    if (!current(selectionToken)) throw authorityError()
    let answer: T
    try {
      answer = await commands.run(verb, subjectId, body, send)
    } catch (error) {
      reportCommandRefusal?.(error, selectionToken)
      throw error
    }
    if (!current(selectionToken)) throw authorityError()
    try {
      await refreshIssue(selectionToken)
    } catch (error) {
      reportCommandRefusal?.(error, selectionToken)
      throw error
    }
    if (!current(selectionToken)) throw authorityError()
    return answer
  }, [authorityError, commands, current, discussion.selectionToken, refreshIssue, reportCommandRefusal])

  const create = useCallback(async (draft: MasterNodeTreeTaskDraft): Promise<TaskProjectionWire | null> => {
    if (!feature?.createTask || creating) return null
    const command = taskCommand(draft)
    setCreating(true)
    setCreateRefusal(null)
    try {
      return await run('task', issueId, command, (operationId) => feature.createTask!({
        projectId, issueId, command, operationId,
      }))
    } catch (error) {
      if (active.current.selectionToken === discussion.selectionToken) {
        setCreateRefusal(issueRefusalLine(error, 'task'))
      }
      return null
    } finally {
      if (active.current.selectionToken === discussion.selectionToken) setCreating(false)
    }
  }, [creating, discussion.selectionToken, feature, issueId, projectId, run])

  const interaction = useMemo<TaskDetailInteraction>(() => ({
    onUpdateTask: feature?.updateTask ? ({ taskId, command }: {
      taskId: string
      command: UpdateTaskCommandWire
    }) => run('edit-task', taskId, command, (operationId) => feature.updateTask!({
      projectId, taskId, command, operationId,
    })) : undefined,
    onCompleteTask: feature?.completeTask ? ({ taskId, command }: {
      taskId: string
      command?: CompleteTaskCommandWire
    }) => run('complete-task', taskId, command ?? null, (operationId) => feature.completeTask!({
      projectId, taskId, ...(command ? { command } : {}), operationId,
    })) : undefined,
    onScrapTask: feature?.scrapTask ? ({ taskId }: { taskId: string }) => (
      run('scrap-task', taskId, null, (operationId) => feature.scrapTask!({
        projectId, taskId, operationId,
      }))
    ) : undefined,
    onReopenTask: feature?.reopenTask ? ({ taskId, ownerId }: {
      taskId: string
      ownerId?: string | null
    }) => run('reopen-task', taskId, ownerId ?? null, (operationId) => feature.reopenTask!({
      projectId, taskId, ...(ownerId ? { ownerId } : {}), operationId,
    })) : undefined,
  }), [feature, projectId, run])

  const refusal = useCallback(async (error: unknown, verb: MasterNodeTreeIssueRefusalVerb) => (
    issueRefusalLine(error, verb)
  ), [])

  return {
    tasks: (issue.tasks ?? []) as readonly TaskProjectionWire[],
    counts: issue.task_counts,
    workable,
    disabledReason,
    creating,
    createRefusal,
    clearCreateRefusal: () => setCreateRefusal(null),
    create,
    interaction,
    refusal,
  }
}

export type ViewerIssueTasksSession = ReturnType<typeof useViewerIssueTasks>
