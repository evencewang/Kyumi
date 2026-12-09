import type { QueryClient } from '@tanstack/react-query'

import type {
  RevisionSummary,
  RevisionSummaryCounts,
  RevisionSummaryEditor,
  RevisionSummaryLastEdit,
  RevisionSummaryTargetInput,
} from '@/features/_shared'

/**
 * Frontend domain view of the read-only revision-summaries contract
 * (POST /v1/projects/{project_id}/collaboration/revision-summaries). The
 * authoritative wire shape is owned by the generated OpenAPI schema; these
 * public names alias the shared transport's already-exported camelCase
 * types (one declaration, no duplicates) — the feature may import
 * `_shared`, never the reverse — and are what the master-node-tree
 * surface consumes.
 */
export type MasterNodeTreeRevisionSummaryTarget = RevisionSummaryTargetInput

export type MasterNodeTreeRevisionSummaryPriorityCounts = RevisionSummaryCounts

export type MasterNodeTreeRevisionSummaryEditor = RevisionSummaryEditor

export type MasterNodeTreeRevisionSummaryLastEdit = RevisionSummaryLastEdit

export type MasterNodeTreeRevisionSummary = RevisionSummary

export type MasterNodeTreeRevisionSummariesIdentity = {
  projectId: string
  organizationId: string | undefined
  userId: string | undefined
  accessContext: string
}

/** The backend rejects more than 100 raw submitted targets per request. */
export const MASTER_NODE_TREE_REVISION_SUMMARIES_MAX_TARGETS_PER_REQUEST = 100

export const MASTER_NODE_TREE_REVISION_SUMMARIES_STALE_TIME_MS = 30 * 1000

const TARGET_ID_SEPARATOR = '\u001f'

export function masterNodeTreeRevisionSummaryTargetId(
  target: MasterNodeTreeRevisionSummaryTarget,
): string {
  return `${target.partId}${TARGET_ID_SEPARATOR}${target.releaseNodeId}`
}

function compareTargets(
  left: MasterNodeTreeRevisionSummaryTarget,
  right: MasterNodeTreeRevisionSummaryTarget,
): number {
  return left.partId.localeCompare(right.partId)
    || left.releaseNodeId.localeCompare(right.releaseNodeId)
}

export function canonicalizeMasterNodeTreeRevisionSummaryTargets(
  targets: readonly MasterNodeTreeRevisionSummaryTarget[],
): MasterNodeTreeRevisionSummaryTarget[] {
  const seen = new Set<string>()
  const canonical: MasterNodeTreeRevisionSummaryTarget[] = []
  for (const target of [...targets].sort(compareTargets)) {
    const id = masterNodeTreeRevisionSummaryTargetId(target)
    if (seen.has(id)) continue
    seen.add(id)
    canonical.push(target)
  }
  return canonical
}

export function canonicalMasterNodeTreeRevisionSummaryTargetIds(
  targets: readonly MasterNodeTreeRevisionSummaryTarget[],
): string[] {
  return canonicalizeMasterNodeTreeRevisionSummaryTargets(targets)
    .map(masterNodeTreeRevisionSummaryTargetId)
}

export function chunkMasterNodeTreeRevisionSummaryTargets(
  targets: readonly MasterNodeTreeRevisionSummaryTarget[],
): MasterNodeTreeRevisionSummaryTarget[][] {
  const canonical = canonicalizeMasterNodeTreeRevisionSummaryTargets(targets)
  const chunks: MasterNodeTreeRevisionSummaryTarget[][] = []
  for (let index = 0; index < canonical.length; index += MASTER_NODE_TREE_REVISION_SUMMARIES_MAX_TARGETS_PER_REQUEST) {
    chunks.push(canonical.slice(
      index,
      index + MASTER_NODE_TREE_REVISION_SUMMARIES_MAX_TARGETS_PER_REQUEST,
    ))
  }
  return chunks
}

/**
 * Cache key for one exact canonical target set. The identity part (org, user,
 * access context) is explicit because summaries are visibility-scoped: two
 * users, organizations, or access contexts must never share an entry.
 */
/** Every revision-summaries entry of one project, for every identity. */
export function masterNodeTreeProjectSummariesKeyPrefix(projectId: string) {
  return ['issues', projectId, 'master-node-tree', 'revision-summaries'] as const
}

export function masterNodeTreeRevisionSummariesQueryKey(
  identity: MasterNodeTreeRevisionSummariesIdentity,
  targets: readonly MasterNodeTreeRevisionSummaryTarget[],
): readonly unknown[] {
  return [
    ...masterNodeTreeProjectSummariesKeyPrefix(identity.projectId),
    identity.organizationId ?? null,
    identity.userId ?? null,
    identity.accessContext,
    ...canonicalMasterNodeTreeRevisionSummaryTargetIds(targets),
  ]
}

/**
 * Prefix shared by every revision-summaries entry of one identity. Used to
 * read cached summaries across differently shaped target sets (a stage
 * subset and a hopper candidate set) without a second state store.
 */
export function masterNodeTreeRevisionSummariesKeyPrefix(
  identity: MasterNodeTreeRevisionSummariesIdentity,
): readonly unknown[] {
  return [
    ...masterNodeTreeProjectSummariesKeyPrefix(identity.projectId),
    identity.organizationId ?? null,
    identity.userId ?? null,
    identity.accessContext,
  ]
}

export type MasterNodeTreeRevisionSummariesByTarget = Map<string, MasterNodeTreeRevisionSummary>

export function mapMasterNodeTreeRevisionSummariesByTarget(
  summaries: readonly MasterNodeTreeRevisionSummary[],
): MasterNodeTreeRevisionSummariesByTarget {
  const map: MasterNodeTreeRevisionSummariesByTarget = new Map()
  for (const item of summaries) {
    map.set(masterNodeTreeRevisionSummaryTargetId(item), item)
  }
  return map
}

function isSameIdentityPrefix(
  queryKey: readonly unknown[],
  prefix: readonly unknown[],
): boolean {
  if (queryKey.length < prefix.length) return false
  return prefix.every((element, index) => queryKey[index] === element)
}

/**
 * A cached entry is presentable while it holds resolved data that has not
 * failed: a denied refetch must not resurrect the pre-denial aggregate.
 * Entries reset or removed by the cache lose their data and return null, so
 * an access change (which the freshness hook RESETS) still drops them at once.
 *
 * An invalidated entry stays on show while its refetch runs (5.24, batch-3
 * F3). A live event invalidates the family on every write, a reply included,
 * and hiding the entry then blanked every card's issue counts and byline,
 * and the side card's severity pill and Edited line, for the whole round
 * trip, once per event: the MNT flickered on each reply. The answer replaces
 * the numbers in place, as the side card's own list holds its rows (CF2).
 * Freshness is still judged apart: an invalidated entry is never FRESH
 * (`masterNodeTreeCachedRevisionSummaryTargets`), so a hopper open reads it
 * again.
 */
function presentableSummaryData(query: {
  state: { data: unknown; status: string }
}): Map<string, MasterNodeTreeRevisionSummary> | null {
  if (!(query.state.data instanceof Map)) return null
  if (query.state.status === 'error') return null
  return query.state.data
}

/**
 * Union of every presentable cached summary under one identity, freshest
 * write per target wins. This is what makes cache reuse work when the same
 * target is requested as a stage subset and again inside a hopper candidate
 * set: the hopper fetches only the missing candidates, and hover reads the
 * union. Presentability means a failed, invalidated, reset, or removed entry
 * never re-serves stale access data.
 */
export function masterNodeTreeCachedRevisionSummaries(
  queryClient: QueryClient,
  identity: MasterNodeTreeRevisionSummariesIdentity,
): MasterNodeTreeRevisionSummariesByTarget {
  const prefix = masterNodeTreeRevisionSummariesKeyPrefix(identity)
  const merged: MasterNodeTreeRevisionSummariesByTarget = new Map()
  const updatedAtByTarget = new Map<string, number>()
  const queries = queryClient.getQueryCache().getAll()
    .filter((query) => isSameIdentityPrefix(query.queryKey, prefix))
  // Each target's newest failed read (5.24b): the target ids follow the
  // identity prefix in the key. An invalidated entry is shown only while its
  // own refetch is out; once a read of that target has failed as late as the
  // entry's data, or later, the entry never fills the target in: an honest
  // absence, never an older count (a hopper's copy of a stage target).
  const failedAtByTarget = new Map<string, number>()
  for (const query of queries) {
    if (query.state.status !== 'error') continue
    for (const targetId of query.queryKey.slice(prefix.length)) {
      if (typeof targetId !== 'string') continue
      const failedAt = query.state.errorUpdatedAt
      if (failedAt > (failedAtByTarget.get(targetId) ?? -1)) failedAtByTarget.set(targetId, failedAt)
    }
  }
  for (const query of queries) {
    const data = presentableSummaryData(query)
    if (!data) continue
    for (const [targetId, summary] of data) {
      if (query.state.isInvalidated
        && (failedAtByTarget.get(targetId) ?? -1) >= query.state.dataUpdatedAt) continue
      if ((updatedAtByTarget.get(targetId) ?? -1) >= query.state.dataUpdatedAt) continue
      updatedAtByTarget.set(targetId, query.state.dataUpdatedAt)
      merged.set(targetId, summary)
    }
  }
  return merged
}

/**
 * Stable snapshot for React's external-store subscription. `useSyncExternalStore`
 * compares snapshots by identity, so the union is memoized per query client and
 * identity: the same Map object is returned until the underlying version
 * changes, and each identity keeps only its latest snapshot (no growth).
 */
const unionSnapshotCache = new WeakMap<
  QueryClient,
  Map<string, { version: string; union: MasterNodeTreeRevisionSummariesByTarget }>
>()

export function masterNodeTreeRevisionSummariesSnapshot(
  queryClient: QueryClient,
  identity: MasterNodeTreeRevisionSummariesIdentity,
): MasterNodeTreeRevisionSummariesByTarget {
  const version = masterNodeTreeCachedRevisionSummariesVersion(queryClient, identity)
  const identityKey = [
    identity.projectId,
    identity.organizationId ?? '',
    identity.userId ?? '',
    identity.accessContext,
  ].join('\u001f')
  let perClient = unionSnapshotCache.get(queryClient)
  if (!perClient) {
    perClient = new Map()
    unionSnapshotCache.set(queryClient, perClient)
  }
  const cached = perClient.get(identityKey)
  if (cached && cached.version === version) return cached.union
  const union = masterNodeTreeCachedRevisionSummaries(queryClient, identity)
  perClient.set(identityKey, { version, union })
  return union
}

/**
 * The exact targets whose cached summaries are still FRESH for this
 * identity: presentable (resolved, not failed, not invalidated) and inside
 * the staleness window. This is the hopper-OPEN primitive — candidates minus
 * this set are the missing targets to batch-fetch, so expired or invalidated
 * entries are refetched instead of being treated as fresh forever. The
 * `now`/`staleTime` options are the ordinary TTL seams, no fuzz.
 */
export function masterNodeTreeCachedRevisionSummaryTargets(
  queryClient: QueryClient,
  identity: MasterNodeTreeRevisionSummariesIdentity,
  options: { staleTime?: number; now?: number } = {},
): ReadonlySet<string> {
  const staleTime = options.staleTime ?? MASTER_NODE_TREE_REVISION_SUMMARIES_STALE_TIME_MS
  const now = options.now ?? Date.now()
  const fresh = new Set<string>()
  for (const query of queryClient.getQueryCache().getAll()) {
    if (!isSameIdentityPrefix(query.queryKey, masterNodeTreeRevisionSummariesKeyPrefix(identity))) continue
    // Invalidated: shown until its answer lands, but never fresh.
    if (query.state.isInvalidated) continue
    const data = presentableSummaryData(query)
    if (!data) continue
    if (now - query.state.dataUpdatedAt >= staleTime) continue
    for (const targetId of data.keys()) {
      fresh.add(targetId)
    }
  }
  return fresh
}

/**
 * Stable snapshot for React's external-store subscription: the returned
 * string changes identity only when a cached entry under this exact identity
 * is added, removed, reset, updated, or fails (its `errorUpdatedAt`, which
 * can hide another entry's copy of a target, 5.24b) — so `useSyncExternalStore`
 * re-renders on real changes instead of every snapshot read. An invalidation
 * alone changes nothing on show (the entry stays presentable until its
 * answer), so it is no part of the stamp: a live event redraws nothing until
 * the new numbers land.
 */
export function masterNodeTreeCachedRevisionSummariesVersion(
  queryClient: QueryClient,
  identity: MasterNodeTreeRevisionSummariesIdentity,
): string {
  const prefix = masterNodeTreeRevisionSummariesKeyPrefix(identity)
  const stamps: string[] = []
  for (const query of queryClient.getQueryCache().getAll()) {
    if (!isSameIdentityPrefix(query.queryKey, prefix)) continue
    stamps.push(
      `${query.queryHash}:${query.state.status}:${query.state.dataUpdatedAt}:${query.state.errorUpdatedAt}`,
    )
  }
  return stamps.sort().join('|')
}
