import { useCallback, useEffect, useMemo, type ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { pdfjs } from 'react-pdf'
import { useAuth } from '@/hooks/use-auth'
import { useProject } from '@/hooks/use-projects'
import { fetchExactRevisionCollaboration } from '@/features/_shared'
import { AppShell } from '@/features/app-shell'
import { useNodeSharing } from '@/features/anonymous-sharing'
import { cadBundleStatusWatchOptions } from '@/features/cad-bundle'
import { useQuickReviewShellEntry } from '@/components/layout/use-quick-review-shell-entry'
import { useCollaborationFreshness } from '@/features/dfm'
import { useFileVersionHistoryBridge } from '@/components/workspace/use-file-version-history-bridge'
import {
  MasterNodeTreeBrowseSurface,
  masterNodeTreeTargetHasNoModel,
  relatedAuthorityFromPermissions,
  sharedNodeStructure,
  useMasterNodeTreeChildCountPreference,
  useMasterNodeTreeChildOrders,
  useMasterNodeTreeViewerModelUpload,
  useMasterNodeTreeWorkspace,
} from '@/features/master-node-tree'
import { useOrganization, useOrganizationMembers } from '@/features/org-context'
import {
  PresenceAvatarStack,
  PresenceProvider,
  type PresenceFileResolver,
  type PresenceMemberResolver,
} from '@/features/presence'
import { useQueueMentionClear } from '@/features/queue'
import { fetchPartRuntime, usePartFreshness, usePartTool, useProjectTree } from '@/features/parts'
import { initialProjectFileType, useProjectPermissionContext, viewableFileType } from '@/features/_shared'
import {
  invalidateProjectPersonalRecentsAccess,
  refreshProjectPersonalRecents,
} from '@/features/projects'
import { useReviewFreshness } from '@/features/reviews'
import {
  fetchFileVersionDownloadRuntime,
  fetchVersionFileVersions,
  fetchSnapshotFileDownload,
  resolveNodeSnapshot,
} from '@/features/version-tree'
import { useFiles, useUploadFile, useUploadFileRevision } from '@/hooks/use-files'
import { getDurableFileVersionStatuses, useProcessingKickoff } from '@/features/processing'
import {
  useWorkspaceBeforeLeave,
  useWorkspaceNavigation,
} from '@/features/workspace-navigation'
import { MasterNodeTreeExactFileRouteSurface } from '@/components/workspace/MasterNodeTreeExactFileRouteSurface'
import { MasterNodeTreeProjectFileRouteSurface } from '@/components/workspace/MasterNodeTreeProjectFileRouteSurface'
import { WorkspaceProjectCommentsSurface } from '@/components/workspace/WorkspaceProjectCommentsSurface'
import { useMasterNodeTreeExactFileRoute } from '@/components/workspace/use-master-node-tree-exact-file-route'
import { useWorkspaceAnalyticsSurface } from '@/components/workspace/use-workspace-analytics-surface'
import { useMasterNodeTreeProjectCommentsRoute } from '@/components/workspace/use-master-node-tree-project-comments-route'
import { useMasterNodeTreeProjectFileRoute } from '@/components/workspace/use-master-node-tree-project-file-route'
import { useMasterNodeTreeReviewEntry } from '@/components/workspace/use-master-node-tree-review-entry'
import { useMasterNodeTreeSnapshotCollaborationPort } from '@/components/workspace/use-master-node-tree-snapshot-collaboration-port'
import { useWorkspaceMasterNodeTreeStructureActions } from '@/components/workspace/structure-actions/use-workspace-master-node-tree-structure-actions'
import { useWorkspaceProjectImport } from '@/components/workspace/use-workspace-project-import'

// Live presence's avatar stack, composed into the tree's and the viewer's heads (one element, never re-created).
const PRESENCE_ACCESSORY = <PresenceAvatarStack />

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

export function Workspace() {
  const quickReviewEnabled = useQuickReviewShellEntry()
  const { projectId } = useParams()
  const { user } = useAuth()
  const organization = useOrganization()
  const projectRead = useProject(projectId)
  const projectPermissions = useProjectPermissionContext()
  const sharedNodeAccess = projectRead.data?.guest_scope === true
    || projectRead.data?.current_user_role_key === 'project.guest'
    || organization.activeOrganization?.roleKey === 'org.guest'
  // Project-wide streams and presence have no node boundary. Wait for the
  // authorized project read and keep them off for shared-node access.
  const projectWideAccess = projectRead.status === 'success'
    && !sharedNodeAccess && projectPermissions.can('project.read')
  const projectWideId = projectWideAccess ? projectId : undefined
  // The Queue's landing (30-queue F4, R171): the mention clears once its
  // Issue is open, wired here so the MNT never cross-imports the Queue.
  const clearQueueMention = useQueueMentionClear()
  const recentsIdentity = {
    userId: user?.id,
    organizationId: organization.activeOrganization?.id,
  }
  const childCountPreference = useMasterNodeTreeChildCountPreference({
    userId: user?.id,
    organizationId: organization.activeOrganization?.id,
  })
  useCollaborationFreshness({ projectId: projectWideId, userId: user?.id })
  useReviewFreshness({ projectId: projectWideId, userId: user?.id })
  // Live presence (add-live-presence): names come from the member list every member may read; the realtime plane
  // carries ids only.
  const canReadMembers = organization.hasPermission('org.members.read')
  const members = useOrganizationMembers(canReadMembers ? organization.activeOrganization?.id : undefined)
  const membersByUid = useMemo(
    () => new Map((members.data ?? []).map((member) => [member.userId.toLowerCase(), member])),
    [members.data],
  )
  const resolvePresenceMember = useCallback<PresenceMemberResolver>((uid) => {
    const name = membersByUid.get(uid)?.name
    // The member list stringifies a missing name; never show "null".
    return name && name !== 'null' && name !== 'undefined' ? { name } : null
  }, [membersByUid])
  const refetchMembers = members.refetch
  const refreshPresenceMembers = useCallback(() => { if (canReadMembers) void refetchMembers() }, [canReadMembers, refetchMembers])
  // File names for the avatar stack: the same cached file list the project-file route reads.
  const projectFiles = useFiles(projectId)
  const fileNamesById = useMemo(
    () => new Map((projectFiles.data ?? []).map((file) => [String(file.id).toLowerCase(), String(file.name)])),
    [projectFiles.data],
  )
  const resolvePresenceFileName = useCallback<PresenceFileResolver>(
    (fileId) => fileNamesById.get(fileId) ?? null,
    [fileNamesById],
  )

  // A project still importing its STEP names it on the stage (R286, R292).
  const projectImport = useWorkspaceProjectImport({
    projectId,
    project: projectRead.data,
    refetchProject: projectRead.refetch,
  })
  const projectStructureRead = useProjectTree(projectId)
  const workspaceBeforeLeave = useWorkspaceBeforeLeave()
  const workspaceNavigation = useWorkspaceNavigation({
    projectId: projectId ?? '',
    confirmNavigation: workspaceBeforeLeave.confirmNavigation,
  })
  const scopeMismatch = sharedNodeAccess && projectStructureRead.status === 'success'
    && projectStructureRead.productStructure?.guestScope !== true
  const scopedStructure = useMemo(() => scopeMismatch ? null : sharedNodeStructure(
    projectStructureRead.productStructure, workspaceNavigation.location,
  ), [projectStructureRead.productStructure, scopeMismatch, workspaceNavigation.location])
  const productStructureRead = {
    ...projectStructureRead, productStructure: scopedStructure,
    projectionError: scopeMismatch ? { code: 'ABSENT_ROOT' as const } : projectStructureRead.projectionError,
  }
  const refetchStructure = projectStructureRead.refetch
  useEffect(() => { if (scopeMismatch) void refetchStructure() }, [refetchStructure, scopeMismatch])
  const sharedRoots = useMemo(() => {
    const structure = projectStructureRead.productStructure
    if (!structure?.guestScope) return []
    const seen = new Set<string>()
    return (structure.roots ?? []).filter((root) => {
      const key = JSON.stringify([root.partId, root.releaseNodeId, root.draftId])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [projectStructureRead.productStructure])
  const activeSharedRoot = sharedRoots.find((root) => root.partId === scopedStructure?.rootPartId
    && root.releaseNodeId === ('nodeId' in workspaceNavigation.location ? workspaceNavigation.location.nodeId : undefined))
    ?? sharedRoots.find((root) => root.partId === scopedStructure?.rootPartId)
  useEffect(() => {
    const raw = projectStructureRead.productStructure
    if (!raw?.guestScope || !scopedStructure) return
    const location = workspaceNavigation.location
    const selected = 'partId' in location ? location.partId
      : location.kind === 'parts' ? location.selectedPartId : null
    if (location.kind !== 'project-comments' && (!selected || raw.definitions.some((item) => item.partId === selected))) return
    void workspaceNavigation.open({ kind: 'parts', selectedPartId: scopedStructure.rootPartId }, { replace: true, skipConfirmation: true })
  }, [projectStructureRead.productStructure, scopedStructure, workspaceNavigation])
  const fileVersionHistory = useFileVersionHistoryBridge()
  const uploadProjectFile = useUploadFile()
  const uploadFileVersion = useUploadFileRevision()
  const startProcessing = useProcessingKickoff()
  // The Related presentation authority (#64) comes from the backend-projected
  // effective permissions alone — no role or readOnly inference, and no new
  // endpoint. Unknown or loading state fails closed; the backend stays the
  // actual authority.
  const relatedAuthority = relatedAuthorityFromPermissions(projectPermissions)
  // The shared child order (01f-order, 1A): every reader sees it; a project
  // editor (part.move) arranges it.
  const childOrders = useMasterNodeTreeChildOrders({
    projectId,
    canArrange: projectPermissions.can('part.move'),
  })
  const nodeSharing = useNodeSharing(projectId ?? '')
  const memberSnapshotCollaboration = useMasterNodeTreeSnapshotCollaborationPort({
    projectId: projectId ?? '',
  })
  const canShare = projectPermissions.can('share_links.create')
  const snapshotCollaboration = useMemo(() => ({ ...memberSnapshotCollaboration, ...(canShare ? { share: { open: nodeSharing.open } } : {}) }), [canShare, memberSnapshotCollaboration, nodeSharing.open])
  const masterNodeTree = useMasterNodeTreeWorkspace({
    projectId,
    userId: user?.id,
    projectRead,
    structureRead: productStructureRead,
    navigation: workspaceNavigation,
    usePartRead: usePartTool,
    readPart: fetchPartRuntime,
    resolveSnapshot: resolveNodeSnapshot,
    readExactRevisionCollaboration: fetchExactRevisionCollaboration,
    fileVersionHistory,
    registerBeforeLeave: workspaceBeforeLeave.registerBeforeLeave,
    snapshotCollaboration,
  })
  const shownSideCard = masterNodeTree.surfaceProps.sideCard
  const shownPart = shownSideCard?.partRead.part
  const shownRevision = shownPart && shownSideCard
    ? shownSideCard.resolveRevision(shownPart, shownSideCard.revision) : null
  const sharedNodeCanComment = snapshotCollaboration.viewer.issueHost?.canCommentOn
    ? shownRevision?.status === 'ready' && snapshotCollaboration.viewer.issueHost.canCommentOn({
      partId: shownPart!.id, releaseNodeId: shownRevision.node.id,
    })
    : projectPermissions.can('threads.comment')
  const refetchSelectedPart = masterNodeTree.surfaceProps.sideCard?.partRead.refetch
  usePartFreshness({
    projectId: projectWideId,
    partId: masterNodeTree.surfaceProps.selection.partId ?? undefined,
    userId: user?.id,
    onPartChanged: refetchSelectedPart
      ? () => { void refetchSelectedPart() }
      : undefined,
    onProjectChanged: () => {
      refreshProjectPersonalRecents(recentsIdentity)
      return projectRead.refetch()
    },
    onAccessRevoked: () => invalidateProjectPersonalRecentsAccess(recentsIdentity),
  })
  const reviewEntry = useMasterNodeTreeReviewEntry({
    projectId: projectId ?? '',
    selection: masterNodeTree.surfaceProps.selection,
    sideCard: masterNodeTree.surfaceProps.sideCard,
  })
  const structureActions = useWorkspaceMasterNodeTreeStructureActions({
    projectId: projectId ?? '',
    selection: masterNodeTree.surfaceProps.selection,
    structureRead: productStructureRead,
    navigation: workspaceNavigation,
  })
  // A 2D/3D slot's file (11-files F2): a new project file, or a new version of the slot's file under the same name;
  // then its processing is queued (10-drafts B8). A failed start blocks nothing (R166): the side card keeps it and the
  // tile reads failed with Retry. The viewer's "Add a STEP file" uses the same (card 4.3b).
  const uploadProjectFileAsync = uploadProjectFile.mutateAsync
  const uploadFileVersionAsync = uploadFileVersion.mutateAsync
  const uploadSlotFile = useCallback(async ({ file, versionOf, signal, onProgress }: {
    file: File
    versionOf: string | null
    signal?: AbortSignal
    onProgress?: (progress: { loaded: number; total: number; percent: number }) => void
  }) => {
    // A PDF or a PNG/JPG drawing is typed as itself, as New part types it (the server's drawing slot takes both).
    const fileType = initialProjectFileType(file) ?? 'cad'
    const uploaded = versionOf
      ? await uploadFileVersionAsync({
          file,
          fileId: versionOf,
          projectId: projectId ?? '',
          startProcessing: false,
          signal,
          onProgress,
        }).then((version) => ({ fileId: version.fileId, fileVersionId: version.versionId }))
      : await uploadProjectFileAsync({
          projectId: projectId ?? '',
          file,
          fileType,
          signal,
          onProgress,
        }).then((created) => ({ fileId: created.id, fileVersionId: created.version.id }))
    const processing = startProcessing({
      projectId: projectId ?? '',
      fileVersionId: uploaded.fileVersionId,
      fileType,
      fileSizeBytes: file.size,
    })
    return { ...uploaded, processing }
  }, [projectId, startProcessing, uploadFileVersionAsync, uploadProjectFileAsync])
  const fileRoute = useMasterNodeTreeExactFileRoute({
    collaboration: snapshotCollaboration,
    navigation: workspaceNavigation,
    snapshotReadOnly: masterNodeTree.surfaceProps.sideCard?.snapshotReadOnly,
    partRead: masterNodeTree.surfaceProps.sideCard?.partRead ?? {
      status: 'pending',
      part: null,
    },
    resolveRevision: masterNodeTree.surfaceProps.sideCard?.resolveRevision
      ?? (() => ({ status: 'unavailable', reason: 'This Part is no longer available.' })),
  })
  // The no-model state's "Add a STEP file" (PK24 A, 49 13A, 49 14A; card 4.3b): the node's model upload, or the side
  // card's reason it is dead. A landed model is read again, and the route moves the view to it.
  const noModelTarget = fileRoute.resolution?.status === 'ready'
    && masterNodeTreeTargetHasNoModel(fileRoute.resolution.target)
    ? fileRoute.resolution.target
    : null
  const refetchViewerPart = masterNodeTree.surfaceProps.sideCard?.partRead.refetch
  const viewerModelUpload = useMasterNodeTreeViewerModelUpload({
    projectId: projectId ?? '',
    partName: masterNodeTree.surfaceProps.sideCard?.partRead.part?.name ?? 'Part',
    target: noModelTarget,
    authority: relatedAuthority,
    revisionHoldsModel: fileRoute.noModelHoldsModel,
    uploadSlotFile,
    onLanded: () => refetchViewerPart?.(),
  })
  const projectFileRoute = useMasterNodeTreeProjectFileRoute({
    navigation: workspaceNavigation,
    projectId,
  })
  const projectCommentsRoute = useMasterNodeTreeProjectCommentsRoute({
    navigation: workspaceNavigation,
  })
  useWorkspaceAnalyticsSurface({
    projectId,
    locationKind: workspaceNavigation.location.kind,
    fileRoute,
    projectFileRoute,
  })

  let routeSurface: ReactNode = null
  if (fileRoute.active && fileRoute.resolution) {
    routeSurface = (
      <MasterNodeTreeExactFileRouteSurface
        presenceAccessory={PRESENCE_ACCESSORY}
        alternateFileVersionId={fileRoute.alternate?.fileVersionId ?? null}
        collaboration={snapshotCollaboration}
        draftRecoveryScopeKey={fileRoute.draftRecoveryScopeKey}
        viewerScopeKey={fileRoute.viewerScopeKey}
        focusId={fileRoute.focusId}
        modelUpload={viewerModelUpload ?? undefined}
        moveToModel={fileRoute.moveToModel}
        onClose={fileRoute.close}
        onFocusVisible={fileRoute.consumeFocus}
        onRecover={fileRoute.recover}
        onRetry={fileRoute.retry}
        onSwitchView={fileRoute.switchView}
        partName={masterNodeTree.surfaceProps.sideCard?.partRead.part?.name ?? 'Part'}
        pinPlacement={fileRoute.pinPlacement}
        projectName={masterNodeTree.surfaceProps.projectName}
        publicationPlacement={fileRoute.publicationPlacement}
        readLoss={fileRoute.readLoss}
        registerBeforeLeave={workspaceBeforeLeave.registerBeforeLeave}
        resolution={fileRoute.resolution}
        revisionLabel={fileRoute.revisionLabel ?? 'Saved revision'}
        revisionTrip={fileRoute.revisionTrip}
        carriedIssueId={fileRoute.carriedIssueId}
        openRevision={fileRoute.openRevision}
        revisionUnavailableReason={fileRoute.revisionUnavailableReason}
        viewerPublication={{
          pinSource: fileRoute.pinSource,
          route: fileRoute.publicationRoute,
          pending: fileRoute.publicationPending,
        }}
      />
    )
  } else if (projectFileRoute.active && projectFileRoute.resolution) {
    routeSurface = (
      <MasterNodeTreeProjectFileRouteSurface
        collaboration={snapshotCollaboration}
        createOrAttachDisabledReason={structureActions.projectFileFormation.disabledReason}
        focusId={projectFileRoute.focusId}
        onBack={projectFileRoute.back}
        onCreateOrAttach={(target) => {
          structureActions.projectFileFormation.open(target.file.id)
        }}
        onFocusVisible={projectFileRoute.consumeFocus}
        onRetry={projectFileRoute.retry}
        projectId={projectId ?? ''}
        registerBeforeLeave={workspaceBeforeLeave.registerBeforeLeave}
        resolution={projectFileRoute.resolution}
        routedFileVersionId={projectFileRoute.routedFileVersionId ?? ''}
      />
    )
  } else if (projectCommentsRoute.active) {
    routeSurface = (
      <WorkspaceProjectCommentsSurface
        collaboration={snapshotCollaboration}
        focusId={projectCommentsRoute.focusId}
        onClose={projectCommentsRoute.back}
        onFocusVisible={projectCommentsRoute.consumeFocus}
        projectId={projectId ?? ''}
        projectName={masterNodeTree.surfaceProps.projectName}
        registerBeforeLeave={workspaceBeforeLeave.registerBeforeLeave}
        commentAccess={projectCommentsRoute.commentAccess}
        writeAccess={projectCommentsRoute.writeAccess}
      />
    )
  }
  const routeActive = fileRoute.active
    || projectFileRoute.active
    || projectCommentsRoute.active
  const clearStructureFeedback = structureActions.clearFeedback
  useEffect(() => {
    if (routeActive) clearStructureFeedback()
  }, [clearStructureFeedback, routeActive])
  const browseSurface = (
    <MasterNodeTreeBrowseSurface
      {...masterNodeTree.surfaceProps}
      presenceAccessory={projectWideAccess ? PRESENCE_ACCESSORY : undefined}
      childCountPreference={childCountPreference}
      childOrders={childOrders}
      onIssueOpened={({ mentionId }) => { if (mentionId) clearQueueMention(mentionId) }}
      onProjectFileRouteOpen={(input) => projectFileRoute.open(input)}
      onViewerRouteOpen={(takeover) => { void fileRoute.open(takeover) }}
      publicationRoute={fileRoute.publicationRoute}
      requestPinPlacement={fileRoute.requestPinPlacement}
      onViewerReturnOriginRestored={() => {
        fileRoute.consumeReturnOrigin()
        projectFileRoute.consumeReturnOrigin()
      }}
      viewerReturnOrigin={fileRoute.returnOrigin ?? projectFileRoute.returnOrigin}
      projectIntake={projectImport
        ? { ...structureActions.projectIntake, importing: projectImport }
        : structureActions.projectIntake}
      structureActions={structureActions.browseActions}
      sideCard={masterNodeTree.surfaceProps.sideCard ? {
        ...masterNodeTree.surfaceProps.sideCard,
        canReadActivity: projectWideAccess,
        sharedNodeAccess,
        reviewEntry: reviewEntry.reviewEntry,
        ...(structureActions.sideCardActions
          ? { structureActions: structureActions.sideCardActions }
          : {}),
        // The exact existing grant flow (#77) and upload capability (#64),
        // injected so the MNT never cross-imports another feature. The grant
        // endpoint is Related-association-aware, and the upload's completion
        // exposes the uploaded file version for classification; its signal
        // and progress thread straight through to the signed transfer.
        snapshotDownload: fetchSnapshotFileDownload,
        fileVersionDownload: async (fileVersionId, signal) => {
          const grant = await fetchFileVersionDownloadRuntime(fileVersionId, signal)
          return { fileName: grant.file_name, signedUrl: grant.signed_download_url }
        },
        // The Version History window's read (R72): its count opens the door.
        readFileVersions: (fileId) => fetchVersionFileVersions(fileId),
        uploadProjectFile: async ({ file, signal, onProgress }) => {
          const uploaded = await uploadProjectFile.mutateAsync({
            projectId: projectId ?? '',
            file,
            signal,
            onProgress,
          })
          return {
            fileId: uploaded.id,
            fileVersionId: uploaded.version.id,
            fileName: uploaded.name,
          }
        },
        uploadSlotFile,
        // The tile's processing (R166): the status read and Retry.
        fileProcessing: {
          readStatuses: (statusProjectId, fileVersionIds, signal) => (
            getDurableFileVersionStatuses(statusProjectId, fileVersionIds, signal)
          ),
          retry: ({ fileType, ...rest }) => {
            // A related file of any other type has nothing to process (R334).
            const viewable = viewableFileType(fileType)
            return viewable ? startProcessing({ ...rest, fileType: viewable }) : Promise.resolve()
          },
          // A CAD model's readiness for Place pin (5.21): the shared readiness watch of its bundle, which never queues a
          // conversion (CC48) and shares its reads with the open viewer (cap-cad-bundle-polling D1).
          modelBundleStatusQuery: cadBundleStatusWatchOptions,
        },
        relatedAuthority,
      } : undefined}
    />
  )
  const workspaceContent = (
    <>
      <div aria-hidden={routeActive || undefined} className={routeActive ? 'hidden' : 'contents'}>
        {!routeActive || fileRoute.pinPlacement ? browseSurface : null}
      </div>
      {routeActive ? routeSurface : null}
      {masterNodeTree.dialog}
      {nodeSharing.surface}
      {structureActions.surfaces}
    </>
  )
  // The workspace draws the tree alone (spec workspace-chrome): no
  // destination strip above it and no floating palette button over it.
  return (
    <AppShell
      commandPalette={false}
      contentOwnsTopbar
      quickReviewEnabled={quickReviewEnabled}
      recentProjectId={projectRead.status === 'success'
        && projectRead.data?.id === projectId && projectPermissions.can('project.read') ? projectId : undefined}
    >
      <PresenceProvider
        organizationId={organization.activeOrganization?.id}
        projectId={projectWideId}
        refreshMembers={refreshPresenceMembers}
        resolveFileName={resolvePresenceFileName}
        resolveMember={resolvePresenceMember}
        userId={user?.id}
      >
        <section className="k-mnt-project-shell">
          {sharedNodeAccess ? (
            <p className="border-b px-4 py-2 text-sm text-muted-foreground" role="status">
              {sharedNodeCanComment
                ? 'Shared node access · View and comment'
                : 'Shared node access · View only'}
            </p>
          ) : null}
          {sharedRoots.length > 1 ? (
            <label className="flex items-center gap-2 border-b px-4 py-2 text-sm">
              Shared node
              <select
                aria-label="Shared node"
                value={activeSharedRoot?.shareLinkId ?? ''}
                onChange={(event) => {
                  const root = sharedRoots.find((item) => item.shareLinkId === event.target.value)
                  if (!root) return
                  void workspaceNavigation.open(root.releaseNodeId
                    ? { kind: 'node', partId: root.partId, nodeId: root.releaseNodeId }
                    : { kind: 'parts', selectedPartId: root.partId })
                }}
              >
                {sharedRoots.map((root) => {
                  const structure = projectStructureRead.productStructure
                  const revision = structure?.revisions?.find((lane) => lane.partId === root.partId)
                    ?.nodes.find((node) => node.id === root.releaseNodeId)?.revisionNumber
                  return <option key={root.shareLinkId} value={root.shareLinkId}>
                    {structure?.definitions.find((item) => item.partId === root.partId)?.name ?? 'Shared node'}
                    {revision == null ? '' : ` · Rev ${revision}`}
                  </option>
                })}
              </select>
            </label>
          ) : null}
          {workspaceContent}
        </section>
      </PresenceProvider>
    </AppShell>
  )
}
