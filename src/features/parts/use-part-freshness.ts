import { useEffect, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import {
  cachedPartIdsForFile,
  createSupabaseTransportAuthPort,
  partTreeKey,
  partTreeNamespace,
  projectPartsKey,
  projectTreeKey,
  runProjectEventStream,
} from '@/features/_shared'
import { useOptionalOrganization } from '@/features/org-context'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

// The coarse Product Structure invalidation (change 3). Structure commands
// and usage-aware freezes emit this instead of the identity-bearing legacy
// event: one project-scoped row whose payload names nothing, because its
// recipients include file-scoped collaborators who may not see the branch
// that changed. The client's job is exactly one thing — drop the structural
// query families and refetch its own authorized projections.
const PRODUCT_STRUCTURE_CHANGED_EVENT = 'product-structure.changed.v1'
const FILE_DELETION_CHANGED_EVENT = 'file-deletion.changed.v1'
// A flow-mode switch is project-scoped, so it reports itself here rather than
// as a Part change. Without this the other sessions in a project keep acting on
// the old mode until someone reloads.
const PROJECT_UPDATED_EVENT = 'project.updated.v1'

export function usePartFreshness({
  projectId,
  partId,
  userId,
  onPartChanged,
  onProjectChanged,
  onAccessRevoked,
}: {
  projectId: string | undefined
  partId: string | undefined
  userId: string | undefined
  onPartChanged?: (partId: string) => void | Promise<unknown>
  /**
   * Something changed about the project itself rather than one Part — flow
   * mode, today. Parts cannot know which other features cache project state,
   * so the page decides what to refresh.
   */
  onProjectChanged?: () => void | Promise<unknown>
  /** The existing stream can deny access while this Workspace remains open. */
  onAccessRevoked?: () => void | Promise<unknown>
}): void {
  const queryClient = useQueryClient()
  const auth = useMemo(() => createSupabaseTransportAuthPort(), [])
  const organizationId = useOptionalOrganization()?.activeOrganizationId ?? null
  const activePartId = useRef(partId)
  const onPartChangedRef = useRef(onPartChanged)
  const onProjectChangedRef = useRef(onProjectChanged)
  const onAccessRevokedRef = useRef(onAccessRevoked)

  useEffect(() => {
    activePartId.current = partId
  }, [partId])

  useEffect(() => {
    onPartChangedRef.current = onPartChanged
  }, [onPartChanged])

  useEffect(() => {
    onProjectChangedRef.current = onProjectChanged
  }, [onProjectChanged])

  useEffect(() => {
    onAccessRevokedRef.current = onAccessRevoked
  }, [onAccessRevoked])

  useEffect(() => {
    if (!projectId || !userId || !organizationId) return
    const controller = new AbortController()
    const invalidatePart = (changedPartId: string) => (
      queryClient.invalidateQueries({
        queryKey: partTreeKey(changedPartId),
        exact: true,
      })
    )
    const invalidateProjectParts = () => Promise.all([
      queryClient.invalidateQueries({
        queryKey: projectPartsKey(projectId),
        exact: true,
      }),
      queryClient.invalidateQueries({
        queryKey: projectTreeKey(projectId),
        exact: true,
      }),
      // Part/checkin/release events (and the reconciles that replay them)
      // change displayed release identity and file visibility, so the
      // visibility-scoped revision summaries in the threads family go too.
      queryClient.invalidateQueries({ queryKey: ['issues', projectId] }),
      queryClient.invalidateQueries({ queryKey: ['mnt-saved-structure'] }),
      queryClient.invalidateQueries({ queryKey: ['project-view-catalog'] }),
      queryClient.invalidateQueries({ queryKey: ['project-view-details'] }),
    ])
    const reconcileActivePart = async () => {
      const partId = activePartId.current
      await Promise.all([
        invalidateProjectParts(),
        ...(partId ? [
          invalidatePart(partId),
          Promise.resolve(onPartChangedRef.current?.(partId)),
        ] : []),
      ])
    }
    const invalidateChangedPart = (event: {
      event_type: string
      project_id?: string | null
      payload: Record<string, unknown>
    }) => {
      // The organisation stream carries every project the caller may read; this
      // hook answers for one of them.
      if (event.project_id != null && event.project_id !== projectId) return undefined
      if (event.event_type === PROJECT_UPDATED_EVENT) {
        return Promise.all([
          reconcileActivePart(),
          Promise.resolve(onProjectChangedRef.current?.()),
        ]).then(() => undefined)
      }
      if (event.event_type === PRODUCT_STRUCTURE_CHANGED_EVENT) {
        // Coarse by design: no ids to target, so drop the WHOLE part-tree
        // namespace — every cached Part detail, not just the active one — plus
        // the flat parts list, then let the active pane reconcile. Live
        // delivery and cursor replay land here identically, which is what
        // makes replay idempotent.
        const active = activePartId.current
        return Promise.all([
          queryClient.invalidateQueries({ queryKey: partTreeNamespace }),
          invalidateProjectParts(),
          ...(active
            ? [Promise.resolve(onPartChangedRef.current?.(active))]
            : []),
        ]).then(() => undefined)
      }
      if (event.event_type === FILE_DELETION_CHANGED_EVENT) {
        const fileId = event.payload.file_id
        const affectedPartIds = typeof fileId === 'string' && fileId
          ? cachedPartIdsForFile(
              queryClient.getQueryCache().getAll().map((query) => query.state.data),
              projectId,
              fileId,
            )
          : []
        const active = activePartId.current
        const invalidations: Promise<unknown>[] = [
          invalidateProjectParts(),
          ...affectedPartIds.map(invalidatePart),
        ]
        if (active && affectedPartIds.includes(active)) {
          invalidations.push(Promise.resolve(onPartChangedRef.current?.(active)))
        }
        return Promise.all(invalidations).then(() => undefined)
      }
      // `part-tree.changed` is retired (contract §5): structure edits arrive
      // as the coarse event above.
      return undefined
    }

    const streamOptions = {
      baseUrl: getBackendApiBaseUrl(),
      userId,
      auth,
      signal: controller.signal,
      handlers: {
        onReady: (_cursor: string, meta?: { resumed: boolean }) => (
          meta?.resumed ? Promise.resolve() : reconcileActivePart()
        ),
        onEvent: invalidateChangedPart,
        onGap: invalidateChangedPart,
        onResyncRequired: reconcileActivePart,
        onAccessRevoked: () => {
          // Hide private navigation before any reconciliation read can finish.
          const revoked = onAccessRevokedRef.current?.()
          return Promise.all([Promise.resolve(revoked), reconcileActivePart()]).then(() => undefined)
        },
      },
    }
    // One organisation stream feeds every consumer in the page; none opens
    // before the organisation is known (the route refuses a request without
    // it, 400 ORG_CONTEXT_REQUIRED; only members stream, R17).
    void runProjectEventStream({ ...streamOptions, organizationId })

    return () => controller.abort()
  }, [auth, organizationId, projectId, queryClient, userId])
}
