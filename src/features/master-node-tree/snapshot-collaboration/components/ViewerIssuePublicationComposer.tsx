import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { IssueProjectionWire } from '@/features/_shared'

import {
  SideCardComposeTakeover,
  type SideCardComposePost,
} from '../../side-card/components/SideCardComposeTakeover'
import { useMentionPeople } from '../../side-card/components/MentionField'
import type { MasterNodeTreeCheckinFile } from '../../side-card/types'
import { issuePinWireGeometry } from '../lib/issue-feature-adapter'
import {
  sameViewerIssuePublicationTarget,
  type PendingIssuePublicationRecord,
  type ViewerIssuePublicationTarget,
} from '../lib/pending-issue-publication-store'
import { useViewerIssuePublication } from '../use-viewer-issue-publication'
import type { ViewerIssueListSession } from '../use-viewer-issue-list'
import type {
  MasterNodeTreeIssuePublicationPlacement,
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeViewerIssueHost,
} from '../types'

function composerFile(target: MasterNodeTreeSnapshotTarget): MasterNodeTreeCheckinFile {
  return {
    fileId: target.fileId,
    fileVersionId: target.fileVersionId,
    role: target.mode === '3d' ? 'model' : 'drawing',
    contentHash: target.contentHash,
    fileName: target.fileName,
    fileType: target.fileType,
    versionNumber: target.versionNumber,
    mimeType: target.mimeType,
    createdAt: target.createdAt,
    fileDeletedAt: target.fileDeletedAt,
  }
}

function restoredImages(record: PendingIssuePublicationRecord | null) {
  return record?.preparation.files.map((file) => ({
    id: file.localId,
    operationId: file.reserveOperationId,
    file: file.file,
    state: file.state === 'ready' ? 'uploaded' as const
      : file.state === 'failed' ? 'failed' as const
        : file.state === 'hashing' || file.state === 'uploading' ? 'uploading' as const
          : 'ready' as const,
    error: file.error,
    ...(file.stageFileId ? { attachmentId: file.stageFileId } : {}),
  })) ?? []
}

export function ViewerIssuePublicationComposer({
  host,
  issueList,
  onLeave,
  placement,
  target,
}: {
  host: MasterNodeTreeViewerIssueHost
  issueList: ViewerIssueListSession
  onLeave: () => void
  placement: MasterNodeTreeIssuePublicationPlacement
  target: MasterNodeTreeSnapshotTarget
}) {
  if (!host.canRead || !host.canWrite || !host.publication || target.revisionNumber === null || !placement.temporaryGeometry) return null
  return <ActiveViewerIssuePublicationComposer
    host={host}
    issueList={issueList}
    onLeave={onLeave}
    placement={placement}
    revisionNumber={target.revisionNumber}
    target={target}
  />
}

function ActiveViewerIssuePublicationComposer({
  host,
  issueList,
  onLeave,
  placement,
  revisionNumber,
  target,
}: {
  host: MasterNodeTreeViewerIssueHost
  issueList: ViewerIssueListSession
  onLeave: () => void
  placement: MasterNodeTreeIssuePublicationPlacement
  revisionNumber: number
  target: MasterNodeTreeSnapshotTarget
}) {
  const mayPublish = useRef(false)
  useLayoutEffect(() => {
    mayPublish.current = host.canRead && host.canWrite
    return () => { mayPublish.current = false }
  }, [host.canRead, host.canWrite])
  const requirePublishAccess = useCallback(() => {
    if (!mayPublish.current) throw new Error('You do not have permission to create issues here.')
  }, [])
  const mentionPeople = useMentionPeople(host.organizationId)
  const publicationTarget = useMemo<ViewerIssuePublicationTarget>(() => ({
    actorId: host.actorId,
    organizationId: host.organizationId,
    projectId: host.projectId,
    partId: target.partId,
    releaseNodeId: target.nodeId,
    revisionNumber,
    draftId: target.draftOwn ? target.draftId ?? null : null,
    fileVersionId: target.fileVersionId,
    dimension: target.mode,
    contextKey: issueList.issueViewport.scope.contextKey,
    operationEpoch: issueList.issueViewport.scope.operationEpoch,
    selectedIssueId: issueList.selected?.id ?? null,
  }), [host.actorId, host.organizationId, host.projectId, issueList.issueViewport.scope.contextKey,
    issueList.issueViewport.scope.operationEpoch, issueList.selected?.id, revisionNumber,
    target.draftId, target.draftOwn, target.fileVersionId, target.mode, target.nodeId, target.partId])
  const controllerOptions = useMemo(() => ({
    target: publicationTarget,
    stage: host.publication!.stage,
    uploadProvider: host.publication!.uploadProvider,
    publish: (input: Parameters<NonNullable<MasterNodeTreeViewerIssueHost['publication']>['publish']>[0]) => {
      requirePublishAccess()
      return host.publication!.publish(input)
    },
  }), [host.publication, publicationTarget, requirePublishAccess])
  const publication = useViewerIssuePublication(controllerOptions)
  const [operationId, setOperationId] = useState<string | null>(null)
  const matching = publication.pending.find((record) => (
    sameViewerIssuePublicationTarget(record.target, publicationTarget)
    && record.status !== 'definite_noncommit'
    && !(record.status === 'succeeded' && record.opened)
  )) ?? null
  const record = operationId
    ? publication.pending.find((candidate) => candidate.operationId === operationId) ?? matching
    : matching

  const acceptResult = (issue: IssueProjectionWire) => {
    if (!issueList.reconcileCreatedIssue(issue)) return
    placement.onPublished?.(issue)
  }
  useEffect(() => {
    const success = publication.claimMatchingSuccess()
    if (success) acceptResult(success)
    // The store revision in `pending` is the trigger. Controller callbacks are
    // stable for this exact captured target and must not reopen an old result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publication.pending])

  const publish = async (input: SideCardComposePost, files: readonly File[]) => {
    requirePublishAccess()
    const pending = record && (record.status === 'preparing' || record.status === 'ready'
      || record.status === 'unresolved') ? record : null
    const begun = pending ?? publication.begin({
      composer: {
        kind: input.issueType,
        title: input.title,
        body: input.body,
        severity: input.severity,
        mentions: input.mentions,
      },
      geometry: issuePinWireGeometry(placement.temporaryGeometry!),
      files,
    })
    setOperationId(begun.operationId)
    const issue = begun.status === 'unresolved'
      ? await publication.replay(begun.operationId)
      : await publication.publish(begun.operationId)
    if (!issue) return
    acceptResult(issue)
    return { issueId: issue.id }
  }

  return <SideCardComposeTakeover
    files={[composerFile(target)]}
    initial={record ? {
      kind: record.composer.kind,
      severity: record.composer.severity,
      title: record.composer.title,
      body: record.composer.body,
      fileVersionId: record.target.fileVersionId,
      operationId: record.operationId,
      images: restoredImages(record),
    } : {
      fileVersionId: target.fileVersionId,
      // GD&T's Raise issue prefills the title (5.3, card 2.31's PinDraft.title).
      ...(placement.targetLine != null && placement.title ? { title: placement.title } : {}),
    }}
    mentionPeople={mentionPeople}
    onClose={placement.onCancel}
    onDiscardDraft={placement.onCancel}
    onKeepDraft={() => { /* Pin publications are never ordinary kept drafts. */ }}
    onDraftPresentationChange={placement.onPresentationChange}
    pinTarget={placement.targetLine ?? null}
    publication={{
      record,
      publish,
      cancel: async () => {
        if (!record) return true
        return publication.cancel(record.operationId)
      },
      removeImage: async () => {
        if (!record) return true
        const removed = await publication.cancel(record.operationId)
        if (removed) setOperationId(null)
        return removed
      },
      keepPendingAndLeave: (leaveHost) => {
        placement.onCancel()
        if (leaveHost) onLeave()
      },
    }}
    viewerId={host.actorId}
  />
}
