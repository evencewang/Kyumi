import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { fetchRevisionSummaries } from '@/features/_shared'

import type { MasterNodeTreeRevisionSummaryReadState } from '../MasterNodeTreeBrowseSurface.types'
import type { MasterNodeTreeRevisionHopperEntry } from './components/MasterNodeTreeRevisionHopper'
import { useMasterNodeTreeRevisionSummaries, fetchMasterNodeTreeRevisionSummariesByTarget } from '../use-master-node-tree-revision-summaries'
import {
  masterNodeTreeCachedRevisionSummaryTargets,
  masterNodeTreeRevisionSummariesQueryKey,
  masterNodeTreeRevisionSummaryTargetId,
  MASTER_NODE_TREE_REVISION_SUMMARIES_STALE_TIME_MS,
  type MasterNodeTreeRevisionSummariesIdentity,
  type MasterNodeTreeRevisionSummary,
  type MasterNodeTreeRevisionSummaryTarget,
} from '../lib/revision-summary-query'

export interface BrowseRevisionSummaryConnection {
  onHopperClose: () => void
  onHopperOpen: (
    partId: string,
    entries: readonly MasterNodeTreeRevisionHopperEntry[],
  ) => void
  readStateFor: (
    target: MasterNodeTreeRevisionSummaryTarget,
  ) => MasterNodeTreeRevisionSummaryReadState | undefined
  summaryFor: (
    target: MasterNodeTreeRevisionSummaryTarget,
  ) => MasterNodeTreeRevisionSummary | undefined
}

const EMPTY_CONNECTION: BrowseRevisionSummaryConnection = {
  onHopperClose: () => {},
  onHopperOpen: () => {},
  readStateFor: () => undefined,
  summaryFor: () => undefined,
}

function ConnectedRevisionSummaries({
  children,
  identity,
  stageTargets,
}: {
  children: (connection: BrowseRevisionSummaryConnection) => ReactNode
  identity: MasterNodeTreeRevisionSummariesIdentity
  stageTargets: readonly MasterNodeTreeRevisionSummaryTarget[]
}) {
  const queryClient = useQueryClient()
  const summaries = useMasterNodeTreeRevisionSummaries({
    ...identity,
    targets: stageTargets,
  })
  const [hopperReads, setHopperReads] = useState<ReadonlyMap<
    string,
    { status: 'pending' | 'success' | 'error'; error: unknown }
  >>(() => new Map())
  const stageTargetIds = useMemo(() => new Set(
    stageTargets.map(masterNodeTreeRevisionSummaryTargetId),
  ), [stageTargets])

  const onHopperOpen = useCallback((
    partId: string,
    entries: readonly MasterNodeTreeRevisionHopperEntry[],
  ) => {
    const fresh = masterNodeTreeCachedRevisionSummaryTargets(queryClient, identity)
    const missing = entries
      .map((entry) => ({ partId, releaseNodeId: entry.nodeId }))
      .filter((target) => !fresh.has(masterNodeTreeRevisionSummaryTargetId(target)))
    if (missing.length === 0) return
    setHopperReads((current) => {
      const next = new Map(current)
      for (const target of missing) {
        next.set(masterNodeTreeRevisionSummaryTargetId(target), { status: 'pending', error: null })
      }
      return next
    })
    void queryClient.fetchQuery({
      queryKey: masterNodeTreeRevisionSummariesQueryKey(identity, missing),
      staleTime: MASTER_NODE_TREE_REVISION_SUMMARIES_STALE_TIME_MS,
      queryFn: ({ signal }) => fetchMasterNodeTreeRevisionSummariesByTarget({
        projectId: identity.projectId,
        targets: missing,
        fetcher: fetchRevisionSummaries,
        signal,
      }),
    }).then(() => {
      setHopperReads((current) => {
        const next = new Map(current)
        for (const target of missing) {
          next.set(masterNodeTreeRevisionSummaryTargetId(target), { status: 'success', error: null })
        }
        return next
      })
    }).catch((error: unknown) => {
      setHopperReads((current) => {
        const next = new Map(current)
        for (const target of missing) {
          next.set(masterNodeTreeRevisionSummaryTargetId(target), { status: 'error', error })
        }
        return next
      })
    })
  }, [identity, queryClient])

  const readStateFor = useCallback((target: MasterNodeTreeRevisionSummaryTarget) => {
    const targetId = masterNodeTreeRevisionSummaryTargetId(target)
    if (stageTargetIds.has(targetId) && summaries.status === 'error') {
      return { target, status: 'error' as const, error: summaries.error }
    }
    if (summaries.summaryFor(target)) {
      return { target, status: 'success' as const, error: null }
    }
    const hopperRead = hopperReads.get(targetId)
    if (hopperRead) return { target, ...hopperRead }
    if (stageTargetIds.has(targetId)) {
      return { target, status: summaries.status, error: summaries.error }
    }
    return undefined
  }, [hopperReads, stageTargetIds, summaries])

  return children({
    onHopperClose: () => {},
    onHopperOpen,
    readStateFor,
    summaryFor: summaries.summaryFor,
  })
}

export function BrowseRevisionSummaryBoundary({
  children,
  identity,
  stageTargets,
}: {
  children: (connection: BrowseRevisionSummaryConnection) => ReactNode
  identity: MasterNodeTreeRevisionSummariesIdentity | null
  stageTargets: readonly MasterNodeTreeRevisionSummaryTarget[]
}) {
  if (!identity) return children(EMPTY_CONNECTION)
  const key = [
    identity.projectId,
    identity.organizationId,
    identity.userId,
    identity.accessContext,
  ].join('\u001f')
  return (
    <ConnectedRevisionSummaries identity={identity} key={key} stageTargets={stageTargets}>
      {children}
    </ConnectedRevisionSummaries>
  )
}
