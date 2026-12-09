import { useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { projectTreeKey } from '@/features/_shared'
import type {
  DfmReviewStatus,
  ReviewDecision,
  ReviewSession,
  ReviewStatus,
  ReviewUnresolvedIssueSnapshot,
  ReviewWorkspaceBundle,
  User,
} from '@/types'
import type { Database } from '@/types/database'
import {
  completeReviewReviewer,
  fetchProjectReviews,
  fetchReview,
  fetchReviewWorkspace,
  finalizeReviewDecision,
  reviewCommandIntentKey,
  stableReviewCommandIdentity,
  type ReviewCommandIdentity,
  type ReviewProjectionWire,
  type ReviewWorkspaceWire,
} from './review-runtime-client'

const emptyUnresolvedSnapshot: ReviewUnresolvedIssueSnapshot = {
  total: 0,
  by_status: {},
  by_priority: {},
  by_status_priority: [],
}

function normalizeCountMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .map(([key, count]) => [key, typeof count === 'number' ? count : Number(count)])
      .filter(([, count]) => Number.isFinite(count)),
  ) as Record<string, number>
}

function normalizeUnresolvedSnapshot(value: unknown): ReviewUnresolvedIssueSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyUnresolvedSnapshot
  const snapshot = value as Record<string, unknown>
  const byStatusPriority = Array.isArray(snapshot.by_status_priority)
    ? snapshot.by_status_priority.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
        const row = entry as Record<string, unknown>
        const count = typeof row.count === 'number' ? row.count : Number(row.count)
        if (!row.workflow_status || !row.priority || !Number.isFinite(count)) return []
        return [{
          workflow_status: String(row.workflow_status) as ReviewUnresolvedIssueSnapshot['by_status_priority'][number]['workflow_status'],
          priority: String(row.priority) as ReviewUnresolvedIssueSnapshot['by_status_priority'][number]['priority'],
          count,
        }]
      })
    : []

  const total = typeof snapshot.total === 'number' ? snapshot.total : Number(snapshot.total ?? 0)

  return {
    total: Number.isFinite(total) ? total : 0,
    by_status: normalizeCountMap(snapshot.by_status) as ReviewUnresolvedIssueSnapshot['by_status'],
    by_priority: normalizeCountMap(snapshot.by_priority) as ReviewUnresolvedIssueSnapshot['by_priority'],
    by_status_priority: byStatusPriority,
  }
}

type ReviewUserWire = NonNullable<ReviewProjectionWire['reviewers']>[number]
type ReviewDecisionWire = NonNullable<ReviewProjectionWire['decision']>

function mapReviewUser(profile: ReviewUserWire): User {
  if (!profile.created_at) {
    throw new Error('The review service returned a participant without a creation timestamp.')
  }
  return {
    id: profile.id,
    email: profile.email,
    full_name: profile.full_name,
    avatar_url: profile.avatar_url ?? undefined,
    created_at: profile.created_at,
  }
}

function mapReviewDecisionWire(row: ReviewDecisionWire): ReviewDecision {
  return {
    id: row.id,
    review_session_id: row.review_session_id,
    project_id: row.project_id,
    checkin_id: row.checkin_id,
    decided_by: row.decided_by,
    decided_at: row.decided_at,
    outcome: row.outcome,
    decision_note: row.decision_note,
    unresolved_issue_snapshot: normalizeUnresolvedSnapshot(row.unresolved_issue_snapshot),
    unresolved_issue_acknowledged: row.unresolved_issue_acknowledged,
    created_at: row.created_at,
    updated_at: row.updated_at,
    decided_by_user: row.decided_by_user
      ? mapReviewUser(row.decided_by_user)
      : row.decided_by_user,
  }
}

function mapReviewProjection(row: ReviewProjectionWire): ReviewSession {
  const reviewers = (row.reviewers ?? []).map(mapReviewUser)
  return {
    id: row.id,
    project_id: row.project_id,
    checkin_id: row.checkin_id ?? null,
    title: row.title,
    session_type: row.session_type,
    status: row.status,
    created_by: row.created_by ?? undefined,
    requested_at: row.requested_at,
    due_at: row.due_at ?? undefined,
    context_note: row.context_note ?? undefined,
    engineering_context: row.engineering_context ?? null,
    closed_at: row.closed_at ?? undefined,
    created_at: row.created_at,
    updated_at: row.updated_at,
    assignees: (row.assignees ?? row.reviewers ?? []).map(mapReviewUser),
    reviewers,
    watchers: (row.watchers ?? []).map(mapReviewUser),
    decision: row.decision ? mapReviewDecisionWire(row.decision) : row.decision,
    completion_summary: row.completion_summary ?? undefined,
    feedback_count: row.feedback_count ?? 0,
  } as ReviewSession
}

function mapReviewWorkspace(result: ReviewWorkspaceWire): ReviewWorkspaceBundle {
  const workspace = result as unknown as ReviewWorkspaceBundle
  return {
    ...workspace,
    session: mapReviewProjection(result.session),
    package_files: workspace.package_files ?? [],
    participants: {
      ...workspace.participants,
      reviewers: workspace.participants.reviewers ?? [],
      watchers: workspace.participants.watchers ?? [],
    },
    capabilities: {
      ...workspace.capabilities,
      project_permissions: workspace.capabilities.project_permissions ?? [],
    },
    decision: result.decision ? mapReviewDecisionWire(result.decision) : result.decision,
    unresolved_issue_snapshot: result.unresolved_issue_snapshot
      ? normalizeUnresolvedSnapshot(result.unresolved_issue_snapshot)
      : undefined,
  }
}

export function useReviewSessions(projectId: string | undefined) {
  return useQuery({
    queryKey: ['review-sessions', projectId],
    enabled: !!projectId,
    queryFn: async ({ signal }): Promise<ReviewSession[]> => {
      const reviews = await fetchProjectReviews({ projectId: projectId!, signal })
      return reviews.map(mapReviewProjection)
    },
  })
}

export function useReviewSession(sessionId: string | undefined) {
  return useQuery({
    queryKey: ['review-sessions', 'detail', sessionId],
    enabled: !!sessionId,
    queryFn: async ({ signal }): Promise<ReviewSession> => {
      return mapReviewProjection(await fetchReview(sessionId!, signal))
    },
  })
}

export function useReviewWorkspaceBundle(reviewId: string | undefined) {
  return useQuery({
    queryKey: ['review-workspace', reviewId],
    enabled: !!reviewId,
    queryFn: async ({ signal }): Promise<ReviewWorkspaceBundle> => {
      return mapReviewWorkspace(await fetchReviewWorkspace(reviewId!, signal))
    },
  })
}

export function useCompleteReviewSession() {
  const queryClient = useQueryClient()
  const identitiesRef = useRef(new Map<string, ReviewCommandIdentity>())

  return useMutation({
    mutationFn: async (input: { sessionId: string; projectId?: string }) => {
      const intentKey = reviewCommandIntentKey('review.complete', {
        sessionId: input.sessionId,
      })
      const data = mapReviewProjection(await completeReviewReviewer({
        reviewId: input.sessionId,
        identity: stableReviewCommandIdentity(identitiesRef.current, intentKey),
      }))
      identitiesRef.current.delete(intentKey)
      return { data, sessionId: input.sessionId, projectId: input.projectId }
    },
    onSuccess: ({ sessionId, projectId }) => {
      queryClient.invalidateQueries({ queryKey: ['review-workspace', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['review-sessions', 'detail', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['review-sessions'] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      queryClient.invalidateQueries({ queryKey: ['activity'] })
      if (projectId) {
        queryClient.invalidateQueries({ queryKey: ['dfm-items', projectId] })
      }
    },
  })
}

export function useFinalizeReviewDecision() {
  const queryClient = useQueryClient()
  const identitiesRef = useRef(new Map<string, ReviewCommandIdentity>())

  return useMutation({
    mutationFn: async (input: {
      sessionId: string
      projectId?: string
      outcome: Database['public']['Enums']['review_decision_outcome']
      decisionNote: string
      unresolvedIssueAcknowledged: boolean
    }) => {
      const command = {
        outcome: input.outcome,
        decision_note: input.decisionNote,
        unresolved_issue_acknowledged: input.unresolvedIssueAcknowledged,
      }
      const intentKey = reviewCommandIntentKey('review.finalize', {
        sessionId: input.sessionId,
        command,
      })
      const data = mapReviewProjection(await finalizeReviewDecision({
        reviewId: input.sessionId,
        command,
        identity: stableReviewCommandIdentity(identitiesRef.current, intentKey),
      }))
      identitiesRef.current.delete(intentKey)
      // The caller's project id, or the review's own. The caller reads it from
      // the route where it is typed optional, while the response always carries
      // it — and without one the invalidations below have nothing to narrow to
      // and would have to fall back to sweeping every Part.
      return {
        data,
        sessionId: input.sessionId,
        projectId: input.projectId ?? data.project_id,
      }
    },
    onSuccess: ({ sessionId, projectId }) => {
      queryClient.invalidateQueries({ queryKey: ['review-workspace', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['review-sessions', 'detail', sessionId] })
      queryClient.invalidateQueries({ queryKey: ['review-sessions'] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      queryClient.invalidateQueries({ queryKey: ['activity'] })
      if (projectId) {
        queryClient.invalidateQueries({ queryKey: ['dfm-items', projectId] })
      }
      // The decision applies the linked node's lifecycle transition (released /
      // back to work). This named the bare `['part-tree']` namespace until the
      // key factories moved to the kernel — honest, because the namespace is a
      // prefix of both key shapes, but also a prefix of every Part's detail,
      // and the containment tree now carries every Part's revision history.
      // One decision would have refetched all of it.
      //
      // Which Part's node moved is not known here — the mutation takes a
      // session id, not a part id — so this drops the containment tree only.
      // The `part-tree.changed` the decision emits names the Part in
      // `affected_part_ids`, which covers its detail pane within the round trip.
      queryClient.invalidateQueries({ queryKey: projectTreeKey(projectId) })
      queryClient.invalidateQueries({ queryKey: ['version-display'] })
    },
  })
}

export function useDfmReviewStatus(projectId: string | undefined): {
  dfmReviewStatus: DfmReviewStatus
  isLoading: boolean
  latestReview: ReviewSession | undefined
} {
  const { data: sessions, isLoading: sessionsLoading } = useReviewSessions(projectId)
  const latestReview = sessions?.[0]
  const threadCount = (latestReview as (ReviewSession & { feedback_count?: number }) | undefined)
    ?.feedback_count ?? 0
  const isLoading = sessionsLoading

  if (!sessions?.length) {
    return { dfmReviewStatus: 'idle', isLoading, latestReview: undefined }
  }

  if (latestReview!.status === 'in_review' && (threadCount ?? 0) > 0) {
    return { dfmReviewStatus: 'submitted', isLoading, latestReview }
  }

  const statusMap: Record<ReviewStatus, DfmReviewStatus> = {
    draft: 'idle',
    open: 'requested',
    in_review: 'in_review',
    closed: 'completed',
  }

  return {
    dfmReviewStatus: statusMap[latestReview!.status],
    isLoading,
    latestReview,
  }
}
