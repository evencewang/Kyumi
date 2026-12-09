import { useEffect, useMemo, useRef } from 'react'
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'

import {
  createSupabaseTransportAuthPort,
  partTreeKey,
  partTreeNamespace,
  projectPartsKey,
  projectTreeKey,
  runProjectEventStream,
  type DomainEventEnvelopeV1,
} from '@/features/_shared'
import {
  announceIssueDeleted,
  masterNodeTreeIssueDetailKey,
  masterNodeTreePartActivityKeyPrefix,
  masterNodeTreePartCollaborationKeyPrefix,
  masterNodeTreeProjectSummariesKeyPrefix,
  viewerProjectAccessKeyPrefix,
  viewerIssueListKeyPrefix,
} from '@/features/master-node-tree'
import { useOptionalOrganization } from '@/features/org-context'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

/**
 * The Rebuild events (contract §5, R157). Drafts, up-revs and issues name the
 * part they changed; the Queue and Inbox events name the person whose Queue or
 * Inbox moved; a project update refreshes the ordinary viewer's authoritative
 * access.
 */
export type RebuildEvent =
  | {
    type: 'draft.changed.v1' | 'uprev.changed.v1' | 'issue.changed.v1'
    projectId: string
    partId: string
    kind: string | null
    threadId: string | null
  }
  | { type: 'queue.changed.v1'; userId: string }
  /**
   * Self-scoped (activity-inbox D5): an item of this person's was written,
   * read or unread, or they marked all read. The payload names only them; the
   * Inbox read answers the rest.
   */
  | { type: 'inbox.changed.v1'; userId: string }
  | { type: 'project.updated.v1'; projectId: string }
  /**
   * A write on an open first revision's files (10-drafts B6) arrives as the coarse
   * structure event, kind `files_changed`, naming no part. The tree's own
   * hook refetches the structure; this one refetches the side card's families.
   */
  | { type: 'product-structure.changed.v1'; projectId: string; kind: 'files_changed' }

const PART_EVENTS = new Set(['draft.changed.v1', 'uprev.changed.v1', 'issue.changed.v1'])

/**
 * The Issue kinds that change its thread alone: a reply written, edited or
 * deleted moves no node, no revision and no open count, so the tree, the
 * project's Part list and the Part's own read are not read again for them
 * (5.24, batch-3 F3). The thread events keep the same line in the DFM hook
 * ("a thread event reconciles revision summaries but never the structure
 * graph"). The counts, the last edit, the lists and the reply thread still
 * refetch.
 */
const THREAD_ONLY_ISSUE_KINDS = new Set(['commented', 'comment_edited', 'comment_deleted'])

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function parseRebuildEvent(
  event: Pick<DomainEventEnvelopeV1, 'event_type' | 'project_id' | 'payload'>,
): RebuildEvent | null {
  if (event.event_type === 'queue.changed.v1') {
    const userId = text(event.payload.user_id)
    return userId ? { type: 'queue.changed.v1', userId } : null
  }
  if (event.event_type === 'inbox.changed.v1') {
    const userId = text(event.payload.user_id)
    return userId ? { type: 'inbox.changed.v1', userId } : null
  }
  if (event.event_type === 'product-structure.changed.v1') {
    return event.project_id && event.payload.kind === 'files_changed'
      ? { type: 'product-structure.changed.v1', projectId: event.project_id, kind: 'files_changed' }
      : null
  }
  if (event.event_type === 'project.updated.v1') {
    return event.project_id ? { type: 'project.updated.v1', projectId: event.project_id } : null
  }
  if (!PART_EVENTS.has(event.event_type)) return null
  const partId = text(event.payload.part_id)
  if (!event.project_id || !partId) return null
  return {
    type: event.event_type as 'draft.changed.v1' | 'uprev.changed.v1' | 'issue.changed.v1',
    projectId: event.project_id,
    partId,
    kind: text(event.payload.kind),
    threadId: text(event.payload.thread_id),
  }
}

/** The windows a node opens (drafts, up-rev, review); later tracks key their reads under it. */
export function rebuildWindowsKey(projectId: string, partId: string) {
  return ['rebuild-windows', projectId, partId] as const
}

/** The signed-in person's Queue; 30-queue keys its reads under it. */
export function rebuildQueueKey(userId: string) {
  return ['queue', userId] as const
}

/** The signed-in person's Inbox (activity-inbox D8); the inbox feature keys its list and count under it. */
export function rebuildInboxKey(userId: string) {
  return ['inbox', userId] as const
}

/**
 * The read-state changes of each person's Inbox this tab shows and has not
 * yet begun to settle, kept per query client (the one this hook and the
 * inbox feature share), so two apps or two tests never count each other's.
 */
const unsettledInboxChanges = new WeakMap<QueryClient, Map<string, number>>()

function unsettledInboxChangesOf(queryClient: QueryClient): Map<string, number> {
  let byPerson = unsettledInboxChanges.get(queryClient)
  if (!byPerson) {
    byPerson = new Map()
    unsettledInboxChanges.set(queryClient, byPerson)
  }
  return byPerson
}

/**
 * A read-state change of `userId`'s Inbox is shown before the server answers.
 * Until `settleInboxChange` begins its settling read, an `inbox.changed.v1`
 * only marks the family stale, whatever else of the Inbox is being read
 * meanwhile (a next page, the other filter's list): a mark-all-read reports
 * each of its rounds, and a read mid-way would show the items a later round
 * reads.
 */
export function holdInboxChange(queryClient: QueryClient, userId: string): void {
  const byPerson = unsettledInboxChangesOf(queryClient)
  byPerson.set(userId, (byPerson.get(userId) ?? 0) + 1)
}

/**
 * How many read-state changes of `userId`'s Inbox are held, shown and not yet
 * begun to settle, a caller's own included until it settles. Above one, a
 * count the server answers a change with leaves out what another change
 * shows, or what a later round of it will read.
 */
export function heldInboxChanges(queryClient: QueryClient, userId: string): number {
  return unsettledInboxChanges.get(queryClient)?.get(userId) ?? 0
}

/**
 * The change `holdInboxChange` held begins to settle. While another change
 * of the person's is still held, the Inbox family is only marked stale: a
 * read now would show what that change has yet to do. The last one to
 * settle reads the family again for all of them (the promise returned), and
 * from then on an `inbox.changed.v1` reads it too, since it may report what
 * that read missed.
 */
export function settleInboxChange(queryClient: QueryClient, userId: string): Promise<void> {
  const byPerson = unsettledInboxChangesOf(queryClient)
  const queryKey = rebuildInboxKey(userId)
  const left = (byPerson.get(userId) ?? 0) - 1
  if (left > 0) {
    byPerson.set(userId, left)
    return queryClient.invalidateQueries({ queryKey, refetchType: 'none' })
  }
  byPerson.delete(userId)
  return queryClient.invalidateQueries({ queryKey })
}

function treeKeys(projectId: string): QueryKey[] {
  return [
    projectTreeKey(projectId),
    projectPartsKey(projectId),
    masterNodeTreeProjectSummariesKeyPrefix(projectId),
  ]
}

function sideCardKeys(
  projectId: string,
  partId: string,
  { partRead = true }: { partRead?: boolean } = {},
): QueryKey[] {
  return [
    ...(partRead ? [partTreeKey(partId)] : []),
    masterNodeTreePartCollaborationKeyPrefix(projectId, partId),
    viewerIssueListKeyPrefix(projectId, partId),
    masterNodeTreePartActivityKeyPrefix(projectId, partId),
    // The pins the viewer draws on the model and the drawing (21 F9, R325):
    // a pin placed by anyone moves them in place (principle 15).
    ['annotations'],
  ]
}

/**
 * The one freshness hook for the Rebuild's events (R157), modelled on
 * `usePartFreshness` and mounted once for the whole app. For the shown project
 * a draft, up-rev or issue event refetches the tree, that part's side card and
 * its open windows, and a first-revision file write every part's files, Activity
 * and windows; a Queue event refetches the signed-in person's Queue on any
 * page, and an Inbox event their Inbox, its list and the rail's unread count
 * in every tab; a project update refreshes viewer access. Later tracks key
 * their reads under these families and subscribe to nothing of their own.
 */
export function useRebuildFreshness({
  projectId,
  userId,
}: {
  projectId: string | undefined
  userId: string | undefined
}): void {
  const queryClient = useQueryClient()
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null
  // Moving into or between projects must not re-join the shared stream: a late
  // subscriber is replayed a fresh ready and would reconcile the project being
  // opened. The handlers read the shown project here.
  const projectIdRef = useRef(projectId)
  useEffect(() => {
    projectIdRef.current = projectId
  }, [projectId])

  useEffect(() => {
    // No stream before the organisation is known: the route refuses a request
    // without it (400 ORG_CONTEXT_REQUIRED), and only members stream (R17).
    if (!userId || !organizationId) return
    const controller = new AbortController()
    const refresh = (keys: QueryKey[]) => Promise.all(
      keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })),
    ).then(() => undefined)

    const handle = (event: DomainEventEnvelopeV1) => {
      const change = parseRebuildEvent(event)
      if (!change) return undefined
      if (change.type === 'queue.changed.v1') {
        return change.userId === userId ? refresh([rebuildQueueKey(userId)]) : undefined
      }
      if (change.type === 'inbox.changed.v1') {
        if (change.userId !== userId) return undefined
        const inbox = rebuildInboxKey(userId)
        // A read-state change of this tab's own is out and has not begun to
        // settle (`holdInboxChange`): the last such change reads the family
        // again as it settles, so the list and the badge keep what they
        // show until then (marked stale), and any other Inbox read out
        // meanwhile, a next page or the other filter's list, is left to
        // land. Once the last such change has begun its settling read, this
        // event may report what that read missed, so the family is read
        // again.
        if (heldInboxChanges(queryClient, userId) > 0) {
          return queryClient.invalidateQueries({ queryKey: inbox, refetchType: 'none' })
        }
        return refresh([inbox])
      }
      const shownProjectId = projectIdRef.current
      if (!shownProjectId || change.projectId !== shownProjectId) return undefined
      if (change.type === 'project.updated.v1') {
        return refresh([viewerProjectAccessKeyPrefix(shownProjectId)])
      }
      // No part is named: every part's files, revision activity and windows.
      if (change.type === 'product-structure.changed.v1') {
        return refresh([
          partTreeNamespace,
          ['activity', shownProjectId],
          ['rebuild-windows', shownProjectId],
        ])
      }
      const captureChanged = (change.type === 'draft.changed.v1' && change.kind === 'started')
        || (change.type === 'uprev.changed.v1' && change.kind === 'released')
      if (captureChanged) {
        // Retire in-flight initial_open reads before the Part state-bearing
        // response can advertise captured. A late old graph cannot win.
        return queryClient.cancelQueries({ queryKey: ['mnt-saved-structure'] }).then(() => {
          queryClient.removeQueries({ queryKey: ['mnt-saved-structure'] })
          return refresh([
            ...treeKeys(shownProjectId),
            ...sideCardKeys(shownProjectId, change.partId),
            rebuildWindowsKey(shownProjectId, change.partId),
          ])
        })
      }
      // A deleted Issue has no read left to refresh: both of its keys are
      // removed instead, or the invalidation would ask the server for a
      // record it has just said is gone (21-issues-tasks G4 fix 4).
      const deleted = change.type === 'issue.changed.v1'
        && change.kind === 'deleted'
        && change.threadId
      const issueKeys: QueryKey[] = change.threadId
        ? [['issue-messages', change.threadId], masterNodeTreeIssueDetailKey(change.threadId)]
        : []
      if (deleted) {
        // 5.31 (5.24 call 5): a side card showing it closes first, as its own delete does, so nothing reads it again
        // once its keys are gone.
        announceIssueDeleted(queryClient, { projectId: change.projectId, issueId: deleted })
        for (const queryKey of issueKeys) queryClient.removeQueries({ queryKey })
      }
      const threadOnly = change.type === 'issue.changed.v1'
        && change.kind !== null && THREAD_ONLY_ISSUE_KINDS.has(change.kind)
      return refresh([
        ...(threadOnly
          ? [masterNodeTreeProjectSummariesKeyPrefix(shownProjectId)]
          : treeKeys(shownProjectId)),
        ...sideCardKeys(shownProjectId, change.partId, { partRead: !threadOnly }),
        rebuildWindowsKey(shownProjectId, change.partId),
        // The Issue's own read, the only one that carries its tasks: every
        // kind touches it, `task_changed` included (21-issues-tasks F7).
        ...(deleted ? [] : issueKeys),
      ])
    }
    // A refused cursor or a fresh stream may have missed any of these events:
    // refetch every family this hook owns, every part's entry and every open
    // issue's comments included.
    const reconcile = () => {
      const shownProjectId = projectIdRef.current
      return refresh([
        rebuildQueueKey(userId),
        rebuildInboxKey(userId),
        ...(shownProjectId ? [
          ...treeKeys(shownProjectId),
          partTreeNamespace,
          ['issues', shownProjectId],
          ['viewer-exact-issues', shownProjectId],
          viewerProjectAccessKeyPrefix(shownProjectId),
          ['issue-messages'],
          ['issue'],
          ['annotations'],
          // The side card's revision activity and the project's Activity page.
          ['activity', shownProjectId],
          ['activity', 'project', shownProjectId],
          ['rebuild-windows', shownProjectId],
          ['mnt-saved-structure'],
        ] : []),
      ])
    }

    const streamOptions = {
      baseUrl: getBackendApiBaseUrl(),
      userId,
      auth,
      signal: controller.signal,
      handlers: {
        onReady: (_cursor: string, meta?: { resumed: boolean }) => (
          meta?.resumed ? Promise.resolve() : reconcile()
        ),
        onEvent: handle,
        onGap: handle,
        onResyncRequired: reconcile,
        onAccessRevoked: reconcile,
      },
    }
    // The organisation stream carries every project and the person's own events.
    void runProjectEventStream({ ...streamOptions, organizationId })

    return () => controller.abort()
  }, [auth, organizationId, queryClient, userId])
}
