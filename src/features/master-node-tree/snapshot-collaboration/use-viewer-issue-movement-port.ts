import { useLayoutEffect, useMemo, useRef, useState } from 'react'

import type {
  ViewerIssueMovementPort,
  ViewerIssueViewportPort,
  ViewerPinIdentity,
  ViewerPinScope,
} from '@/components/workspace/viewer-issue-viewport-port'

import type { ViewerPinMutationController } from './use-viewer-pin-mutations'

function sameScope(left: ViewerPinScope, right: ViewerPinScope): boolean {
  return left.contextKey === right.contextKey
    && left.operationEpoch === right.operationEpoch
    && left.fileVersionId === right.fileVersionId
}

function sameMovement(
  event: ViewerPinScope & ViewerPinIdentity,
  scope: ViewerPinScope,
  controller: ViewerPinMutationController,
): boolean {
  const movement = controller.movement
  return Boolean(movement
    && sameScope(event, scope)
    && event.issueId === movement.issueId
    && event.annotationId === movement.annotationId)
}

interface ActiveMovementPort {
  base: ViewerIssueViewportPort
  controller: ViewerPinMutationController
}

/**
 * G12's FE2 adapter. The renderer reports the exact scope and pin identity it
 * captured at gesture start; the mutation controller owns every later read,
 * command, replay and rollback decision.
 */
export function useViewerIssueMovementPort({
  base,
  controller,
}: {
  base: ViewerIssueViewportPort | null
  controller: ViewerPinMutationController | undefined
}): ViewerIssueViewportPort | null {
  const active = useRef<ActiveMovementPort | null>(null)
  useLayoutEffect(() => {
    active.current = base && controller ? { base, controller } : null
    return () => { active.current = null }
  }, [base, controller])
  const [invalidHit, setInvalidHit] = useState<{ key: string; message: string } | null>(null)
  const movement = controller?.movement ?? null
  const movementKey = movement && base ? JSON.stringify([
    base.scope, movement.issueId, movement.annotationId, movement.kind,
  ]) : null

  return useMemo(() => {
    if (!base || !controller) return base
    // A new-Issue placement owns the viewport until it is disarmed. The two
    // intents are never exposed together.
    if (!movement || ('placement' in base && base.placement)) return base
    const currentFor = (event: ViewerPinScope & ViewerPinIdentity) => {
      const current = active.current
      if (!current || !sameMovement(event, current.base.scope, current.controller)) return null
      return current
    }
    const port: ViewerIssueMovementPort = {
      ...base,
      placement: null,
      movement: {
        kind: movement.kind,
        phase: movement.phase,
        issueId: movement.issueId,
        annotationId: movement.annotationId,
        instruction: movement.kind === 'marker'
          ? 'Drag the marker to save its shared position.'
          : base.pins.some((pin) => 'page' in pin.geometry)
            ? 'Choose a new point on this drawing.'
            : 'Choose a new point on this model.',
        invalidHitMessage: invalidHit?.key === movementKey ? invalidHit.message : null,
      },
      // Pin selection is intentionally inert while one captured pin gesture
      // owns the viewport. A later ordinary selection starts after movement
      // has been stopped from the sidecard.
      onSelectPin: (event) => { void currentFor(event) },
      // Placement callbacks remain fail-closed while movement is active. The
      // strict shared port requires the capability shape, while FE3 dispatches
      // movement through the three callbacks below.
      onValidHit: (event) => { void currentFor({ ...event, issueId: event.issueId ?? '', annotationId: event.annotationId ?? '' }) },
      onCancelPlacement: (event) => { void currentFor({ ...event, issueId: event.issueId ?? '', annotationId: '' }) },
      onInvalidHit: (event) => {
        if (event.issueId == null || event.annotationId == null) return
        const current = currentFor({ ...event, issueId: event.issueId, annotationId: event.annotationId })
        if (!current || current.controller.movement?.kind !== 'anchor') return
        setInvalidHit({
          key: JSON.stringify([
            current.base.scope, event.issueId, event.annotationId, current.controller.movement.kind,
          ]),
          message: current.base.pins.some((pin) => 'page' in pin.geometry)
            ? 'Choose a point inside a drawing sheet.'
            : 'Choose a point on the model surface.',
        })
      },
      onMarkerCommit: (event) => {
        const current = currentFor(event)
        if (!current || current.controller.movement?.kind !== 'marker') return
        setInvalidHit(null)
        void current.controller.commitMarker(event)
      },
      onAnchorCommit: (event) => {
        const current = currentFor(event)
        if (!current || current.controller.movement?.kind !== 'anchor') return
        setInvalidHit(null)
        void current.controller.commitAnchor(event)
      },
      onCancelMove: (event) => {
        const current = currentFor(event)
        if (!current || !current.controller.cancelMovement(event)) return
        setInvalidHit(null)
      },
    }
    return port
  }, [active, base, controller, invalidHit, movement, movementKey])
}
