import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'

import {
  getProjectPermissionReason,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'

export interface ViewerProjectAccessProjection {
  id: string
  org_id: string
  status: 'creating' | 'active' | 'archived'
  current_user_permissions: readonly string[]
  guest_scope?: boolean
  guest_permissions?: readonly {
    part_id: string
    release_node_id: string | null
    draft_id: string | null
    permissions: readonly string[]
  }[]
}

export interface ViewerNodePermissionTarget {
  partId: string
  releaseNodeId: string | null
  draftId?: string | null
}

export type ViewerProjectAccessReader = (
  projectId: string,
  signal: AbortSignal,
  transport: CommandTransport,
) => Promise<ViewerProjectAccessProjection>

type ViewerProjectAccessRefusal = 'read' | 'write' | 'comment'

class ViewerProjectAccessError extends Error {
  readonly code: string
  readonly status: number | null
  readonly certainty: 'definite' | 'uncertain'

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'ViewerProjectAccessError'
    this.code = failure.code
    this.status = failure.status
    this.certainty = failure.certainty
  }
}

function errorCode(error: unknown): string | null {
  return typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : null
}

const READ_REFUSALS = new Set([
  'ORG_CONTEXT_NOT_AVAILABLE',
  'PROJECT_ACCESS_FORBIDDEN',
  'PROJECT_READ_FORBIDDEN',
  'THREADS_READ_FORBIDDEN',
  'organization_context_conflict',
  'ORGANIZATION_CONTEXT_CONFLICT',
  'unauthenticated',
])
const WRITE_REFUSALS = new Set(['PROJECT_ARCHIVED', 'THREADS_WRITE_FORBIDDEN'])

/** Only project-scoped wire refusals may suppress the whole ordinary viewer. */
export function viewerProjectAccessRefusal(error: unknown): ViewerProjectAccessRefusal | null {
  const code = errorCode(error)
  if (code && READ_REFUSALS.has(code)) return 'read'
  if (code && WRITE_REFUSALS.has(code)) return 'write'
  if (code === 'THREADS_COMMENT_FORBIDDEN') return 'comment'
  return null
}

function invalidProjection(message: string): never {
  throw Object.assign(new Error(message), {
    code: 'viewer_project_access_invalid',
    certainty: 'definite' as const,
  })
}

function exactProjection(
  value: unknown,
  projectId: string,
  organizationId: string,
): ViewerProjectAccessProjection {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return invalidProjection('The project access response was invalid.')
  }
  const projection = value as Record<string, unknown>
  if (projection.id !== projectId || projection.org_id !== organizationId) {
    return invalidProjection('The project access response did not match the active project and organization.')
  }
  if (projection.status !== 'creating' && projection.status !== 'active' && projection.status !== 'archived') {
    return invalidProjection('The project access response had an invalid status.')
  }
  if (!Array.isArray(projection.current_user_permissions)
    || !projection.current_user_permissions.every((permission) => typeof permission === 'string')) {
    return invalidProjection('The project access response omitted explicit permissions.')
  }
  const guestScope = projection.guest_scope === true || projection.current_user_role_key === 'project.guest'
  if (guestScope && (!Array.isArray(projection.guest_permissions)
    || !projection.guest_permissions.every((entry: unknown) => {
      if (!entry || typeof entry !== 'object') return false
      const grant = entry as Record<string, unknown>
      return typeof grant.part_id === 'string'
        && (grant.release_node_id === null || typeof grant.release_node_id === 'string')
        && (grant.draft_id === null || typeof grant.draft_id === 'string')
        && Array.isArray(grant.permissions) && grant.permissions.every((key) => typeof key === 'string')
    }))) return invalidProjection('The shared node access response omitted explicit permissions.')
  return {
    id: projection.id,
    org_id: projection.org_id,
    status: projection.status,
    current_user_permissions: projection.current_user_permissions,
    ...(guestScope ? {
      guest_scope: true,
      guest_permissions: projection.guest_permissions as ViewerProjectAccessProjection['guest_permissions'],
    } : {}),
  }
}

export async function readViewerProjectAccess(
  projectId: string,
  signal: AbortSignal,
  transport: CommandTransport,
): Promise<ViewerProjectAccessProjection> {
  const result = await transport.request<unknown>({
    method: 'GET', path: `/projects/${encodeURIComponent(projectId)}`, auth: 'required', signal,
  })
  if (!result.ok) throw new ViewerProjectAccessError(result)
  return result.data as ViewerProjectAccessProjection
}

export function viewerProjectAccessKey(
  projectId: string,
  actorId: string,
  organizationId: string,
) {
  return ['viewer-project-access', projectId, actorId, organizationId] as const
}

export function viewerProjectAccessKeyPrefix(projectId: string) {
  return ['viewer-project-access', projectId] as const
}

function projectionReadRefused(error: unknown): boolean {
  const code = errorCode(error)
  return viewerProjectAccessRefusal(error) === 'read'
    || code === 'RESOURCE_NOT_FOUND'
    || code === 'viewer_project_access_invalid'
}

interface Suppression {
  id: number
  scope: string
  kind: ViewerProjectAccessRefusal
  code: string | null
  afterData: ViewerProjectAccessProjection | null
}

interface AuthoritativeReadDenial {
  id: number
  error: unknown
  afterData: ViewerProjectAccessProjection | null
}

interface ViewerProjectAuthorityState {
  suppression: Suppression | null
  readDenial: AuthoritativeReadDenial | null
}

const EMPTY_AUTHORITY_STATE: ViewerProjectAuthorityState = {
  suppression: null,
  readDenial: null,
}

let nextAuthorityStateId = 0

function viewerProjectAuthorityStateKey(scope: string) {
  return ['viewer-project-authority-state', scope] as const
}

export function useViewerProjectAccess({
  actorId,
  organizationId,
  projectId,
  transport,
  readAccess = readViewerProjectAccess,
}: {
  actorId: string
  organizationId: string
  projectId: string
  transport: CommandTransport
  readAccess?: ViewerProjectAccessReader
}) {
  const queryClient = useQueryClient()
  const confirmed = Boolean(actorId && organizationId && projectId)
  const scope = JSON.stringify([actorId, organizationId, projectId])
  const authorityStateKey = useMemo(() => viewerProjectAuthorityStateKey(scope), [scope])
  const activeScope = useRef(scope)
  useLayoutEffect(() => { activeScope.current = scope }, [scope])
  const authorityState = useQuery({
    queryKey: authorityStateKey,
    queryFn: async () => EMPTY_AUTHORITY_STATE,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
    initialData: EMPTY_AUTHORITY_STATE,
  }).data
  const query = useQuery({
    queryKey: viewerProjectAccessKey(projectId, actorId, organizationId),
    enabled: confirmed,
    retry: false,
    staleTime: 0,
    // Each successful fetch is an authority generation even when its fields
    // are byte-for-byte unchanged; suppression lifts on that new generation.
    structuralSharing: false,
    queryFn: async ({ signal }) => exactProjection(
      await readAccess(projectId, signal, transport), projectId, organizationId,
    ),
  })
  const scopedSuppression = authorityState.suppression
  const refetch = query.refetch
  const projection = query.data?.id === projectId && query.data.org_id === organizationId
    ? query.data
    : null
  const projectionRef = useRef(projection)
  const refetchRef = useRef(refetch)
  useLayoutEffect(() => {
    projectionRef.current = projection
    refetchRef.current = refetch
  }, [projection, refetch])
  const knownReadRefusal = query.isError && projectionReadRefused(query.error)

  useEffect(() => {
    if (!scopedSuppression || !query.isSuccess || projection === scopedSuppression.afterData) return
    queueMicrotask(() => {
      queryClient.setQueryData<ViewerProjectAuthorityState>(authorityStateKey, (current) => (
        current?.suppression?.id === scopedSuppression.id
          ? { ...current, suppression: null }
          : current
      ))
    })
  }, [authorityStateKey, projection, query.isSuccess, queryClient, scopedSuppression])

  useEffect(() => {
    if (!knownReadRefusal || activeScope.current !== scope) return
    queryClient.setQueryData<ViewerProjectAuthorityState>(authorityStateKey, (current) => {
      const held = current ?? EMPTY_AUTHORITY_STATE
      if (held.readDenial?.error === query.error) return held
      return { ...held, readDenial: {
        id: ++nextAuthorityStateId,
        error: query.error,
        afterData: projection,
      } }
    })
  }, [authorityStateKey, knownReadRefusal, projection, query.error, queryClient, scope])

  const scopedAuthoritativeReadDenial = authorityState.readDenial
  useEffect(() => {
    if (!scopedAuthoritativeReadDenial || !query.isSuccess
      || projection === scopedAuthoritativeReadDenial.afterData) return
    queueMicrotask(() => {
      queryClient.setQueryData<ViewerProjectAuthorityState>(authorityStateKey, (current) => (
        current?.readDenial?.id === scopedAuthoritativeReadDenial.id
          ? { ...current, readDenial: null }
          : current
      ))
    })
  }, [authorityStateKey, projection, query.isSuccess, queryClient, scopedAuthoritativeReadDenial])

  const reportRefusal = useCallback((error: unknown, context?: { authoritativeRead?: boolean }): boolean => {
    const kind = context?.authoritativeRead && errorCode(error) === 'RESOURCE_NOT_FOUND'
      ? 'read'
      : viewerProjectAccessRefusal(error)
    if (!kind || activeScope.current !== scope) return false
    queryClient.setQueryData<ViewerProjectAuthorityState>(
      viewerProjectAuthorityStateKey(scope),
      (current) => ({
        ...(current ?? EMPTY_AUTHORITY_STATE),
        suppression: {
          id: ++nextAuthorityStateId,
          scope,
          kind,
          code: errorCode(error),
          afterData: projectionRef.current,
        },
      }),
    )
    // Cancel an older in-flight projection before asking for the recovery
    // answer. Only this fresh authoritative success can lift this refusal.
    void refetchRef.current({ cancelRefetch: true })
    return true
  }, [queryClient, scope])
  const refreshAccess = useCallback(() => (
    activeScope.current === scope
      ? refetchRef.current().then(() => undefined)
      : Promise.resolve()
  ), [scope])

  const permissions = projection?.current_user_permissions ?? []
  const hasRead = permissions.includes('threads.read')
  const hasWrite = permissions.includes('threads.write')
  const hasComment = permissions.includes('threads.comment') || hasWrite
  const canRead = confirmed && Boolean(projection) && hasRead
    && !knownReadRefusal && !scopedAuthoritativeReadDenial && scopedSuppression?.kind !== 'read'
  const canWrite = canRead && hasWrite && projection?.status === 'active'
    && (!scopedSuppression || scopedSuppression.kind === 'comment')
  const canComment = canRead && hasComment && projection?.status === 'active'
    && scopedSuppression?.kind !== 'comment'
    && scopedSuppression?.code !== 'PROJECT_ARCHIVED'
    && (scopedSuppression?.kind !== 'write' || permissions.includes('threads.comment'))
  const transientUnavailable = query.isError && !knownReadRefusal && !projection
  const readDisabledReason = canRead ? null
    : !confirmed
      ? 'Issue access is unavailable until your account and organization are confirmed.'
      : scopedSuppression?.kind === 'read' || knownReadRefusal || scopedAuthoritativeReadDenial || (projection && !hasRead)
        ? getProjectPermissionReason('threads.read')
        : transientUnavailable
          ? 'Issue access could not be refreshed. Try again.'
          : 'Checking Issue access…'
  const writeDisabledReason = canWrite ? null
    : !canRead
      ? readDisabledReason
      : scopedSuppression?.code === 'PROJECT_ARCHIVED' || projection?.status === 'archived'
        ? 'Restore this archived project before making changes.'
        : projection?.status !== 'active'
          ? 'Issue actions are unavailable until this project is active.'
          : getProjectPermissionReason('threads.write')

  const commentDisabledReason = canComment ? null
    : !canRead ? readDisabledReason
      : projection?.status !== 'active' || scopedSuppression?.code === 'PROJECT_ARCHIVED'
        ? writeDisabledReason
        : getProjectPermissionReason('threads.comment')

  const canCommentOn = useCallback((target: ViewerNodePermissionTarget) => canComment && (
    projection?.guest_scope !== true || Boolean(projection.guest_permissions?.some((entry) => (
      entry.part_id === target.partId
      && entry.release_node_id === target.releaseNodeId
      && entry.draft_id === (target.draftId ?? null)
      && entry.permissions.includes('threads.comment')
    )))
  ), [canComment, projection])

  return {
    canRead,
    readDisabledReason,
    canWrite,
    writeDisabledReason,
    canComment,
    canCommentOn,
    commentDisabledReason,
    // Whether the answer is known: still being read, a read that failed once
    // (no answer, and no refusal either), or known (allowed, refused or
    // suppressed). A refusal the host has recorded is an answer, whatever
    // the read is doing meanwhile (DF24).
    access: scopedSuppression || scopedAuthoritativeReadDenial || knownReadRefusal ? 'known' as const
      : confirmed && !projection && !query.isError ? 'pending' as const
        : transientUnavailable ? 'failed' as const
          : 'known' as const,
    reportRefusal,
    refreshAccess,
    status: query.isFetching && !projection ? 'loading' as const
      : query.isError && !projection ? 'unavailable' as const
        : 'ready' as const,
  }
}
