import {
  useCallback,
  useMemo,
  useRef,
  useState,
} from 'react'

import {
  addCollaborationMessage,
  archiveCollaborationIssue,
  fetchExactRevisionCollaboration,
  fetchIssue,
  fetchIssueMessages,
  getProjectPermissionReason,
  placeRevisionPin,
  raiseRevisionIssue,
  useProjectPermissionContext,
  runWithStableCommandIdentity,
  type CommandTransport,
  uploadThreadAttachmentToSignedUrl,
} from '@/features/_shared'
import { useOrganization } from '@/features/org-context'
import { UprevDockedReview } from '@/features/uprev'
import {
  archiveIssueFeatureIssue,
  carryIssueFeatureIssue,
  completeIssueFeatureTask,
  createIssueFeatureBoundTransport,
  createIssueFeatureFailClosedTransport,
  createIssueFeatureIssue,
  createIssueFeatureTask,
  deleteIssueFeatureComment,
  deleteIssueFeatureIssue,
  editIssueFeatureComment,
  deleteIssueFeaturePin,
  followIssueFeatureIssue,
  getIssueFeatureImageUrl,
  putIssueFeaturePin,
  placeIssueFeaturePin,
  readIssueFeatureIssue,
  readIssueFeatureBucket,
  readIssueFeatureMessages,
  recordIssueFeatureRead,
  reopenIssueFeatureTask,
  replyIssueFeatureMessage,
  requireIssueFeatureScope,
  resolveIssueFeatureRemoveImageIntent,
  restoreIssueFeatureIssue,
  scrapIssueFeatureTask,
  setIssueFeatureStatus,
  updateIssueFeatureTask,
  updateIssueFeatureSeverity,
  updateIssueFeatureFields,
  issueFeatureIntentKey,
  uploadIssueFeatureImage,
  useViewerProjectAccess,
  type ViewerProjectAccessReader,
  type MntIssueFeatureScope,
  type MasterNodeTreeDockedReview,
  type MasterNodeTreeReviewAnswered,
  type MasterNodeTreeReviewReturn,
  type MasterNodeTreeSnapshotCollaborationPort,
  type MasterNodeTreeIssueFeaturePort,
  type MasterNodeTreeViewerMode,
} from '@/features/master-node-tree'
import { useAuth } from '@/hooks/use-auth'

import { MasterNodeTreeSnapshotViewer } from './MasterNodeTreeSnapshotViewer'
import { MasterNodeTreeRevisionComparisonViewer } from './MasterNodeTreeRevisionComparisonViewer'

interface UseMasterNodeTreeSnapshotCollaborationPortInput {
  projectId: string
  /** Injectable shared transport for headless tests; the live default applies when absent. */
  transport?: CommandTransport
  readAccess?: ViewerProjectAccessReader
}

export function useMasterNodeTreeSnapshotCollaborationPort(
  { projectId, transport: injectedTransport, readAccess }: UseMasterNodeTreeSnapshotCollaborationPortInput,
): MasterNodeTreeSnapshotCollaborationPort {
  const projectPermissions = useProjectPermissionContext()
  const { user } = useAuth()
  const organization = useOrganization()
  // The owner is the actual auth subject and the org is the ACTIVE one — never
  // a profile "home org". Commands fail closed unless both are confirmed.
  const ownerKey = user?.id ?? ''
  const organizationId = organization.activeOrganization?.id ?? ''
  const [lastViewerMode, setLastViewerMode] = useState<MasterNodeTreeViewerMode | null>(null)
  const operationIds = useRef(new Map<string, string>())
  const canCreateThreads = projectPermissions.can('threads.write')
  const threadDisabledReason = getProjectPermissionReason('threads.write')
  const issueIdentityConfirmed = Boolean(ownerKey && organizationId && projectId)

  // The REAL identity binding: the default transport is subject-bound to the
  // captured owner (checked inside the async token fetch, not before it) and
  // carries the captured ACTIVE organization as its selector header, so the
  // shared transport's organization-conflict guard fails closed on an org
  // switch. An unconfirmed identity gets a transport that dispatches nothing,
  // and an old callback keeps the transport of the identity that created it.
  const boundTransport = useMemo(() => (
    ownerKey && organizationId
      ? createIssueFeatureBoundTransport({ ownerKey, organizationId })
      : createIssueFeatureFailClosedTransport()
  ), [organizationId, ownerKey])
  const transport = injectedTransport ?? boundTransport
  const viewerAccess = useViewerProjectAccess({
    actorId: ownerKey,
    organizationId,
    projectId,
    transport,
    readAccess,
  })
  const canReadIssues = issueIdentityConfirmed && viewerAccess.canRead
  const canWriteIssues = canReadIssues && viewerAccess.canWrite
  const canComment = canReadIssues && (viewerAccess.canComment ?? viewerAccess.canWrite)
  const reportViewerAccessRefusal = viewerAccess.reportRefusal

  /**
   * Legacy-surface command identity: one unambiguous JSON key per intent —
   * owner, org, project, Part/Check-in, file-or-null, type, and the full
   * payload — so retries reuse the same operation ID (no rotation) and
   * colon-collision concatenation cannot merge two different intents.
   */
  const withStableLegacyOperation = useCallback(
    (
      kind: string,
      fields: Record<string, unknown>,
      execute: (operationId: string) => Promise<void>,
      held?: string,
    ): Promise<void> => (held ? execute(held) : runWithStableCommandIdentity({
      identities: operationIds.current,
      intentKey: issueFeatureIntentKey(kind, {
        ownerKey,
        organizationId,
        ...fields,
      }),
      createIdentity: () => crypto.randomUUID(),
      execute,
    })),
    [organizationId, ownerKey],
  )

  const createThread = useCallback<MasterNodeTreeSnapshotCollaborationPort['issues']['create']>(
    async (input) => {
      const scope: MntIssueFeatureScope = { ownerKey, organizationId }
      requireIssueFeatureScope(scope)
      await withStableLegacyOperation('create', {
        projectId: input.projectId,
        partId: input.partId,
        revisionNumber: input.revisionNumber,
        draftId: input.draftId ?? null,
        fileVersionId: input.fileVersionId,
        threadType: input.issueType ?? null,
        title: input.title,
        body: input.body,
        severity: input.severity,
        mentions: input.mentions ?? [],
        operationId: input.operationId ?? null,
      }, (operationId) => raiseRevisionIssue({
        partId: input.partId,
        revisionNumber: input.revisionNumber,
        operationId,
        command: {
          file_version_id: input.fileVersionId,
          ...(input.draftId ? { draft_id: input.draftId } : {}),
          thread_type: input.issueType ?? 'note',
          title: input.title,
          body: input.body,
          severity: input.severity,
          message_type: 'comment',
          annotation_page_number: 1,
          workflow_status: 'open',
          ...(input.mentions?.length ? { mentions: [...input.mentions] } : {}),
        },
      }, transport).then(() => undefined), input.operationId)
    },
    [organizationId, ownerKey, transport, withStableLegacyOperation],
  )
  const readMessages = useCallback<MasterNodeTreeSnapshotCollaborationPort['issues']['readMessages']>(
    async (threadId, signal) => {
      try {
        const page = await fetchIssueMessages(threadId, { signal }, transport)
        return page.messages ?? []
      } catch (error) {
        reportViewerAccessRefusal(error)
        throw error
      }
    },
    [reportViewerAccessRefusal, transport],
  )
  const reply = useCallback<MasterNodeTreeSnapshotCollaborationPort['issues']['reply']>(
    async (input) => {
      const scope: MntIssueFeatureScope = { ownerKey, organizationId }
      requireIssueFeatureScope(scope)
      try {
        await withStableLegacyOperation('reply', {
          projectId: input.projectId,
          threadId: input.issueId,
          body: input.body,
          mentions: input.mentions ?? [],
          operationId: input.operationId ?? null,
        }, (operationId) => addCollaborationMessage({
          issueId: input.issueId,
          body: input.body,
          ...(input.mentions?.length ? { mentions: input.mentions } : {}),
          operationId,
        }, transport).then(() => undefined), input.operationId)
      } catch (error) {
        // Project comments use this legacy callback rather than the viewer's
        // discussion controller. Share the same denial state after a downgrade.
        reportViewerAccessRefusal(error)
        throw error
      }
    },
    [organizationId, ownerKey, reportViewerAccessRefusal, transport, withStableLegacyOperation],
  )
  // Archive is a reversible marker. The legacy surface previously mapped
  // archive to the permanent delete client; that mapping is removed and no
  // fallback in this port may delete under the Archive label.
  const archive = useCallback<MasterNodeTreeSnapshotCollaborationPort['issues']['archive']>(
    async (input) => {
      const scope: MntIssueFeatureScope = { ownerKey, organizationId }
      requireIssueFeatureScope(scope)
      await withStableLegacyOperation('archive', {
        projectId: input.projectId,
        threadId: input.issueId,
        operationId: input.operationId ?? null,
      }, (operationId) => archiveCollaborationIssue({
        issueId: input.issueId,
        expectedVersion: null,
        operationId,
      }, transport).then(() => undefined), input.operationId)
    },
    [organizationId, ownerKey, transport, withStableLegacyOperation],
  )

  const feature = useMemo<MasterNodeTreeIssueFeaturePort>(() => ({
    identity: {
      ownerKey: ownerKey || 'unknown-owner',
      organizationId: organizationId || 'unknown-org',
    },
    readBucket: (input) => readIssueFeatureBucket(input, transport),
    readIssue: (input) => readIssueFeatureIssue(input, transport),
    readMessages: (input) => readIssueFeatureMessages(input, transport),
    createIssue: (input) => createIssueFeatureIssue({
      projectId: input.projectId,
      partId: input.partId,
      revisionNumber: input.revisionNumber,
      draftId: input.draftId ?? null,
      fileVersionId: input.fileVersionId,
      title: input.title,
      body: input.body,
      severity: input.severity,
      ...(input.mentions?.length ? { mentions: input.mentions } : {}),
      ...(input.issueType ? { issueType: input.issueType } : {}),
      ...(input.task ? { task: input.task } : {}),
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    updateSeverity: (input) => updateIssueFeatureSeverity({
      issueId: input.issueId,
      severity: input.severity,
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    updateFields: (input) => updateIssueFeatureFields({
      issueId: input.issueId,
      field: input.field,
      value: input.value,
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    // The five task commands (R60, R124); each carries its own operation id.
    createTask: (input) => createIssueFeatureTask({
      issueId: input.issueId,
      command: input.command,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    updateTask: (input) => updateIssueFeatureTask({
      taskId: input.taskId,
      command: input.command,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    completeTask: (input) => completeIssueFeatureTask({
      taskId: input.taskId,
      ...(input.command ? { command: input.command } : {}),
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    scrapTask: (input) => scrapIssueFeatureTask({
      taskId: input.taskId,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    reopenTask: (input) => reopenIssueFeatureTask({
      taskId: input.taskId,
      ...(input.ownerId ? { ownerId: input.ownerId } : {}),
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    reply: (input) => replyIssueFeatureMessage({
      issueId: input.issueId,
      body: input.body,
      ...(input.mentions?.length ? { mentions: input.mentions } : {}),
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    editComment: (input) => editIssueFeatureComment({
      issueId: input.issueId,
      commentId: input.commentId,
      body: input.body,
      mentions: input.mentions,
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    deleteComment: (input) => deleteIssueFeatureComment({
      issueId: input.issueId,
      commentId: input.commentId,
      operationId: input.operationId,
      ...(input.keepalive ? { keepalive: true } : {}),
      scope: { ownerKey, organizationId },
    }, transport),
    // The caller opened the Issue (21-issues-tasks F6): their read moves to
    // now and their unopened mentions on it clear.
    recordRead: (input) => recordIssueFeatureRead({
      issueId: input.issueId,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    setStatus: (input) => setIssueFeatureStatus({
      issueId: input.issueId,
      status: input.status,
      ...(input.statusMessage !== undefined ? { statusMessage: input.statusMessage } : {}),
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    // Carry forward, or Unmark (21-issues-tasks F8): the mark alone travels,
    // and the answer carries the Issue's new `carry`.
    carry: (input) => carryIssueFeatureIssue({
      issueId: input.issueId,
      on: input.on,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    // Follow or Following (activity-inbox D4): the caller's own choice alone
    // travels, and the answer carries the Issue's new `following`.
    setFollowing: (input) => followIssueFeatureIssue({
      issueId: input.issueId,
      following: input.following,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    archive: (input) => archiveIssueFeatureIssue({
      issueId: input.issueId,
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    restore: (input) => restoreIssueFeatureIssue({
      issueId: input.issueId,
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    delete: (input) => deleteIssueFeatureIssue({
      issueId: input.issueId,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    uploadImage: (input) => uploadIssueFeatureImage({
      issueId: input.issueId,
      messageId: input.messageId,
      operationId: input.operationId,
      file: input.file,
      ...(input.signal ? { signal: input.signal } : {}),
      scope: { ownerKey, organizationId },
    }, transport),
    removeImageIntent: (input) => resolveIssueFeatureRemoveImageIntent({
      issueId: input.issueId,
      messageId: input.messageId,
      operationId: input.operationId,
      ...(input.attachmentId ? { attachmentId: input.attachmentId } : {}),
      scope: { ownerKey, organizationId },
    }, transport),
    getImageUrl: (attachmentId) => getIssueFeatureImageUrl(attachmentId, transport),
    putPin: (input) => putIssueFeaturePin({
      issueId: input.issueId,
      geometry: input.geometry,
      severity: input.severity,
      draftId: input.draftId ?? null,
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    deletePin: (input) => deleteIssueFeaturePin({
      issueId: input.issueId,
      expectedVersion: input.expectedVersion,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
    placePin: (input) => placeIssueFeaturePin({
      partId: input.partId,
      revisionNumber: input.revisionNumber,
      geometry: input.geometry,
      severity: input.severity,
      title: input.title,
      body: input.body,
      draftId: input.draftId ?? null,
      operationId: input.operationId,
      scope: { ownerKey, organizationId },
    }, transport),
  }), [organizationId, ownerKey, transport])

  const renderViewer = useCallback<MasterNodeTreeSnapshotCollaborationPort['viewer']['render']>(
    ({ focusId, modelUpload, onFocusVisible, pinPlacement, registerBeforeLeave, target, viewerPins }) => (
      <MasterNodeTreeSnapshotViewer
        focusId={focusId}
        modelUpload={modelUpload}
        onModeUsed={setLastViewerMode}
        onFocusVisible={onFocusVisible}
        pinPlacement={pinPlacement}
        viewerPins={viewerPins}
        projectId={projectId}
        target={target}
        registerBeforeLeave={registerBeforeLeave}
      />
    ),
    [projectId],
  )
  const renderComparison = useCallback<NonNullable<
    MasterNodeTreeSnapshotCollaborationPort['viewer']['renderComparison']
  >>(
    ({ onClose, resolution }) => (
      <MasterNodeTreeRevisionComparisonViewer
        onClose={onClose}
        projectId={projectId}
        resolution={resolution}
      />
    ),
    [projectId],
  )

  const readViewerCollection = useCallback<NonNullable<NonNullable<
    MasterNodeTreeSnapshotCollaborationPort['viewer']['issueHost']
  >['readCollection']>>(async (input) => {
    try {
      return await fetchExactRevisionCollaboration(input, transport)
    } catch (error) {
      reportViewerAccessRefusal(error)
      throw error
    }
  }, [reportViewerAccessRefusal, transport])
  const readViewerIssue = useCallback<NonNullable<NonNullable<
    MasterNodeTreeSnapshotCollaborationPort['viewer']['issueHost']
  >['readIssue']>>(async (input) => {
    try {
      return await fetchIssue(input, transport)
    } catch (error) {
      reportViewerAccessRefusal(error)
      throw error
    }
  }, [reportViewerAccessRefusal, transport])
  const uploadViewerPublication = useCallback<NonNullable<NonNullable<
    MasterNodeTreeSnapshotCollaborationPort['viewer']['issueHost']
  >['publication']>['uploadProvider']>(async ({ file, grant, signal }) => {
    await uploadThreadAttachmentToSignedUrl({
      signedUploadUrl: grant.signed_upload_url,
      requiredHeaders: grant.required_headers,
      file,
      contentType: file.type,
      signal,
    })
  }, [])
  const publishViewerIssue = useCallback<NonNullable<NonNullable<
    MasterNodeTreeSnapshotCollaborationPort['viewer']['issueHost']
  >['publication']>['publish']>(async (input) => {
    if (input.target.actorId !== ownerKey
      || input.target.organizationId !== organizationId
      || input.target.projectId !== projectId) {
      throw new Error('Return to the exact account and project before publishing this Issue.')
    }
    return placeRevisionPin({
      partId: input.target.partId,
      revisionNumber: input.target.revisionNumber,
      operationId: input.operationId,
      command: input.command,
      signal: input.signal,
    }, transport)
  }, [organizationId, ownerKey, projectId, transport])

  // Open in 3D's docked review (20-uprev F5). The canvas unmounts while a
  // file route is up, so the review lives here: docked before the route
  // opens, drawn beside that file's viewer, taken back by the canvas on its
  // return. Picks and keystrokes land in the return without drawing the
  // viewer again. The dock's target is kept for the session too, so a reload
  // in the viewer still returns to Review (its step, pick and text are lost).
  const [restored] = useState(() => readStoredDock(projectId))
  const [docked, setDocked] = useState<MasterNodeTreeDockedReview | null>(restored)
  const reviewReturn = useRef<MasterNodeTreeReviewReturn | null>(restored ? { kind: 'review', review: restored } : null)
  const listeners = useRef(new Set<(answered: MasterNodeTreeReviewAnswered) => void>())
  const dock = useCallback((review: MasterNodeTreeDockedReview) => {
    reviewReturn.current = { kind: 'review', review }
    storeDock(review)
    setDocked(review)
  }, [])
  const takeReturn = useCallback(() => {
    const taken = reviewReturn.current
    reviewReturn.current = null
    storeDock(null)
    setDocked(null)
    return taken
  }, [])
  const listen = useCallback((heard: (answered: MasterNodeTreeReviewAnswered) => void) => {
    listeners.current.add(heard)
    return () => { listeners.current.delete(heard) }
  }, [])
  const renderDock = useCallback(({ onLeave, fileVersionId, alternateFileVersionId = null }: {
    onLeave: () => void
    fileVersionId: string
    alternateFileVersionId?: string | null
  }) => (
    docked && (docked.fileVersionId === fileVersionId || docked.fileVersionId === alternateFileVersionId) ? (
      <UprevDockedReview
        initial={docked.state}
        key={docked.requestId}
        nodeName={docked.nodeName}
        onAnswered={(ask, landing) => {
          const answered: MasterNodeTreeReviewAnswered = {
            kind: 'answered',
            partId: docked.partId,
            ask,
            decision: landing.decision,
            shown: landing.decision === 'approved' && !landing.closed,
          }
          // The viewer was left before the answer landed: the canvas that is
          // up settles it now; with none up yet, its return takes it.
          if (landing.closed) {
            storeDock(null)
            if (listeners.current.size > 0) listeners.current.forEach((heard) => heard(answered))
            else reviewReturn.current = answered
            return
          }
          // An approve reads Approved in the dock until Done; a send back
          // gives way at once, as the window closes on it.
          reviewReturn.current = answered
          storeDock(null)
          if (answered.shown) return
          setDocked(null)
          onLeave()
        }}
        onBackToReview={onLeave}
        onDone={() => {
          setDocked(null)
          onLeave()
        }}
        onClose={() => {
          reviewReturn.current = null
          storeDock(null)
          setDocked(null)
          onLeave()
        }}
        onState={(state) => {
          reviewReturn.current = { kind: 'review', review: { ...docked, state } }
        }}
        partId={docked.partId}
        partNumber={docked.partNumber}
        projectId={docked.projectId}
        requestId={docked.requestId}
      />
    ) : null
  ), [docked])

  return useMemo(() => ({
    issues: {
      canComment,
      commentDisabledReason: viewerAccess.commentDisabledReason,
      canCreate: canCreateThreads,
      disabledReason: canCreateThreads ? null : threadDisabledReason,
      create: createThread,
      readMessages,
      reply,
      archive,
      feature,
    },
    viewer: {
      lastMode: lastViewerMode,
      issueHost: {
        kind: 'ordinary-node',
        projectId,
        actorId: ownerKey,
        organizationId,
        canRead: canReadIssues,
        readDisabledReason: canReadIssues ? null : viewerAccess.readDisabledReason,
        canComment,
        canCommentOn: viewerAccess.canCommentOn,
        commentDisabledReason: viewerAccess.commentDisabledReason,
        canWrite: canWriteIssues,
        writeDisabledReason: canWriteIssues ? null : viewerAccess.writeDisabledReason,
        access: viewerAccess.access,
        transport,
        readCollection: readViewerCollection,
        readIssue: readViewerIssue,
        reportAccessRefusal: reportViewerAccessRefusal,
        publication: {
          uploadProvider: uploadViewerPublication,
          publish: publishViewerIssue,
        },
      },
      render: renderViewer,
      renderComparison,
    },
    uprevDock: { docked, dock, takeReturn, renderDock, listen },
  }), [
    archive,
    canCreateThreads,
    canReadIssues,
    canWriteIssues,
    canComment,
    viewerAccess.commentDisabledReason,
    viewerAccess.canCommentOn,
    createThread,
    dock,
    docked,
    listen,
    feature,
    lastViewerMode,
    ownerKey,
    organizationId,
    projectId,
    readMessages,
    readViewerCollection,
    readViewerIssue,
    uploadViewerPublication,
    publishViewerIssue,
    renderViewer,
    renderComparison,
    renderDock,
    reply,
    takeReturn,
    threadDisabledReason,
    viewerAccess.access,
    viewerAccess.readDisabledReason,
    reportViewerAccessRefusal,
    transport,
    viewerAccess.writeDisabledReason,
  ])
}

const DOCK_STORE = 'kyumi:uprev-dock:v1'

/** The dock's target, if this session left one for this project (a reload in the viewer). */
function readStoredDock(projectId: string): MasterNodeTreeDockedReview | null {
  try {
    const raw = window.sessionStorage.getItem(DOCK_STORE)
    if (!raw) return null
    const stored = JSON.parse(raw) as Record<string, unknown>
    if (stored.projectId !== projectId
      || typeof stored.partId !== 'string'
      || typeof stored.requestId !== 'string'
      || typeof stored.fileVersionId !== 'string') return null
    return {
      projectId,
      partId: stored.partId,
      draftId: typeof stored.draftId === 'string' ? stored.draftId : null,
      requestId: stored.requestId,
      nodeName: typeof stored.nodeName === 'string' ? stored.nodeName : '',
      partNumber: typeof stored.partNumber === 'string' ? stored.partNumber : null,
      fileVersionId: stored.fileVersionId,
      state: { step: 0, decision: null, text: '' },
    }
  } catch {
    return null
  }
}

/** Keeps the dock's target for the session (never its text), or lets it go. */
function storeDock(review: MasterNodeTreeDockedReview | null) {
  try {
    if (!review) window.sessionStorage.removeItem(DOCK_STORE)
    else {
      window.sessionStorage.setItem(DOCK_STORE, JSON.stringify({
        projectId: review.projectId,
        partId: review.partId,
        draftId: review.draftId,
        requestId: review.requestId,
        nodeName: review.nodeName,
        partNumber: review.partNumber,
        fileVersionId: review.fileVersionId,
      }))
    }
  } catch {
    // Without storage a reload simply lands on the canvas.
  }
}
