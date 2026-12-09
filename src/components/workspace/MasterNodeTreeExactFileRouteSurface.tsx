import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CameraState } from '@kyumi-ai/cad-engine'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import type { RevisionStop } from '@/features/cad-viewer-pins'
import {
  MasterNodeTreeViewerTakeoverSurface,
  type MasterNodeTreeExactFileResolution,
  type MasterNodeTreeSnapshotCollaborationPort,
  type MasterNodeTreeIssuePinPlacement,
  type MasterNodeTreeIssuePublicationPlacement,
  type MasterNodeTreeIssuePublicationRoutePort,
  type MasterNodeTreeViewerMode,
  type MasterNodeTreeViewerModelUpload,
  type MasterNodeTreeViewerTakeover,
} from '@/features/master-node-tree'

import { MasterNodeTreeRouteDock } from './MasterNodeTreeRouteDock'

interface MasterNodeTreeExactFileRouteSurfaceProps {
  /** Live presence's avatar stack, composed in by the page and shown in the viewer's head. */
  presenceAccessory?: ReactNode
  /** The other file of the pair on show (R326): the dock stays beside either. */
  alternateFileVersionId?: string | null
  collaboration: MasterNodeTreeSnapshotCollaborationPort
  draftRecoveryScopeKey?: string | null
  /** The revision the viewer shows (no file ids): the viewer stays mounted across the 3D | 2D toggle (4.6). */
  viewerScopeKey?: string | null
  focusId?: string
  /** The no-model state's "Add a STEP file" (card 4.3b). */
  modelUpload?: MasterNodeTreeViewerModelUpload
  /** The no-model view's move to its landed model (62.33 A), run by the viewer past its guard (card 4.3b). */
  moveToModel?: (() => void) | null
  onClose: () => void
  onFocusVisible?: (focusId: string) => void
  onRecover: () => void
  onRetry?: () => void
  /** Both a model and a drawing: the head's 3D | 2D toggle (R326). */
  onSwitchView?: (mode: MasterNodeTreeViewerMode) => void
  partName: string
  pinPlacement?: MasterNodeTreeIssuePinPlacement
  projectName: string
  publicationPlacement?: MasterNodeTreeIssuePublicationPlacement
  readLoss?: { scopeKey: string; reason: string } | null
  registerBeforeLeave?: (guard: () => Promise<boolean>) => (() => void)
  resolution: MasterNodeTreeExactFileResolution
  revisionLabel: string
  /**
   * The revision trip (card 5.11b; 39 P4A, PK9 A, PK17 A): the trip on show with its way back, the Issue it carries,
   * and "Open rev N" (the route's; this surface asks the viewer's guard first, as Close does).
   */
  revisionTrip?: {
    homeRevision: number
    issueId: string
    toFileVersionId: string
    issueNodeId?: string | null
    arrival: string
    back: () => void
    /** Card 5.11c: rev M's model and the camera it was left in, which the way back opens it in. */
    homeFileVersionId?: string
    homeCamera?: CameraState | null
    keepHomeCamera?: (camera: CameraState) => void
  } | null
  carriedIssueId?: string | null
  openRevision?: (input: { issueId: string } & RevisionStop, options?: { skipConfirmation?: boolean }) => unknown
  revisionUnavailableReason?: (stop: RevisionStop) => string | null
  /**
   * The node's Place Pin source the opener carried, and the route that owns
   * the publication it starts (PIN-02). No source: Place Pin says why.
   */
  viewerPublication?: {
    pinSource: MasterNodeTreeViewerTakeover['pinSource'] | null
    route: MasterNodeTreeIssuePublicationRoutePort
    /** A publication intent is under way on the route, pending included. */
    pending?: boolean
  }
}

export function MasterNodeTreeExactFileRouteSurface(
  props: MasterNodeTreeExactFileRouteSurfaceProps,
) {
  return <ScopedExactFileRouteSurface
    key={props.viewerScopeKey ?? 'unscoped'}
    {...props}
  />
}

function ScopedExactFileRouteSurface({
  alternateFileVersionId, collaboration, draftRecoveryScopeKey, focusId, modelUpload, moveToModel, onClose,
  onFocusVisible, onRecover, onRetry, onSwitchView, partName, pinPlacement, projectName, publicationPlacement,
  readLoss, registerBeforeLeave, resolution, revisionLabel, viewerPublication,
  revisionTrip, carriedIssueId, openRevision, revisionUnavailableReason,
  presenceAccessory,
}: MasterNodeTreeExactFileRouteSurfaceProps) {
  const [draftRecovery, setDraftRecovery] = useState<{
    scopeKey: string
    issueId: string
    text: string
  } | null>(null)
  const reportDraftRecovery = useCallback((draft: { issueId: string; text: string } | null) => {
    setDraftRecovery(draft && draftRecoveryScopeKey
      ? { ...draft, scopeKey: draftRecoveryScopeKey }
      : null)
  }, [draftRecoveryScopeKey])
  const scopedRecovery = draftRecoveryScopeKey
    && draftRecovery?.scopeKey === draftRecoveryScopeKey ? draftRecovery : null
  const activeReadLoss = readLoss?.scopeKey === draftRecoveryScopeKey ? readLoss : null
  const beforeLeaveGuards = useRef(new Set<() => Promise<boolean>>())
  const registerViewerBeforeLeave = useCallback((guard: () => Promise<boolean>) => {
    beforeLeaveGuards.current.add(guard)
    const unregisterRouteGuard = registerBeforeLeave?.(guard)
    return () => {
      beforeLeaveGuards.current.delete(guard)
      unregisterRouteGuard?.()
    }
  }, [registerBeforeLeave])
  const runBeforeLeave = useCallback(async () => {
    for (const guard of beforeLeaveGuards.current) {
      if (!(await guard())) return false
    }
    return true
  }, [])
  const close = useCallback(() => {
    void runBeforeLeave().then((allowed) => { if (allowed) onClose() })
  }, [onClose, runBeforeLeave])
  // The trip's way there and back ask the viewer's guard as Close does (an open GD&T bar), then move (5.11b).
  const tripBack = revisionTrip?.back
  const backFromTrip = useCallback(() => {
    if (!tripBack) return
    void runBeforeLeave().then((allowed) => { if (allowed) tripBack() })
  }, [runBeforeLeave, tripBack])
  const openRevisionGuarded = useCallback((input: { issueId: string } & RevisionStop) => {
    if (!openRevision) return
    void runBeforeLeave().then((allowed) => {
      if (allowed) void openRevision(input, { skipConfirmation: true })
    })
  }, [openRevision, runBeforeLeave])
  const shownTrip = useMemo(() => (revisionTrip ? { ...revisionTrip, back: backFromTrip } : null),
    [backFromTrip, revisionTrip])

  if (resolution.status === 'pending') {
    return <section aria-label="Preparing file viewer" role="status">Preparing file viewer…</section>
  }
  if (resolution.status === 'error') {
    if (activeReadLoss) {
      return (
        <section aria-label="Issue draft recovery" role="alert">
          <p>{activeReadLoss.reason}</p>
          {scopedRecovery?.text ? <>
            <p>Your unsent reply is available to copy.</p>
            <KyumiButton onClick={() => void navigator.clipboard.writeText(scopedRecovery.text)}
              type="button">Copy text</KyumiButton>
          </> : null}
          <KyumiButton onClick={close} type="button">Back</KyumiButton>
          <KyumiButton onClick={onRetry} type="button">Try again</KyumiButton>
        </section>
      )
    }
    return (
      <section aria-label="File could not be loaded" role="alert">
        <p>{resolution.reason}</p>
        <KyumiButton onClick={onRetry} type="button">Try again</KyumiButton>
      </section>
    )
  }
  if (resolution.status === 'unavailable') {
    const parentLabel = resolution.parent.kind === 'parts'
      ? 'Back to Master Node Tree'
      : resolution.parent.kind === 'node'
        ? 'Back to Node'
        : 'Back to Files'
    return (
      <section aria-label="File unavailable">
        <p>{resolution.reason}</p>
        <KyumiButton onClick={onRecover} type="button">{parentLabel}</KyumiButton>
      </section>
    )
  }
  const docked = collaboration.uprevDock?.docked
  const showReviewDock = Boolean(docked && (
    docked.fileVersionId === resolution.target.fileVersionId
    || docked.fileVersionId === alternateFileVersionId
  ))
  return (
    <MasterNodeTreeViewerTakeoverSurface
      headerAccessory={presenceAccessory}
      aside={showReviewDock ? (
        <MasterNodeTreeRouteDock
          alternateFileVersionId={alternateFileVersionId}
          collaboration={collaboration}
          fileVersionId={resolution.target.fileVersionId}
          onLeave={close}
        />
      ) : undefined}
      collaboration={collaboration}
      focusId={focusId ?? scopedRecovery?.issueId}
      modelUpload={modelUpload}
      moveToModel={moveToModel}
      onClose={close}
      onFocusVisible={onFocusVisible}
      {...(draftRecoveryScopeKey ? { onIssueDraftRecoveryChange: reportDraftRecovery } : {})}
      onSwitchView={onSwitchView}
      partName={partName}
      pinPlacement={pinPlacement}
      projectName={projectName}
      publicationPlacement={publicationPlacement}
      registerBeforeLeave={registerViewerBeforeLeave}
      revisionLabel={revisionLabel}
      revisionTrip={shownTrip}
      carriedIssueId={carriedIssueId ?? null}
      {...(openRevision ? { openRevision: openRevisionGuarded } : {})}
      {...(revisionUnavailableReason ? { openRevisionDisabledReason: revisionUnavailableReason } : {})}
      target={resolution.target}
      viewerPublication={viewerPublication ? {
        pinSource: viewerPublication.pinSource ?? null,
        route: viewerPublication.route,
        pending: viewerPublication.pending ?? false,
      } : undefined}
    />
  )
}
