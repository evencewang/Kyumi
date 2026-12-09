import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import { isCurrentAuthUser } from '@/lib/auth-identity'
import type { ThreadStatus, ThreadMessageType } from '@/types'
import type { AnnotationCategory } from '@/types'
import type { DbEnum } from '@/types'
import {
  createProjectIssue,
  raiseRevisionIssue,
  type IssueProjectionWire,
  type IssuePinSeverityWire,
  type ProjectIssueCommandWire,
} from '../transport'
import { invalidateProjectCommentTargets } from './project-comment-target-cache'

function isCurrentIssueUser(userId: string | null | undefined): userId is string {
  return isCurrentAuthUser(userId)
}

/**
 * Raises an Issue from a viewer tool (markup, GD&T, a 2D comment): on the
 * shown revision by its number when the viewer holds one
 * (`POST /parts/{id}/revisions/{n}/issues`), naming the shown draft so the
 * server refuses with `raise_on_revision`; else on the file alone or in a
 * review session (`POST /projects/{id}/issues`), which takes no mentions,
 * no tasks and no pin (21-issues-tasks F0). A review session's raise always
 * takes the project route, which keeps its session.
 */
export function useCreateIssueWithAnnotation(
  revisionScope?: { partId: string; revisionNumber: number | null; draftId?: string | null },
) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const initiatingUserId = user?.id ?? null

  return useMutation({
    mutationFn: async (input: {
      operation_id: string
      project_id: string
      file_version_id: string
      review_session_id?: string
      thread_type?: IssueProjectionWire['thread_type']
      severity: IssuePinSeverityWire
      title: string
      body?: string
      message_body?: string
      message_type?: ThreadMessageType
      annotation_page_number?: number
      annotation_shape?: DbEnum<'annotation_shape'>
      annotation_x?: number | null
      annotation_y?: number | null
      annotation_geometry?: Record<string, unknown>
      dfm_priority?: DbEnum<'issue_priority'>
      dfm_category?: AnnotationCategory
      dfm_location_label?: string
      dfm_pin_number?: number
      dfm_workflow_status?: ThreadStatus
    }) => {
      if (!isCurrentIssueUser(initiatingUserId)) {
        throw new Error('Your account changed. Please retry the annotation from the current workspace.')
      }
      if (!input.severity) throw new Error('Pick a severity before creating the Issue.')
      const command: ProjectIssueCommandWire = {
        file_version_id: input.file_version_id,
        thread_type: input.thread_type ?? 'note',
        title: input.title,
        severity: input.severity,
        body: input.body ?? '',
        message_body: input.message_body,
        message_type: 'comment',
        annotation_page_number: input.annotation_page_number ?? 1,
        annotation_shape: input.annotation_shape,
        annotation_x: input.annotation_x ?? undefined,
        annotation_y: input.annotation_y ?? undefined,
        annotation_geometry: input.annotation_geometry ?? {},
        priority: input.dfm_priority,
        category: input.dfm_category,
        location_label: input.dfm_location_label,
        pin_number: input.dfm_pin_number,
        workflow_status: 'open',
      }
      const revisionNumber = revisionScope?.revisionNumber ?? null
      const data = revisionScope && revisionNumber !== null && !input.review_session_id
        ? await raiseRevisionIssue({
            partId: revisionScope.partId,
            revisionNumber,
            operationId: input.operation_id,
            command: revisionScope.draftId ? { ...command, draft_id: revisionScope.draftId } : command,
          })
        : await createProjectIssue({
            projectId: input.project_id,
            operationId: input.operation_id,
            command: { ...command, review_session_id: input.review_session_id },
          })

      if (!isCurrentIssueUser(initiatingUserId)) {
        throw new Error('Your account changed. Please retry the annotation from the current workspace.')
      }
      return {
        ...data,
        projectId: input.project_id,
        issueId: data.id,
        dfmPinNumber: data.dfm_detail?.pin_number ?? undefined,
      }
    },
    onMutate: () => {
      if (!isCurrentIssueUser(initiatingUserId)) {
        throw new Error('Your account changed. Please retry the annotation from the current workspace.')
      }
      return { userId: initiatingUserId }
    },
    onSuccess: async ({ projectId, issueId }, _variables, context) => {
      if (!context?.userId || !isCurrentIssueUser(context.userId)) return
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['issues', projectId] }),
        queryClient.invalidateQueries({
          queryKey: ['dfm-items', projectId],
          predicate: (query) => query.queryKey.includes('__user__')
            && query.queryKey.includes(context.userId),
        }),
        queryClient.invalidateQueries({ queryKey: ['issue-messages', issueId] }),
        queryClient.invalidateQueries({ queryKey: ['annotations'] }),
        queryClient.invalidateQueries({ queryKey: ['review-sessions', projectId] }),
        invalidateProjectCommentTargets(queryClient, projectId, context.userId),
      ])
    },
  })
}
