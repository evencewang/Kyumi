import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'

import { KyumiDialog, KyumiDialogDescription, KyumiDialogTitle } from '@/components/ui/kyumi-overlays'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'

import { viewerIssueContextKey } from '../lib/viewer-issue-context'
import type {
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeViewerIssueContext,
  MasterNodeTreeViewerIssueHost,
} from '../types'

import '../../side-card/side-card.css'

let nextViewerIssueEpoch = 0

export type ViewerIssueSidecardPanel = {
  element: HTMLElement
  mode: 'dock' | 'overlay'
}

/** The file on show, as the sidecard already has it, for an Issue's details. */
export type ViewerIssueSidecardFile = {
  name: string
  revisionNumber: number | null
  mode: MasterNodeTreeSnapshotTarget['mode']
}

/**
 * The sidecard header's slot, which an open Issue view fills in place of the
 * "Issues" heading. Refs, not state: filling it never re-renders the host
 * or its content.
 */
type ViewerIssueHeaderSlot = {
  file: ViewerIssueSidecardFile
  heading: RefObject<HTMLHeadingElement | null>
  slot: RefObject<HTMLDivElement | null>
}

const ViewerIssueHeaderContext = createContext<ViewerIssueHeaderSlot | null>(null)

/**
 * An open Issue view's header controls (back, details, actions). Inside the
 * sidecard they sit in its header and the "Issues" heading steps aside while
 * they are there; a view rendered on its own keeps them where it put them,
 * and has no file on show to tell them.
 */
export function ViewerIssueSidecardHeader({ children }: {
  children: (file: ViewerIssueSidecardFile | null) => ReactNode
}) {
  const header = useContext(ViewerIssueHeaderContext)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!header) return
    // The slot is known only once the header is on the page; taking it here,
    // before paint, re-renders only this component.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSlot(header.slot.current)
    // The heading takes no props React would reset, so it stays hidden
    // until this view leaves.
    const heading = header.heading.current
    if (!heading) return
    heading.toggleAttribute('hidden', true)
    return () => { heading.toggleAttribute('hidden', false) }
  }, [header])
  if (!header) return <>{children(null)}</>
  return slot ? createPortal(children(header.file), slot) : null
}

export function ViewerIssueSidecardHost({
  focusId, folded = false, host, labSlot = null, narrow, target, onDismiss, onPanelChange, open,
  operationEpoch: suppliedEpoch,
}: {
  focusId?: string
  /**
   * The lab viewer's side card body (card 4.4; 32.3, 14.1): on a 3D screen the content is drawn there, inside the
   * lab's own card with its head, rail and overlay; this host draws no frame of its own.
   */
  labSlot?: HTMLElement | null
  /**
   * Folded aside for an Issue placement: the content stays mounted, hidden
   * and inert, so its local edits survive until it comes back.
   */
  folded?: boolean
  host: MasterNodeTreeViewerIssueHost
  /** Below the MNT breakpoint the sidecard is an overlay; the viewer owns the query. */
  narrow: boolean
  target: MasterNodeTreeSnapshotTarget
  onDismiss: () => void
  onPanelChange?: (panel: ViewerIssueSidecardPanel | null) => void
  open: boolean
  operationEpoch?: number
}) {
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(focusId ?? null)
  const [localOperationEpoch] = useState(() => ++nextViewerIssueEpoch)
  const operationEpoch = suppliedEpoch ?? localOperationEpoch
  const selectedRef = useRef<string | null>(focusId ?? null)
  const selectionEpochRef = useRef(0)
  const selectionEpoch = selectionEpochRef.current
  const activeRef = useRef(true)
  const contextKey = viewerIssueContextKey(host, target)
  useLayoutEffect(() => {
    activeRef.current = true
    return () => { activeRef.current = false }
  }, [])
  useLayoutEffect(() => {
    if (!focusId || focusId === selectedRef.current) return
    selectionEpochRef.current += 1
    selectedRef.current = focusId
    setSelectedIssueId(focusId)
  }, [focusId])
  // The header slot an open Issue view fills with its own controls.
  const headerHeading = useRef<HTMLHeadingElement>(null)
  const headerSlot = useRef<HTMLDivElement>(null)
  const header = useMemo<ViewerIssueHeaderSlot>(() => ({
    file: { name: target.fileName, revisionNumber: target.revisionNumber, mode: target.mode },
    heading: headerHeading, slot: headerSlot,
  }), [target.fileName, target.mode, target.revisionNumber])
  const reportPanel = useCallback((element: HTMLElement | null) => {
    onPanelChange?.(element && open
      ? { element, mode: narrow ? 'overlay' : 'dock' }
      : null)
  }, [narrow, onPanelChange, open])

  const isCurrent = useCallback((issueId = selectedIssueId) => (
    activeRef.current && selectionEpochRef.current === selectionEpoch && selectedRef.current === issueId
  ), [selectedIssueId, selectionEpoch])
  const selectIssue = useCallback((issueId: string | null) => {
    if (!activeRef.current || !host.canRead || selectionEpochRef.current !== selectionEpoch
      || selectedRef.current !== selectedIssueId) return false
    if (selectedRef.current !== issueId) selectionEpochRef.current += 1
    selectedRef.current = issueId
    setSelectedIssueId(issueId)
    return true
  }, [host.canRead, selectedIssueId, selectionEpoch])
  const canComment = (host.canComment ?? host.canWrite) && (host.canCommentOn?.({
    partId: target.partId, releaseNodeId: target.nodeId, draftId: target.draftId,
  }) ?? true)
  const context: MasterNodeTreeViewerIssueContext = {
    contextKey,
    operationEpoch,
    actorId: host.actorId,
    organizationId: host.organizationId,
    projectId: host.projectId,
    partId: target.partId,
    releaseNodeId: target.nodeId,
    revisionNumber: target.revisionNumber,
    checkinId: target.checkinId,
    draftId: target.draftId ?? null,
    fileVersionId: target.fileVersionId,
    dimension: target.mode,
    selectedIssueId,
    canRead: host.canRead,
    canComment,
    commentDisabledReason: host.commentDisabledReason ?? host.writeDisabledReason,
    canWrite: host.canWrite,
    writeDisabledReason: host.canWrite ? null : host.writeDisabledReason,
    isCurrent,
    selectIssue,
    issueWriteDisabledReason: (issue, action) => {
      if (!activeRef.current || selectionEpochRef.current !== selectionEpoch
        || selectedRef.current !== selectedIssueId) {
        return 'The viewed issue context changed.'
      }
      if (action === 'reply') {
        if (!canComment) return host.commentDisabledReason ?? 'Comments are unavailable for this node.'
      } else if (!host.canWrite) return host.writeDisabledReason ?? 'Issue changes are unavailable.'
      if (issue.archived_at) return 'Archived issues cannot be changed.'
      if ((action === 'pin' || action === 'task')
        && (issue.status === 'resolved' || issue.status === 'closed')) {
        return 'Closed issues cannot change pins or tasks.'
      }
      return null
    },
  }
  if (labSlot) {
    // The lab card's head says "Issues" (or "‹ Issues" with Back) and carries the count; an open Issue's details and
    // "…" keep their own row under it, its Back and the New issue line step aside (40.7A, CC1, CC2).
    return createPortal(
      <div
        aria-label="Issues"
        className="k-mnt-v1-9 k-mnt-side-card mnt-viewer-issue-host"
        data-mode="lab"
        id="mnt-viewer-issue-sidecard"
        role="region"
      >
        <div className="mnt-viewer-issue-host__header">
          <div className="mnt-viewer-issue-host__header-slot" ref={headerSlot} />
        </div>
        <ViewerIssueHeaderContext.Provider value={header}>
          {!host.canRead && host.renderReadLossContent ? (
            host.renderReadLossContent(context)
          ) : !host.canRead ? (
            <p role="alert">{host.readDisabledReason ?? 'Issues are unavailable.'}</p>
          ) : host.renderContent ? (
            host.renderContent(context)
          ) : (
            <p role="status">Issues are unavailable in this viewer.</p>
          )}
        </ViewerIssueHeaderContext.Provider>
      </div>,
      labSlot,
    )
  }
  if (!open) return null
  const panel = (
    <aside
      aria-label="Issue sidecard"
      className="k-mnt-v1-9 k-mnt-side-card mnt-viewer-issue-host"
      data-mode={narrow ? 'overlay' : 'dock'}
      data-open="true"
      hidden={folded || undefined}
      inert={folded || undefined}
      id="mnt-viewer-issue-sidecard"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        onDismiss()
      }}
      ref={reportPanel}
    >
      {/* "Issues", or an open Issue's back, details and actions in the slot.
          The viewer's Sidecard toggle collapses a dock; on a phone the
          overlay covers that toggle, so it carries its own collapse. */}
      <div className="mnt-viewer-issue-host__header">
        <h2 ref={headerHeading}>Issues</h2>
        <div className="mnt-viewer-issue-host__header-slot" ref={headerSlot} />
        {narrow ? <button aria-label="Collapse sidecard" className="k-button k-button--ghost k-mnt-side-card__hit"
          onClick={onDismiss} type="button">
          <KyumiIcon name="close" />
        </button> : null}
      </div>
      <ViewerIssueHeaderContext.Provider value={header}>
        {!host.canRead && host.renderReadLossContent ? (
          host.renderReadLossContent(context)
        ) : !host.canRead ? (
          <p role="alert">{host.readDisabledReason ?? 'Issues are unavailable.'}</p>
        ) : host.renderContent ? (
          host.renderContent(context)
        ) : (
          <p role="status">Issues are unavailable in this viewer.</p>
        )}
      </ViewerIssueHeaderContext.Provider>
    </aside>
  )
  if (!narrow) return panel
  return (
    <KyumiDialog onOpenChange={(next) => { if (!next && !folded) onDismiss() }} open={!folded}>
      <KyumiMntDialogContent
        aria-modal="true"
        className="mnt-side-card-dialog"
        finalFocus={false}
        keepMounted
        overlayClassName="mnt-side-card-dialog__overlay"
        showCloseButton={false}
      >
        <KyumiDialogTitle className="sr-only">Issues</KyumiDialogTitle>
        <KyumiDialogDescription className="sr-only">Issues for the exact file on screen.</KyumiDialogDescription>
        {panel}
      </KyumiMntDialogContent>
    </KyumiDialog>
  )
}
