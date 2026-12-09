import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'
import type {
  MasterNodeTreeProjectFileResolution,
  MasterNodeTreeProjectFileTarget,
  MasterNodeTreeSnapshotCollaborationPort,
} from '@/features/master-node-tree'
import { viewableFileType } from '@/features/_shared'
import { useProjectCommentTargets } from '@/features/dfm'

import { MasterNodeTreeRouteDock } from './MasterNodeTreeRouteDock'
import { WorkspaceEngineeringProjectFileViewer } from './WorkspaceEngineeringProjectFileViewer'

import './MasterNodeTreeProjectFileRouteSurface.css'

function UnavailableProjectFileComments({
  collaboration,
  fileVersionId,
  focusId,
  onFocusVisible,
  projectId,
}: {
  collaboration?: MasterNodeTreeSnapshotCollaborationPort
  fileVersionId: string
  focusId?: string
  onFocusVisible?: (focusId: string) => void
  projectId: string
}) {
  const comments = useProjectCommentTargets(projectId)
  const exactVersionComments = useMemo(
    () => comments.items.filter((item) => (
      item.file_version_id === fileVersionId
      && item.part_id == null
      && item.checkin_id == null
    )),
    [comments.items, fileVersionId],
  )
  const [requestedThreadId, setRequestedThreadId] = useState<string | null>(null)
  const consumedFocusRef = useRef<string | null>(null)
  const focusedThreadId = focusId
    && exactVersionComments.some((item) => item.id === focusId)
    ? focusId
    : null
  const selectedThreadId = focusedThreadId
    ?? (exactVersionComments.some((item) => item.id === requestedThreadId)
      ? requestedThreadId
      : null)

  useEffect(() => {
    if (!focusedThreadId || consumedFocusRef.current === focusedThreadId) return
    consumedFocusRef.current = focusedThreadId
    onFocusVisible?.(focusedThreadId)
  }, [focusedThreadId, onFocusVisible])

  const selectedThread = exactVersionComments.find(
    (item) => item.id === selectedThreadId,
  ) ?? null
  const messages = useQuery({
    queryKey: ['issue-messages', selectedThreadId, 'unavailable-project-file'],
    enabled: Boolean(selectedThreadId && collaboration),
    queryFn: ({ signal }) => collaboration!.issues.readMessages(selectedThreadId!, signal),
  })

  if (comments.isPending) {
    return <p role="status">Loading existing comments…</p>
  }
  if (comments.isError) {
    return <p role="alert">Existing comments could not be loaded.</p>
  }
  if (exactVersionComments.length === 0) {
    return <p>No comments were found for this file version.</p>
  }

  return (
    <div className="mnt-project-file-route__comments">
      <ul
        aria-label="Existing comments for this file version"
        className="mnt-project-file-route__comment-list"
      >
        {exactVersionComments.map((item) => (
          <li key={item.id}>
            <button
              aria-label={`Open ${item.title}`}
              onClick={() => setRequestedThreadId(item.id)}
              type="button"
            >
              <strong>{item.title}</strong>
              {item.description ? <span>{item.description}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {selectedThread ? (
        <article aria-labelledby={`unavailable-thread-${selectedThread.id}`}>
          <h3 id={`unavailable-thread-${selectedThread.id}`}>{selectedThread.title}</h3>
          {selectedThread.description ? <p>{selectedThread.description}</p> : null}
          {!collaboration ? (
            <p>Issue comments are unavailable.</p>
          ) : messages.isPending ? (
            <p role="status">Loading comments…</p>
          ) : messages.isError ? (
            <div role="alert">
              <p>Could not load comments.</p>
              <KyumiButton onClick={() => { void messages.refetch() }}>Try again</KyumiButton>
            </div>
          ) : (
            <ol aria-label="Issue comments">
              {(messages.data ?? []).map((message) => (
                <li key={message.id}>
                  <strong>{message.author?.full_name ?? 'Unknown author'}</strong>
                  <p>{message.body}</p>
                </li>
              ))}
            </ol>
          )}
        </article>
      ) : null}
    </div>
  )
}

export function MasterNodeTreeProjectFileRouteSurface({
  collaboration,
  createOrAttachDisabledReason,
  focusId,
  onBack,
  onCreateOrAttach,
  onFocusVisible,
  onRetry,
  projectId,
  registerBeforeLeave,
  resolution,
  routedFileVersionId,
}: {
  collaboration?: MasterNodeTreeSnapshotCollaborationPort
  createOrAttachDisabledReason?: string | null
  focusId?: string
  onBack: () => void
  onCreateOrAttach?: (target: MasterNodeTreeProjectFileTarget) => void
  onFocusVisible?: (focusId: string) => void
  onRetry?: () => void
  projectId: string
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  resolution: MasterNodeTreeProjectFileResolution
  routedFileVersionId: string
}) {
  const beforeLeave = useRef<() => Promise<boolean>>(async () => true)
  const registerViewerBeforeLeave = useCallback((guard: () => Promise<boolean>) => {
    beforeLeave.current = guard
    const unregisterRouteGuard = registerBeforeLeave?.(guard)
    return () => {
      beforeLeave.current = async () => true
      unregisterRouteGuard?.()
    }
  }, [registerBeforeLeave])
  const leave = useCallback(() => {
    void beforeLeave.current().then((allowed) => {
      if (allowed) onBack()
    })
  }, [onBack])

  const readyTarget = resolution.status === 'ready' ? resolution.target : null
  // A CAD file in 3D opens in the lab viewer, whose Escape is its own ladder and never exits: Close is the only way
  // out there, and the Esc hint goes (card 4.5b; 18.2B, R1 C12, 4.1a review N2). A drawing keeps its Escape-close.
  const labViewerShown = readyTarget?.mode === '3d' && viewableFileType(readyTarget.file.file_type) === 'cad'

  useEffect(() => {
    if (labViewerShown) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      leave()
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [labViewerShown, leave])

  const actionDisabledReason = createOrAttachDisabledReason
    ?? (!onCreateOrAttach ? 'Create a Part is not available.' : null)

  return (
    <section
      aria-label={readyTarget
        ? `${readyTarget.file.name} Version ${readyTarget.version.version_number} project file viewer`
        : 'Project file viewer'}
      className="mnt-project-file-route"
    >
      <header className="mnt-project-file-route__header">
        <KyumiButton onClick={leave} variant="ghost">
          Back to Master Node Tree
        </KyumiButton>
        <div className="mnt-project-file-route__identity">
          <span>Project file</span>
          <h1>{readyTarget?.file.name ?? 'File version'}</h1>
        </div>
        {readyTarget ? (
          <span className="mnt-project-file-route__version">
            Version {readyTarget.version.version_number}
          </span>
        ) : null}
        {readyTarget ? (
          <div>
            <KyumiButton
              disabled={Boolean(actionDisabledReason)}
              onClick={() => {
                if (!actionDisabledReason) onCreateOrAttach?.(readyTarget)
              }}
              title={actionDisabledReason ?? undefined}
              variant="secondary"
            >
              Create a Part
            </KyumiButton>
            {actionDisabledReason ? (
              <p className="mnt-project-file-route__action-reason">
                {actionDisabledReason}
              </p>
            ) : null}
          </div>
        ) : null}
        <KyumiButton
          aria-label="Close project file"
          className="mnt-project-file-route__close"
          onClick={leave}
          variant="ghost"
        >
          <KyumiIcon name="close" />
          Close
          {labViewerShown ? null : <kbd>Esc</kbd>}
        </KyumiButton>
      </header>

      <div className="mnt-project-file-route__body">
        {resolution.status === 'pending' ? (
          <p className="mnt-project-file-route__message" role="status">
            Preparing file viewer…
          </p>
        ) : resolution.status === 'error' ? (
          <div className="mnt-project-file-route__unavailable" role="alert">
            <h2>File could not be loaded</h2>
            <p>{resolution.reason}</p>
            <KyumiButton onClick={onRetry}>Try again</KyumiButton>
          </div>
        ) : resolution.status === 'unavailable' || resolution.status === 'no-preview' ? (
          // A file of a type no viewer renders says so and offers no retry,
          // which could not succeed; its comments stay readable (R334).
          <div className="mnt-project-file-route__unavailable">
            <h2>{resolution.status === 'no-preview' ? 'No preview' : 'File version unavailable'}</h2>
            <p>{resolution.reason}</p>
            <UnavailableProjectFileComments
              collaboration={collaboration}
              fileVersionId={routedFileVersionId}
              focusId={focusId}
              onFocusVisible={onFocusVisible}
              projectId={projectId}
            />
          </div>
        ) : (
          <WorkspaceEngineeringProjectFileViewer
            focusId={focusId}
            file={resolution.target.file}
            key={`${resolution.target.file.id}:${resolution.target.version.id}`}
            onFocusVisible={onFocusVisible}
            projectId={projectId}
            registerBeforeLeave={registerViewerBeforeLeave}
            version={resolution.target.version}
            viewMode={resolution.target.mode}
            writeAccess={resolution.target.writeAccess}
          />
        )}
        <MasterNodeTreeRouteDock collaboration={collaboration} fileVersionId={routedFileVersionId} onLeave={leave} />
      </div>
    </section>
  )
}
