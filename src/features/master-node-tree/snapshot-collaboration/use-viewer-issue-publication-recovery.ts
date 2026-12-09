import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import type { IssueProjectionWire } from '@/features/_shared'

import {
  listPendingIssuePublications,
  pendingIssuePublicationRevision,
  readPendingIssuePublication,
  subscribePendingIssuePublications,
  type ViewerIssuePublicationTarget,
} from './lib/pending-issue-publication-store'
import { createViewerIssuePublicationController } from './use-viewer-issue-publication'
import type { ViewerIssueListSession } from './use-viewer-issue-list'
import type {
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeViewerIssueHost,
} from './types'

export function viewerIssuePublicationTarget(
  host: MasterNodeTreeViewerIssueHost,
  issueList: ViewerIssueListSession,
  target: MasterNodeTreeSnapshotTarget,
): ViewerIssuePublicationTarget | null {
  if (target.revisionNumber === null) return null
  return {
    actorId: host.actorId,
    organizationId: host.organizationId,
    projectId: host.projectId,
    partId: target.partId,
    releaseNodeId: target.nodeId,
    revisionNumber: target.revisionNumber,
    draftId: target.draftOwn ? target.draftId ?? null : null,
    fileVersionId: target.fileVersionId,
    dimension: target.mode,
    contextKey: issueList.issueViewport.scope.contextKey,
    operationEpoch: issueList.issueViewport.scope.operationEpoch,
    selectedIssueId: issueList.selected?.id ?? null,
  }
}

/** The stable resource match allowed across a real viewer remount. */
export function sameViewerIssuePublicationResource(
  stored: ViewerIssuePublicationTarget,
  current: ViewerIssuePublicationTarget,
): boolean {
  return stored.actorId === current.actorId
    && stored.organizationId === current.organizationId
    && stored.projectId === current.projectId
    && stored.partId === current.partId
    && stored.releaseNodeId === current.releaseNodeId
    && stored.revisionNumber === current.revisionNumber
    && stored.draftId === current.draftId
    && stored.fileVersionId === current.fileVersionId
    && stored.dimension === current.dimension
    && stored.contextKey === current.contextKey
    && stored.selectedIssueId === current.selectedIssueId
}

interface ActiveRecoveryContext {
  canRead: boolean
  canWrite: boolean
  target: ViewerIssuePublicationTarget | null
}

class RecoveryContextRef {
  #current: ActiveRecoveryContext | null = null

  read(): ActiveRecoveryContext | null {
    return this.#current
  }

  set(current: ActiveRecoveryContext | null): void {
    this.#current = current
  }
}

/**
 * Subscribe before a composer is rearmed. Only operations that existed when
 * this viewer/identity mounted are recovery candidates, so the active
 * composer remains the sole caller for work it begins in this mount.
 */
export function useViewerIssuePublicationRecovery({
  host,
  issueList,
  target,
}: {
  host: MasterNodeTreeViewerIssueHost
  issueList: ViewerIssueListSession
  target: MasterNodeTreeSnapshotTarget
}) {
  const publication = host.publication
  const currentTarget = viewerIssuePublicationTarget(host, issueList, target)
  const [active] = useState(() => new RecoveryContextRef())
  useLayoutEffect(() => {
    active.set({ canRead: host.canRead, canWrite: host.canWrite, target: currentTarget })
    return () => active.set(null)
  }, [active, currentTarget, host.canRead, host.canWrite])

  useSyncExternalStore(
    subscribePendingIssuePublications,
    pendingIssuePublicationRevision,
    pendingIssuePublicationRevision,
  )
  const capturedOperations = useMemo(() => new Set(listPendingIssuePublications(
    host.actorId,
    host.organizationId,
  ).map((record) => record.operationId)), [host.actorId, host.organizationId])
  const record = currentTarget ? listPendingIssuePublications(
    host.actorId,
    host.organizationId,
  ).find((candidate) => (
    capturedOperations.has(candidate.operationId)
    && candidate.status !== 'definite_noncommit'
    && !(candidate.status === 'succeeded' && candidate.opened)
    && sameViewerIssuePublicationResource(candidate.target, currentTarget)
  )) ?? null : null

  const controller = useMemo(() => {
    if (!record || !publication) return null
    const storedTarget = record.target
    const operationId = record.operationId
    return createViewerIssuePublicationController({
      target: storedTarget,
      stage: publication.stage,
      uploadProvider: publication.uploadProvider,
      publish: publication.publish,
      getActiveTarget: () => {
        const current = active.read()
        if (!current?.canRead || !current.target
          || !sameViewerIssuePublicationResource(storedTarget, current.target)) return null
        const stored = readPendingIssuePublication(
          storedTarget.actorId,
          storedTarget.organizationId,
          operationId,
        )
        return stored?.status === 'succeeded' || current.canWrite ? storedTarget : null
      },
    })
  }, [active, publication, record])
  const [retryGeneration, setRetryGeneration] = useState(0)
  useEffect(() => {
    const retry = () => setRetryGeneration((current) => current + 1)
    window.addEventListener('online', retry)
    window.addEventListener('focus', retry)
    return () => {
      window.removeEventListener('online', retry)
      window.removeEventListener('focus', retry)
    }
  }, [])
  const attempted = useRef(new Set<string>())
  const running = useRef<string | null>(null)
  useEffect(() => {
    if (!record || !controller || !currentTarget) return
    const apply = (issue: IssueProjectionWire | null) => {
      const current = active.read()
      if (!issue || !current?.target
        || !sameViewerIssuePublicationResource(record.target, current.target)) return
      issueList.reconcileCreatedIssue(issue)
    }
    if (record.status === 'succeeded') {
      apply(controller.claimMatchingSuccess())
      return
    }
    if (!host.canRead || !host.canWrite || record.status === 'publishing') return
    if (record.status !== 'preparing' && record.status !== 'ready'
      && record.status !== 'unresolved') return
    const attemptKey = `${record.operationId}:${retryGeneration}`
    if (attempted.current.has(attemptKey) || running.current === record.operationId) return
    attempted.current.add(attemptKey)
    running.current = record.operationId
    const request = record.status === 'unresolved'
      ? controller.replay(record.operationId)
      : controller.publish(record.operationId)
    void request.then(apply, () => undefined).finally(() => {
      if (running.current === record.operationId) running.current = null
    })
  }, [active, controller, currentTarget, host.canRead, host.canWrite, issueList,
    record, retryGeneration])
}
