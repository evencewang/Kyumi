import { useLayoutEffect, useState } from 'react'

import type {
  ViewerIssuePlacementPort,
  ViewerIssueViewportPort,
  ViewerPinScope,
} from '@/components/workspace/viewer-issue-viewport-port'

import { isDrawingPinGeometry } from '../side-card/issue-collaboration'
import { viewerIssueContextKey } from './lib/viewer-issue-context'
import type { ViewerIssueListSession } from './use-viewer-issue-list'
import type {
  MasterNodeTreeIssuePublicationPlacement,
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeViewerIssueHost,
} from './types'

interface ActivePlacementContext {
  armed: boolean
  host: MasterNodeTreeViewerIssueHost
  issueList: ViewerIssueListSession
  placement: MasterNodeTreeIssuePublicationPlacement | null
  target: MasterNodeTreeSnapshotTarget
}

type ArmedPlacementContext = ActivePlacementContext & {
  armed: true
  placement: MasterNodeTreeIssuePublicationPlacement
}

type AllowedPlacementContext = ArmedPlacementContext | (ActivePlacementContext & {
  armed: false
  placement: null
})

class ActivePlacementContextRef {
  #current: ActivePlacementContext | null = null

  read(): ActivePlacementContext | null {
    return this.#current
  }

  set(current: ActivePlacementContext | null): void {
    this.#current = current
  }
}

function sameScope(left: ViewerPinScope, right: ViewerPinScope): boolean {
  return left.contextKey === right.contextKey
    && left.operationEpoch === right.operationEpoch
    && left.fileVersionId === right.fileVersionId
}

function exactIntentIsArmed(
  host: MasterNodeTreeViewerIssueHost,
  issueList: ViewerIssueListSession,
  placement: MasterNodeTreeIssuePublicationPlacement | undefined,
  target: MasterNodeTreeSnapshotTarget,
): placement is MasterNodeTreeIssuePublicationPlacement {
  if (!placement || placement.chooserOpen || !host.canRead || !host.canWrite) return false
  const scope = issueList.issueViewport.scope
  if (scope.contextKey !== viewerIssueContextKey(host, target)
    || scope.fileVersionId !== target.fileVersionId) return false
  return placement.choices.some((choice) => choice.enabled
    && viewerIssueContextKey(host, choice.target) === scope.contextKey)
}

export function viewerIssuePublicationGeometryMatchesTarget(
  target: MasterNodeTreeSnapshotTarget,
  geometry: MasterNodeTreeIssuePublicationPlacement['temporaryGeometry'],
): boolean {
  return Boolean(geometry && geometry.fileVersionId === target.fileVersionId
    && (target.mode === '2d') === isDrawingPinGeometry(geometry))
}

function currentForEvent(
  active: ActivePlacementContextRef,
  captured: { intentId: string; scope: ViewerPinScope; selectedIssueId: string | null },
  event: ViewerPinScope,
): ArmedPlacementContext | null {
  const current = active.read()
  if (!current?.armed || !current.placement || current.placement.intentId !== captured.intentId
    || !sameScope(event, captured.scope)
    || !sameScope(event, current.issueList.issueViewport.scope)
    || current.issueList.issueViewport.selectedIssueId !== captured.selectedIssueId) return null
  return current as ArmedPlacementContext
}

function currentAfterGuard(
  active: ActivePlacementContextRef,
  captured: { intentId: string; scope: ViewerPinScope; selectedIssueId: string | null },
): AllowedPlacementContext | null {
  const current = active.read()
  if (!current || !current.host.canRead || !current.host.canWrite
    || !sameScope(captured.scope, current.issueList.issueViewport.scope)
    || current.issueList.issueViewport.selectedIssueId !== captured.selectedIssueId) return null
  if (!current.placement) return current as AllowedPlacementContext
  if (!current.armed || current.placement.intentId !== captured.intentId) return null
  return current as ArmedPlacementContext
}

export function useViewerIssuePlacementPort({
  confirmBeforeLeave,
  host,
  issueList,
  onSelectionVisible,
  placement,
  target,
}: {
  confirmBeforeLeave: () => Promise<boolean>
  host: MasterNodeTreeViewerIssueHost | undefined
  issueList: ViewerIssueListSession | undefined
  onSelectionVisible: () => void
  placement: MasterNodeTreeIssuePublicationPlacement | undefined
  target: MasterNodeTreeSnapshotTarget
}): {
  issueViewport: ViewerIssueViewportPort | null
  publicationArmed: boolean
  cancelPublication: (() => void) | null
} {
  const [active] = useState(() => new ActivePlacementContextRef())
  const armed = Boolean(host && issueList && exactIntentIsArmed(host, issueList, placement, target))
  useLayoutEffect(() => {
    active.set(host && issueList ? {
      armed, host, issueList, placement: placement ?? null, target,
    } : null)
    return () => active.set(null)
  }, [active, armed, host, issueList, placement, target])
  const [invalidHit, setInvalidHit] = useState<{ key: string; message: string } | null>(null)
  if (!host || !issueList) return {
    issueViewport: null, publicationArmed: false, cancelPublication: null,
  }
  const page = issueList.issueViewport
  if (!armed || !placement) return {
    issueViewport: page, publicationArmed: false, cancelPublication: null,
  }

  const captured = {
    intentId: placement.intentId,
    scope: page.scope,
    selectedIssueId: page.selectedIssueId,
  }
  const feedbackKey = JSON.stringify([placement.intentId, page.scope])
  const cancelPublication = () => {
    const current = currentForEvent(active, captured, captured.scope)
    if (!current) return
    active.set({ ...current, armed: false, placement: null })
    current.placement.onCancel()
  }
  const port: ViewerIssuePlacementPort = {
    ...page,
    placement: {
      kind: placement.kind,
      issueId: placement.issueId,
      held: viewerIssuePublicationGeometryMatchesTarget(target, placement.temporaryGeometry)
        ? placement.temporaryGeometry : null,
      severity: placement.severity,
      // A new Issue is named "New issue" until it has a title (Jimmy, 23 Sep 2026).
      ...(placement.title.trim()
        ? { title: placement.title.trim() }
        : placement.kind === 'new' ? { title: 'New issue' } : {}),
      instruction: target.mode === '2d'
        ? 'Click the drawing to place the issue pin'
        : 'Click the model to place the issue pin',
      invalidHitMessage: invalidHit?.key === feedbackKey ? invalidHit.message : null,
    },
    onSelectPin: (event) => {
      const current = currentForEvent(active, captured, event)
      const pin = current?.issueList.issueViewport.pins.find((candidate) => (
        candidate.issueId === event.issueId && candidate.annotationId === event.annotationId
      ))
      if (!current || !pin) return
      void (async () => {
        const allowed = await confirmBeforeLeave()
        if (!allowed) return
        const latest = currentAfterGuard(active, captured)
        const latestPin = latest?.issueList.issueViewport.pins.find((candidate) => (
          candidate.issueId === event.issueId && candidate.annotationId === event.annotationId
        ))
        const issue = latest?.issueList.issues.find((candidate) => candidate.id === event.issueId)
        if (!latest || !latestPin || !issue) return
        if (latest.placement) cancelPublication()
        if (latest.issueList.issueViewport.selectedIssueId !== issue.id) {
          latest.issueList.selectIssue(issue)
        }
        onSelectionVisible()
      })()
    },
    onValidHit: (event) => {
      const current = currentForEvent(active, captured, event)
      if (!current || event.issueId !== current.placement.issueId || event.annotationId !== null
        || !viewerIssuePublicationGeometryMatchesTarget(current.target, event.geometry)) return
      setInvalidHit(null)
      current.placement.onPlace(event.geometry)
    },
    onInvalidHit: (event) => {
      const current = currentForEvent(active, captured, event)
      if (!current || event.issueId !== current.placement.issueId || event.annotationId !== null) return
      setInvalidHit({
        key: feedbackKey,
        message: current.target.mode === '2d'
          ? 'Choose a point inside a drawing sheet.'
          : 'Choose a point on the model surface.',
      })
    },
    onCancelPlacement: (event) => {
      const current = currentForEvent(active, captured, event)
      if (!current || event.issueId !== current.placement.issueId || event.annotationId !== null) return
      void (async () => {
        const allowed = await confirmBeforeLeave()
        if (!allowed) return
        const latest = currentAfterGuard(active, captured)
        if (!latest) return
        setInvalidHit(null)
        if (latest.placement) cancelPublication()
      })()
    },
  }
  return { issueViewport: port, publicationArmed: true, cancelPublication }
}
