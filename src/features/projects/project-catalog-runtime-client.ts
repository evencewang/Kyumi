/** Headless data access for the additive project/part catalog read model.
 *
 * Wire contract: `GET /v1/project-catalog` and `GET /v1/part-catalog` (see
 * the add-project-and-part-catalog execution contract). The raw DTO shapes
 * are owned by the generated OpenAPI schema; this adapter serializes the
 * query, validates the page envelope, and offers identity-scoped query-key
 * builders and headless query options so two users, organizations, or
 * access contexts never share a cache entry. No UI, no navigation, no
 * orchestration — the Designer's feature hook consumes this module through
 * the projects feature surface it owns.
 */

import {
  createCommandTransport,
  createSubjectBoundSupabaseTransportAuthPort,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { components } from '@/features/_shared'

export type ProjectCatalogPageWire = components['schemas']['ProjectCatalogPage']
export type ProjectCatalogItemWire = components['schemas']['ProjectCatalogItem']
export type PartCatalogPageWire = components['schemas']['PartCatalogPage']
export type PartCatalogItemWire = components['schemas']['PartCatalogItem']

export type ProjectCatalogStatusInput = 'active' | 'archived'
export type PartCatalogStatusInput = 'placed' | 'unplaced'
export type ProjectCatalogSortInput = 'name' | 'status' | 'last_activity' | 'assembly_revision' | 'updated' | 'created'
export type PartCatalogSortInput = 'name' | 'project_name' | 'part_revision' | 'status' | 'updated'
export type CatalogDirectionInput = 'asc' | 'desc'

/** The visibility identity every catalog cache entry is scoped by: rows,
 * totals, and capabilities differ per organization, user, and access
 * context, so the identity is captured at hook call time and embedded in
 * the key — a query keyed under organization A can never serve data for
 * organization B after a switch. */
export interface ProjectCatalogIdentity {
  organizationId: string | undefined
  userId: string | undefined
  accessContext: string
}

export interface ProjectCatalogInput {
  q?: string
  status?: ProjectCatalogStatusInput
  sort?: ProjectCatalogSortInput
  direction?: CatalogDirectionInput
  limit?: number
  cursor?: string
  page?: number
  groupId?: string
  groupIds?: string[]
  projectIds?: string[]
  updatedWithinDays?: 7 | 30
  ungrouped?: boolean
  /** Captured organization scope: when set, the request carries the
   * transport's organization header so a live organization switch between
   * queueing and dispatch rejects instead of fetching under a stale key.
   * Transport-level only — it never serializes into the query string or
   * the cache key (the key already carries the identity). */
  organizationScope?: string
}

export interface PartCatalogInput extends Omit<ProjectCatalogInput, 'status' | 'sort'> {
  status?: PartCatalogStatusInput
  sort?: PartCatalogSortInput
  projectLens?: string
  projectStatus?: 'active' | 'archived'
  kinds?: Array<'part' | 'assembly'>
}

const DEFAULT_PROJECT_SORT: ProjectCatalogSortInput = 'name'
const DEFAULT_PART_SORT: PartCatalogSortInput = 'name'
const DEFAULT_DIRECTION: CatalogDirectionInput = 'asc'
const DEFAULT_LIMIT = 50
const COMPLETE_CATALOG_LIMIT = 100
const MAX_COMPLETE_CATALOG_PAGES = 1_000

/**
 * The shared transport's organization-binding header: when a request
 * carries it, the transport compares it against the LIVE active
 * organization immediately before every dispatch and rejects a mismatch
 * with `organization_context_conflict` — no network, no payload. The
 * constant is module-private in `_shared/transport/transport.ts`; the
 * name is mirrored here so this feature-local file can bind a captured
 * scope without editing the shared hub.
 */
const ORGANIZATION_SCOPE_HEADER = 'X-Kyumi-Organization-Id'

/** Explicit base paths: the request URL is always the base plus the query
 * suffix — identical at runtime to the previous inline literals, but a
 * static-string base keeps contract scanners from misreading the dynamic
 * query suffix as a path parameter. */
const PROJECT_CATALOG_PATH = '/project-catalog'
const PART_CATALOG_PATH = '/part-catalog'

export class ProjectCatalogRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'
  readonly status: number | null

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
    status: number | null = null,
  ) {
    super(message)
    this.name = 'ProjectCatalogRuntimeError'
    this.code = code
    this.certainty = certainty
    this.status = status
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

/**
 * The DEFAULT transport for identity-carrying query options: the same
 * shared transport, but its auth port is subject-bound to the user
 * captured at query-options construction. A same-organization user switch
 * between queueing and dispatch reads a mismatched session and yields a
 * null token — the transport's standard `unauthenticated` rejection fires
 * BEFORE any network dispatch, so user B's payload can never be fetched or
 * cached under user A's cache key. Injectable transports and the direct
 * raw fetchers keep the unbound live-credential port above.
 */
function subjectBoundDefaultTransport(userId: string): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSubjectBoundSupabaseTransportAuthPort(userId),
  })
}

function runtimeFailure(failure: TransportFailure): ProjectCatalogRuntimeError {
  return new ProjectCatalogRuntimeError(failure.message, failure.code, failure.certainty, failure.status)
}

export function isTerminalCatalogAccessFailure(error: unknown): boolean {
  if (!(error instanceof ProjectCatalogRuntimeError)) return false
  return error.status === 401 || error.status === 403
    || error.code === 'unauthenticated'
    || error.code === 'authentication_unavailable'
    || error.code === 'organization_context_conflict'
}

function invalidResponse(): never {
  throw new ProjectCatalogRuntimeError(
    'The project catalog service returned an unexpected result.',
    'invalid_response',
  )
}

function requirePage<
  TPage extends { items?: unknown; total_count?: unknown; offset?: unknown; restarted?: unknown },
>(value: unknown): TPage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidResponse()
  const page = value as Record<string, unknown>
  if (!Array.isArray(page.items)
    || typeof page.total_count !== 'number'
    || typeof page.offset !== 'number'
    || typeof page.restarted !== 'boolean') invalidResponse()
  return value as TPage
}

function catalogQuery(
  input: ProjectCatalogInput,
): string {
  const query = new URLSearchParams()
  if (input.q) query.set('q', input.q)
  if (input.status) query.set('status', input.status)
  if (input.sort) query.set('sort', input.sort)
  if (input.direction) query.set('direction', input.direction)
  if (input.limit !== undefined) query.set('limit', String(input.limit))
  if (input.cursor) query.set('cursor', input.cursor)
  if (input.page !== undefined) query.set('page', String(input.page))
  if (input.groupId) query.set('group_id', input.groupId)
  for (const id of input.groupIds ?? []) query.append('group_ids', id)
  for (const id of input.projectIds ?? []) query.append('project_ids', id)
  if (input.updatedWithinDays) query.set('updated_within_days', String(input.updatedWithinDays))
  if (input.ungrouped) query.set('ungrouped', 'true')
  const suffix = query.size ? `?${query.toString()}` : ''
  return suffix
}

function partCatalogQuery(
  input: PartCatalogInput,
): string {
  const query = new URLSearchParams()
  if (input.q) query.set('q', input.q)
  if (input.status) query.set('status', input.status)
  if (input.sort) query.set('sort', input.sort)
  if (input.direction) query.set('direction', input.direction)
  if (input.limit !== undefined) query.set('limit', String(input.limit))
  if (input.cursor) query.set('cursor', input.cursor)
  if (input.page !== undefined) query.set('page', String(input.page))
  if (input.projectLens) query.set('project_lens', input.projectLens)
  if (input.groupId) query.set('group_id', input.groupId)
  for (const id of input.projectIds ?? []) query.append('project_ids', id)
  for (const kind of input.kinds ?? []) query.append('kinds', kind)
  if (input.projectStatus) query.set('project_status', input.projectStatus)
  if (input.updatedWithinDays) query.set('updated_within_days', String(input.updatedWithinDays))
  const suffix = query.size ? `?${query.toString()}` : ''
  return suffix
}

/** Reads one authorization-scoped page of the projects catalog. */
export async function fetchProjectCatalogRuntime(
  input: ProjectCatalogInput,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectCatalogPageWire> {
  const result = await transport.request<ProjectCatalogPageWire>({
    method: 'GET',
    path: `${PROJECT_CATALOG_PATH}${catalogQuery(input)}`,
    headers: input.organizationScope
      ? { [ORGANIZATION_SCOPE_HEADER]: input.organizationScope }
      : undefined,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requirePage<ProjectCatalogPageWire>(result.data)
}

/** Reads one authorization-scoped page of the cross-project Part catalog. */
export async function fetchPartCatalogRuntime(
  input: PartCatalogInput,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<PartCatalogPageWire> {
  const result = await transport.request<PartCatalogPageWire>({
    method: 'GET',
    path: `${PART_CATALOG_PATH}${partCatalogQuery(input)}`,
    headers: input.organizationScope
      ? { [ORGANIZATION_SCOPE_HEADER]: input.organizationScope }
      : undefined,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requirePage<PartCatalogPageWire>(result.data)
}

/** Captures the exact authorized matching set only when the user explicitly
 * selects all (or opens a picker that needs all candidates). */
export async function fetchProjectCatalogSelectionRuntime(
  input: ProjectCatalogInput,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ProjectCatalogPageWire> {
  const result = await transport.request<ProjectCatalogPageWire>({
    method: 'GET',
    path: `/project-catalog/selection${catalogQuery({ ...input, cursor: undefined, page: undefined, limit: undefined })}`,
    headers: input.organizationScope ? { [ORGANIZATION_SCOPE_HEADER]: input.organizationScope } : undefined,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requirePage<ProjectCatalogPageWire>(result.data)
}

export type CatalogSearchHitWire = components['schemas']['CatalogSearchItem']
export type CatalogSearchPageWire = components['schemas']['CatalogSearchPage']

export async function fetchProjectCatalogSearchRuntime(
  input: { q: string; page: number; limit?: number; organizationScope?: string },
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<CatalogSearchPageWire> {
  const query = new URLSearchParams({ q: input.q, page: String(input.page), limit: String(input.limit ?? 18) })
  const result = await transport.request<CatalogSearchPageWire>({
    method: 'GET',
    path: `/project-catalog/search?${query.toString()}`,
    headers: input.organizationScope ? { [ORGANIZATION_SCOPE_HEADER]: input.organizationScope } : undefined,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  const data = result.data
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)
    || !Number.isInteger(data.total_count) || data.total_count < 0
    || !Number.isInteger(data.offset) || !Number.isInteger(data.page)
    || data.items.some((item) => !item || typeof item.key !== 'string'
      || !['project', 'part', 'file'].includes(item.kind)
      || !item.project || !Array.isArray(item.usage_path) || !Array.isArray(item.parent_path))) invalidResponse()
  return data
}

type CompleteProjectCatalogInput = Omit<ProjectCatalogInput, 'cursor' | 'limit'> & {
  status: ProjectCatalogStatusInput
}

type CompletePartCatalogInput = Omit<PartCatalogInput, 'cursor' | 'limit'> & {
  status: PartCatalogStatusInput
}

function nextPageCursor(page: { next_cursor?: string | null }): string | null {
  if (page.next_cursor == null) return null
  if (typeof page.next_cursor !== 'string' || page.next_cursor.length === 0) invalidResponse()
  return page.next_cursor
}

async function collectCompleteCatalog<TItem, TPage extends {
  items?: TItem[]
  total_count: number
  next_cursor?: string | null
  restarted: boolean
}>(
  fetchPage: (cursor: string | undefined) => Promise<TPage>,
  itemKey: (item: TItem) => string,
): Promise<{ items: TItem[]; totalCount: number; restarted: boolean }> {
  const items = new Map<string, TItem>()
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  let totalCount = 0
  let restarted = false

  for (let pageNumber = 0; pageNumber < MAX_COMPLETE_CATALOG_PAGES; pageNumber += 1) {
    const page = await fetchPage(cursor)
    totalCount = Math.max(totalCount, page.total_count)
    restarted ||= page.restarted
    for (const item of page.items ?? []) items.set(itemKey(item), item)

    const next = nextPageCursor(page)
    if (!next) {
      if (items.size < totalCount) {
        throw new ProjectCatalogRuntimeError(
          'The catalog ended before every authorized record was returned.',
          'catalog_incomplete',
        )
      }
      return { items: [...items.values()], totalCount, restarted }
    }
    if (seenCursors.has(next)) {
      throw new ProjectCatalogRuntimeError(
        'The catalog returned a repeated page cursor.',
        'catalog_cursor_loop',
      )
    }
    seenCursors.add(next)
    cursor = next
  }

  throw new ProjectCatalogRuntimeError(
    'The catalog exceeded the guarded page limit.',
    'catalog_cursor_limit',
  )
}

/** Reads one explicit project status to exhaustion. A later-page failure rejects
 * the entire read, so callers never mistake a first-page subset for a complete
 * catalog. */
export function fetchAllProjectCatalogRuntime(
  input: CompleteProjectCatalogInput,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
) {
  return collectCompleteCatalog<ProjectCatalogItemWire, ProjectCatalogPageWire>(
    (cursor) => fetchProjectCatalogRuntime({
      ...input,
      limit: COMPLETE_CATALOG_LIMIT,
      cursor,
    }, signal, transport),
    (item) => item.id,
  )
}

/** Reads one explicit part status to exhaustion for later Project-view facets
 * and actions. Project details still come from their bounded on-demand reads. */
export function fetchAllPartCatalogRuntime(
  input: CompletePartCatalogInput,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
) {
  return collectCompleteCatalog<PartCatalogItemWire, PartCatalogPageWire>(
    (cursor) => fetchPartCatalogRuntime({
      ...input,
      limit: COMPLETE_CATALOG_LIMIT,
      cursor,
    }, signal, transport),
    (item) => `${item.project_id}:${item.part_id}`,
  )
}

function identityElements(identity: ProjectCatalogIdentity): readonly unknown[] {
  return [
    identity.organizationId ?? null,
    identity.userId ?? null,
    identity.accessContext,
  ]
}

function catalogInputElements(input: ProjectCatalogInput): readonly unknown[] {
  return [
    input.q ?? null,
    input.status ?? null,
    input.sort ?? DEFAULT_PROJECT_SORT,
    input.direction ?? DEFAULT_DIRECTION,
    input.limit ?? DEFAULT_LIMIT,
    input.cursor ?? null,
    input.page ?? null,
    input.groupId ?? null,
    input.groupIds ?? [],
    input.projectIds ?? [],
    input.updatedWithinDays ?? null,
    input.ungrouped ?? false,
  ]
}

function partCatalogInputElements(input: PartCatalogInput): readonly unknown[] {
  return [
    input.q ?? null,
    input.status ?? null,
    input.sort ?? DEFAULT_PART_SORT,
    input.direction ?? DEFAULT_DIRECTION,
    input.limit ?? DEFAULT_LIMIT,
    input.cursor ?? null,
    input.page ?? null,
    input.projectLens ?? null,
    input.groupId ?? null,
    input.projectIds ?? [],
    input.kinds ?? [],
    input.projectStatus ?? null,
    input.updatedWithinDays ?? null,
  ]
}

/** Cache key for one exact projects-catalog page. The namespace is new —
 * the legacy `['projects']` full-array entry stays untouched. */
export function projectCatalogQueryKey(
  identity: ProjectCatalogIdentity,
  input: ProjectCatalogInput,
): readonly unknown[] {
  return ['project-catalog', ...identityElements(identity), ...catalogInputElements(input)]
}

/** Cache key for one exact part-catalog page. */
export function partCatalogQueryKey(
  identity: ProjectCatalogIdentity,
  input: PartCatalogInput,
): readonly unknown[] {
  return ['part-catalog', ...identityElements(identity), ...partCatalogInputElements(input)]
}

/** Headless query options for the projects catalog: identity-scoped key and
 * the runtime fetcher with TanStack's query-function signal. The
 * organization scope is CAPTURED at construction and bound to the request
 * via the transport's organization header, so a queued or retried entry
 * created under organization A can never fetch or cache organization B's
 * payload after a live org switch — the transport's existing
 * `organization_context_conflict` guard rejects it before dispatch. The
 * captured USER is likewise bound into the DEFAULT transport's auth port,
 * so a same-organization user switch rejects `unauthenticated` before
 * dispatch instead of fetching user B's payload under user A's key. An
 * options entry whose captured identity lacks the organization or the user
 * fails closed instead of dispatching in an unknown scope. Consumers pass
 * the result to their own `useQuery` (the Designer's feature hook stays the
 * thin owner of surface state); an injectable transport keeps tests and
 * callers headless. */
export interface ProjectCatalogQueryOptions {
  queryKey: readonly unknown[]
  queryFn: (context: { signal?: AbortSignal }) => Promise<ProjectCatalogPageWire>
  staleTime: number
}

export function projectCatalogQueryOptions(
  identity: ProjectCatalogIdentity,
  input: ProjectCatalogInput,
  transport?: CommandTransport,
): ProjectCatalogQueryOptions {
  // Captured by value at construction — the identity object can never be
  // mutated into a different scope afterwards. The missing-scope check
  // runs at query-function dispatch, not construction, so hooks may build
  // options while the identity is still loading and gate with `enabled`.
  const captured = {
    organizationId: identity.organizationId,
    userId: identity.userId,
  }
  return {
    queryKey: projectCatalogQueryKey(identity, input),
    queryFn: ({ signal }) => {
      if (!captured.organizationId || !captured.userId) {
        return Promise.reject(new ProjectCatalogRuntimeError(
          'The catalog scope is not available for this query.',
          'catalog_scope_unavailable',
        ))
      }
      return fetchProjectCatalogRuntime(
        { ...input, organizationScope: captured.organizationId },
        signal,
        transport ?? subjectBoundDefaultTransport(captured.userId),
      )
    },
    staleTime: 30_000,
  }
}

/** Headless query options for the part catalog — same captured-scope
 * binding as the projects catalog: organization captured at construction,
 * bound through the request header, the captured user bound into the
 * DEFAULT transport's auth port, and fail-closed when the identity is
 * incomplete. */
export interface PartCatalogQueryOptions {
  queryKey: readonly unknown[]
  queryFn: (context: { signal?: AbortSignal }) => Promise<PartCatalogPageWire>
  staleTime: number
}

export function partCatalogQueryOptions(
  identity: ProjectCatalogIdentity,
  input: PartCatalogInput,
  transport?: CommandTransport,
): PartCatalogQueryOptions {
  // Same captured-scope binding as the projects catalog.
  const captured = {
    organizationId: identity.organizationId,
    userId: identity.userId,
  }
  return {
    queryKey: partCatalogQueryKey(identity, input),
    queryFn: ({ signal }) => {
      if (!captured.organizationId || !captured.userId) {
        return Promise.reject(new ProjectCatalogRuntimeError(
          'The catalog scope is not available for this query.',
          'catalog_scope_unavailable',
        ))
      }
      return fetchPartCatalogRuntime(
        { ...input, organizationScope: captured.organizationId },
        signal,
        transport ?? subjectBoundDefaultTransport(captured.userId),
      )
    },
    staleTime: 30_000,
  }
}
