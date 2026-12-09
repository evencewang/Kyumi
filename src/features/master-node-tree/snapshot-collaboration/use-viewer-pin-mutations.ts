import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { IssuePinSeverityWire } from '@/features/_shared'
import type {
  ViewerPinIdentity,
  ViewerPinScope,
  ViewerViewportPin,
} from '@/components/workspace/viewer-issue-viewport-port'
import type { IssuePinFootPort } from '../issue-detail/pin-line'
import type { LabelOffset } from '@/types'

import type {
  MasterNodeTreeIssueProjection,
  MasterNodeTreeModelPinGeometry,
  MasterNodeTreePinGeometry,
} from '../side-card/issue-collaboration'
import { isDrawingPinGeometry } from '../side-card/issue-collaboration'
import {
  PIN_REMOVE_FAILED,
  pinRefusalLine,
} from './lib/pin-words'
import type {
  MasterNodeTreeIssueFeaturePort,
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeViewerIssueHost,
} from './types'

export type ViewerPinMovementKind = 'marker' | 'anchor'
export type ViewerPinMutationPhase = 'ready' | 'saving' | 'unresolved' | 'failed'

interface CapturedViewerPinMutation {
  actorId: string
  organizationId: string
  projectId: string
  partId: string
  releaseNodeId: string
  revisionNumber: number | null
  draftId: string | null
  dimension: MasterNodeTreeSnapshotTarget['mode']
  scope: ViewerPinScope
  issueId: string
  annotationId: string
  issueUpdatedAt: string
  committedGeometry: MasterNodeTreePinGeometry
  resourceKey: string
  key: string
}

interface MoveIntent {
  kind: ViewerPinMovementKind
  labelOffset?: LabelOffset
  anchor?: MasterNodeTreePinGeometry
}

interface ImmutablePinCommand {
  operationId: string
  expectedVersion: string
  geometry?: MasterNodeTreePinGeometry
  severity?: IssuePinSeverityWire
}

export interface ViewerPinMovementState {
  kind: ViewerPinMovementKind
  phase: ViewerPinMutationPhase
  issueId: string
  annotationId: string
  committedGeometry: MasterNodeTreePinGeometry
  intendedGeometry: MasterNodeTreePinGeometry | null
  refusal: string | null
}

export type ViewerPinRemovalState =
  | { phase: 'idle'; refusal: null }
  | { phase: 'confirming'; refusal: null }
  | { phase: 'saving' | 'unresolved' | 'failed'; refusal: string | null }
  | { phase: 'removed'; refusal: null; issue: MasterNodeTreeIssueProjection }

interface MovementRecord extends ViewerPinMovementState {
  capture: CapturedViewerPinMutation
  intent: MoveIntent | null
  command: ImmutablePinCommand | null
}

interface RemovalRecord {
  capture: CapturedViewerPinMutation
  state: ViewerPinRemovalState
  command: ImmutablePinCommand | null
}

export interface ViewerPinMutationControllerInput {
  host: Pick<MasterNodeTreeViewerIssueHost,
    'actorId' | 'organizationId' | 'projectId' | 'canWrite' | 'writeDisabledReason'>
  target: Pick<MasterNodeTreeSnapshotTarget,
    'partId' | 'nodeId' | 'revisionNumber' | 'draftId' | 'fileVersionId' | 'mode'>
  scope: ViewerPinScope
  selectedIssue: MasterNodeTreeIssueProjection | null
  selectedPin: ViewerViewportPin | null
  feature?: Pick<MasterNodeTreeIssueFeaturePort, 'identity' | 'readIssue' | 'putPin' | 'deletePin'>
  issueWriteDisabledReason?: string | null
  /** G12B supplies list/detail reconciliation without replacing G9 reply or G10 task state. */
  onIssueChanged?: (issue: MasterNodeTreeIssueProjection, kind: 'move' | 'remove') => void | Promise<void>
  /** G12B binds this explicit post-removal entry to G11's ordinary Issue chooser. */
  onRepin?: (issue: MasterNodeTreeIssueProjection) => void | Promise<void>
  reportAccessRefusal?: (error: unknown) => boolean
  mintOperationId?: () => string
}

export interface ViewerPinMutationController {
  pinned: boolean
  repinAvailable: boolean
  repinDisabledReason: string | null
  /**
   * Why this person may not place or change this Issue's pin at all (write access, the Issue closed or archived,
   * another account), with no regard to this viewer's own placing: the lab viewer's Place Pin on 3D (5.11b) asks it.
   */
  placeDisabledReason?: string | null
  actionDisabledReason: string | null
  movement: ViewerPinMovementState | null
  removal: ViewerPinRemovalState
  startMovement: (kind: ViewerPinMovementKind) => boolean
  commitMarker: (event: ViewerPinScope & ViewerPinIdentity & { labelOffset: LabelOffset }) => Promise<boolean>
  commitAnchor: (event: ViewerPinScope & ViewerPinIdentity & { geometry: MasterNodeTreePinGeometry }) => Promise<boolean>
  cancelMovement: (event?: ViewerPinScope & ViewerPinIdentity) => boolean
  retryMovement: () => Promise<boolean>
  requestRemove: () => boolean
  cancelRemove: () => void
  confirmRemove: () => Promise<'removed' | 'failed' | 'unresolved' | null>
  retryRemove: () => Promise<'removed' | 'failed' | 'unresolved' | null>
  clearRemoved: () => void
  repin: () => Promise<boolean>
  /** On a 3D screen, the lab viewer's own Pin actions (the pin wiring 5.11; `IssuePinFootPort.labActions`). */
  labActions?: IssuePinFootPort['labActions']
  /** On a 3D screen, a pin off this file (card 5.2b; `IssuePinFootPort.elsewhere`). */
  elsewhere?: IssuePinFootPort['elsewhere']
}

const IDLE_REMOVAL: ViewerPinRemovalState = { phase: 'idle', refusal: null }
const ZERO_OFFSET: LabelOffset = { x: 0, y: 0 }

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function validOffset(value: unknown): value is LabelOffset {
  if (!value || typeof value !== 'object') return false
  const offset = value as Record<string, unknown>
  return finite(offset.x) && finite(offset.y)
}

function validVector(value: unknown, nonzero = false): value is { x: number; y: number; z: number } {
  if (!value || typeof value !== 'object') return false
  const vector = value as Record<string, unknown>
  return finite(vector.x) && finite(vector.y) && finite(vector.z)
    && (!nonzero || vector.x !== 0 || vector.y !== 0 || vector.z !== 0)
}

function validGeometry(geometry: MasterNodeTreePinGeometry, dimension: '2d' | '3d'): boolean {
  if (!geometry.fileVersionId) return false
  if (dimension === '2d') {
    return isDrawingPinGeometry(geometry)
      && Number.isInteger(geometry.page) && geometry.page > 0
      && finite(geometry.xPercent) && geometry.xPercent >= 0 && geometry.xPercent <= 100
      && finite(geometry.yPercent) && geometry.yPercent >= 0 && geometry.yPercent <= 100
      && (geometry.labelOffset === undefined || validOffset(geometry.labelOffset))
  }
  return !isDrawingPinGeometry(geometry)
    && validVector(geometry.position)
    && validVector(geometry.normal, true)
    && (geometry.labelOffset === undefined || validOffset(geometry.labelOffset))
    && (!geometry.cameraState || (
      validVector(geometry.cameraState.position)
      && validVector(geometry.cameraState.target)
      && (!geometry.cameraState.up || validVector(geometry.cameraState.up, true))
      // The lab's camera leaves `zoom` null when it has none (2.56); the wire leaves it out (5.21b, pinCameraWire).
      && (geometry.cameraState.zoom == null
        || (finite(geometry.cameraState.zoom) && geometry.cameraState.zoom > 0))
    ))
}

function sameScope(left: ViewerPinScope, right: ViewerPinScope): boolean {
  return left.contextKey === right.contextKey
    && left.operationEpoch === right.operationEpoch
    && left.fileVersionId === right.fileVersionId
}

function eventMatches(
  event: ViewerPinScope & ViewerPinIdentity,
  capture: CapturedViewerPinMutation,
): boolean {
  return sameScope(event, capture.scope)
    && event.issueId === capture.issueId
    && event.annotationId === capture.annotationId
}

function errorCode(error: unknown): string | null {
  const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : null
  return typeof code === 'string' ? code : null
}

function uncertain(error: unknown): boolean {
  return errorCode(error) === 'idempotency_conflict'
    || Boolean(error && typeof error === 'object'
      && (error as { certainty?: unknown }).certainty === 'uncertain')
}

function mutationRefusal(error: unknown, remove = false): string {
  return pinRefusalLine(error, remove ? PIN_REMOVE_FAILED : undefined)
}

function uncertainProjection(message: string): Error & { certainty: 'uncertain' } {
  return Object.assign(new Error(message), { certainty: 'uncertain' as const })
}

function offsetFrom(value: unknown): LabelOffset | undefined {
  return validOffset(value) ? { x: value.x, y: value.y } : undefined
}

function capturedAnnotation(
  issue: MasterNodeTreeIssueProjection,
  capture: CapturedViewerPinMutation,
) {
  return (issue.annotations ?? []).find((row) => (
    row.id === capture.annotationId && row.file_version_id === capture.scope.fileVersionId
  ))
}

function annotationGeometry(
  issue: MasterNodeTreeIssueProjection,
  capture: CapturedViewerPinMutation,
): MasterNodeTreePinGeometry | null {
  const annotation = capturedAnnotation(issue, capture)
  if (!annotation) return null
  if (capture.dimension === '2d') {
    if (annotation.shape !== 'pin' || annotation.x_percent == null || annotation.y_percent == null) return null
    const offset = offsetFrom(annotation.geometry?.labelOffset)
    return {
      fileVersionId: capture.scope.fileVersionId,
      page: annotation.page_number ?? 1,
      xPercent: annotation.x_percent,
      yPercent: annotation.y_percent,
      ...(offset ? { labelOffset: offset } : {}),
    }
  }
  const geometry = annotation.geometry
  if (annotation.shape !== 'pin_3d' || !geometry
    || !validVector(geometry.position) || !validVector(geometry.normal, true)) return null
  const offset = offsetFrom(geometry.labelOffset)
  const camera = geometry.cameraState
  return {
    fileVersionId: capture.scope.fileVersionId,
    position: geometry.position,
    normal: geometry.normal,
    ...(offset ? { labelOffset: offset } : {}),
    ...(camera && typeof camera === 'object'
      ? { cameraState: camera as MasterNodeTreeModelPinGeometry['cameraState'] } : {}),
  }
}

function issueMatchesCapture(
  issue: MasterNodeTreeIssueProjection,
  capture: CapturedViewerPinMutation,
): boolean {
  return issue.id === capture.issueId
    && issue.project_id === capture.projectId
    && issue.part_id === capture.partId
    && issue.release_node_id === capture.releaseNodeId
}

function issueHasNoCanonicalPin(issue: MasterNodeTreeIssueProjection): boolean {
  const pinRow = (issue.annotations ?? []).some((annotation) => (
    annotation.shape === 'pin_3d'
      || (annotation.shape === 'pin' && annotation.severity != null)
  ))
  return issue.pinned_file_version_id == null
    && issue.pin_target == null
    && issue.pin_severity == null
    && !pinRow
}

function commandGeometry(
  freshGeometry: MasterNodeTreePinGeometry,
  intent: MoveIntent,
): MasterNodeTreePinGeometry | null {
  if (intent.kind === 'marker') {
    if (!intent.labelOffset || !validOffset(intent.labelOffset)) return null
    return { ...freshGeometry, labelOffset: { ...intent.labelOffset } }
  }
  if (!intent.anchor || isDrawingPinGeometry(intent.anchor) !== isDrawingPinGeometry(freshGeometry)) return null
  return {
    ...intent.anchor,
    labelOffset: freshGeometry.labelOffset ? { ...freshGeometry.labelOffset } : { ...ZERO_OFFSET },
  }
}

function captureKey(input: ViewerPinMutationControllerInput): string {
  const issue = input.selectedIssue
  const pin = input.selectedPin
  return JSON.stringify([
    input.host.actorId, input.host.organizationId, input.host.projectId,
    input.target.partId, input.target.nodeId, input.target.revisionNumber,
    input.target.draftId ?? null, input.target.fileVersionId, input.target.mode,
    input.scope.contextKey, input.scope.operationEpoch, input.scope.fileVersionId,
    issue?.id ?? null, pin?.annotationId ?? null,
    input.host.canWrite, input.host.writeDisabledReason ?? null,
    input.issueWriteDisabledReason ?? null, issue?.status ?? null, issue?.archived_at ?? null,
    input.feature?.identity.ownerKey ?? null, input.feature?.identity.organizationId ?? null,
    Boolean(input.feature?.readIssue), Boolean(input.feature?.putPin), Boolean(input.feature?.deletePin),
  ])
}

function resourceKey(input: ViewerPinMutationControllerInput, issueId = input.selectedIssue?.id ?? null): string {
  return JSON.stringify([
    input.host.actorId, input.host.organizationId, input.host.projectId,
    input.target.partId, input.target.nodeId, input.target.revisionNumber,
    input.target.draftId ?? null, input.target.fileVersionId, input.target.mode,
    input.scope.contextKey, input.scope.operationEpoch, input.scope.fileVersionId,
    issueId,
  ])
}

function capture(input: ViewerPinMutationControllerInput): CapturedViewerPinMutation | null {
  const issue = input.selectedIssue
  const pin = input.selectedPin
  if (!issue || !pin || pin.issueId !== issue.id
    || pin.geometry.fileVersionId !== input.target.fileVersionId
    || input.scope.fileVersionId !== input.target.fileVersionId
    || isDrawingPinGeometry(pin.geometry) !== (input.target.mode === '2d')) return null
  return {
    actorId: input.host.actorId,
    organizationId: input.host.organizationId,
    projectId: input.host.projectId,
    partId: input.target.partId,
    releaseNodeId: input.target.nodeId,
    revisionNumber: input.target.revisionNumber,
    draftId: input.target.draftId ?? null,
    dimension: input.target.mode,
    scope: input.scope,
    issueId: issue.id,
    annotationId: pin.annotationId,
    issueUpdatedAt: issue.updated_at,
    committedGeometry: pin.geometry,
    resourceKey: resourceKey(input, issue.id),
    key: captureKey(input),
  }
}

function mutationAuthorityReason(input: ViewerPinMutationControllerInput): string | null {
  if (!input.host.canWrite) return input.host.writeDisabledReason ?? 'Issue changes are unavailable.'
  if (input.issueWriteDisabledReason) return input.issueWriteDisabledReason
  if (input.selectedIssue?.archived_at) return 'Archived issues cannot change pins.'
  if (input.selectedIssue?.status === 'resolved' || input.selectedIssue?.status === 'closed') {
    return 'Reopen this issue before changing its pin.'
  }
  if (input.feature && (input.feature.identity.ownerKey !== input.host.actorId
    || input.feature.identity.organizationId !== input.host.organizationId)) {
    return 'Return to the account and organization that opened this viewer.'
  }
  return null
}

function writeReason(input: ViewerPinMutationControllerInput, pinned: boolean): string | null {
  if (!pinned) return null
  const authority = mutationAuthorityReason(input)
  if (authority) return authority
  if (!input.feature?.readIssue || !input.feature.putPin || !input.feature.deletePin) {
    return 'Pin changes are unavailable in this viewer.'
  }
  return null
}

function repinReason(input: ViewerPinMutationControllerInput): string | null {
  if (!input.onRepin) return 'Pin placement is unavailable in this viewer.'
  return mutationAuthorityReason(input)
}

export function useViewerPinMutations(
  input: ViewerPinMutationControllerInput,
): ViewerPinMutationController {
  const [movement, setMovement] = useState<MovementRecord | null>(null)
  const [removal, setRemoval] = useState<RemovalRecord | null>(null)
  const current = useRef(input)
  current.current = input
  const currentKey = captureKey(input)
  const active = useRef(true)
  const movementRef = useRef<MovementRecord | null>(null)
  const removalRef = useRef<RemovalRecord | null>(null)
  const moveFlight = useRef<Promise<boolean> | null>(null)
  const removeFlight = useRef<Promise<'removed' | 'failed' | 'unresolved' | null> | null>(null)
  const readController = useRef<AbortController | null>(null)
  const mint = useCallback(() => current.current.mintOperationId?.() ?? crypto.randomUUID(), [])

  const reviseMovement = useCallback((next: MovementRecord | null) => {
    movementRef.current = next
    if (active.current) setMovement(next)
  }, [])
  const reviseRemoval = useCallback((next: RemovalRecord | null) => {
    removalRef.current = next
    if (active.current) setRemoval(next)
  }, [])

  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
      readController.current?.abort()
      movementRef.current = null
      removalRef.current = null
    }
  }, [])
  useEffect(() => {
    const heldMovement = movementRef.current
    const heldRemoval = removalRef.current
    if ((heldMovement && heldMovement.capture.key !== currentKey)
      || (heldRemoval && (heldRemoval.state.phase === 'removed'
        ? heldRemoval.capture.resourceKey !== resourceKey(current.current, heldRemoval.capture.issueId)
        : heldRemoval.capture.key !== currentKey))) {
      readController.current?.abort()
      moveFlight.current = null
      removeFlight.current = null
      reviseMovement(null)
      reviseRemoval(null)
    }
  }, [currentKey, reviseMovement, reviseRemoval])

  const selectedCapture = capture(input)
  const pinned = selectedCapture !== null
  const actionDisabledReason = writeReason(input, pinned)
  const repinDisabledReason = repinReason(input)
  const placeDisabledReason = mutationAuthorityReason(input)

  const isCurrent = useCallback((held: CapturedViewerPinMutation): boolean => {
    if (!active.current || captureKey(current.current) !== held.key) return false
    const now = capture(current.current)
    return Boolean(now && now.key === held.key && sameScope(now.scope, held.scope)
      && current.current.host.canWrite && !writeReason(current.current, true))
  }, [])

  const isCurrentResource = useCallback((held: CapturedViewerPinMutation): boolean => (
    active.current
    && held.resourceKey === resourceKey(current.current, held.issueId)
    && !mutationAuthorityReason(current.current)
  ), [])

  const freshIssue = useCallback(async (held: CapturedViewerPinMutation): Promise<{
    issue: MasterNodeTreeIssueProjection
    geometry: MasterNodeTreePinGeometry
    severity: IssuePinSeverityWire
  }> => {
    const feature = current.current.feature
    if (!feature?.readIssue) throw new Error('Pin changes are unavailable in this viewer.')
    readController.current?.abort()
    const controller = new AbortController()
    readController.current = controller
    const issue = await feature.readIssue({
      issueId: held.issueId,
      messageLimit: 1,
      attachmentLimit: 1,
      signal: controller.signal,
    })
    if (!isCurrent(held) || controller.signal.aborted) throw new DOMException('The pin context changed.', 'AbortError')
    if (!issueMatchesCapture(issue, held)) {
      throw new Error('The saved pin no longer belongs to this file and revision.')
    }
    if (!issue.severity) throw new Error('Choose an issue severity before changing its pin.')
    const geometry = annotationGeometry(issue, held)
    if (!geometry || !validGeometry(geometry, held.dimension)) {
      throw Object.assign(new Error('The saved pin is no longer available.'), { code: 'resource_not_found' })
    }
    return { issue, geometry, severity: issue.severity }
  }, [isCurrent])

  const finishIssueChange = useCallback(async (
    held: CapturedViewerPinMutation,
    issue: MasterNodeTreeIssueProjection,
    kind: 'move' | 'remove',
  ) => {
    if (!isCurrent(held)) return
    try {
      await current.current.onIssueChanged?.(issue, kind)
    } catch {
      // The server answer is authoritative. A local cache/list refresh failure
      // must not turn a committed command into a retryable mutation.
    }
  }, [isCurrent])

  const executeMove = useCallback(async (
    record: MovementRecord,
    replay: boolean,
  ): Promise<boolean> => {
    if (!isCurrent(record.capture)) return false
    let command = replay ? record.command : null
    let next = record
    try {
      if (!command) {
        const fresh = await freshIssue(record.capture)
        if (!isCurrent(record.capture)) return false
        const geometry = record.intent ? commandGeometry(fresh.geometry, record.intent) : null
        if (!geometry || !validGeometry(geometry, record.capture.dimension)
          || geometry.fileVersionId !== record.capture.scope.fileVersionId) {
          throw new Error('Choose a valid point on this file before saving the pin.')
        }
        command = {
          operationId: mint(),
          expectedVersion: fresh.issue.updated_at,
          geometry,
          severity: fresh.severity,
        }
        next = { ...record, committedGeometry: fresh.geometry, intendedGeometry: geometry, command }
        reviseMovement(next)
      }
      if (!isCurrent(record.capture)) return false
      const feature = current.current.feature
      if (!feature?.putPin || !command.geometry || !command.severity) return false
      const answer = await feature.putPin({
        projectId: record.capture.projectId,
        issueId: record.capture.issueId,
        geometry: command.geometry,
        severity: command.severity,
        draftId: record.capture.draftId,
        expectedVersion: command.expectedVersion,
        operationId: command.operationId,
      })
      if (!isCurrent(record.capture)) return false
      const savedGeometry = annotationGeometry(answer, record.capture)
      if (!issueMatchesCapture(answer, record.capture) || !savedGeometry
        || !validGeometry(savedGeometry, record.capture.dimension)) {
        throw uncertainProjection('The saved pin response did not match this issue and file.')
      }
      reviseMovement(null)
      await finishIssueChange(record.capture, answer, 'move')
      return true
    } catch (error) {
      if (!isCurrent(record.capture) || error instanceof DOMException && error.name === 'AbortError') return false
      current.current.reportAccessRefusal?.(error)
      const unresolved = Boolean(replay && command) || uncertain(error)
      reviseMovement({
        ...next,
        phase: unresolved ? 'unresolved' : 'failed',
        refusal: mutationRefusal(error),
        command: unresolved ? command : null,
      })
      return false
    }
  }, [finishIssueChange, freshIssue, isCurrent, mint, reviseMovement])

  const runMove = useCallback((record: MovementRecord, replay: boolean): Promise<boolean> => {
    if (moveFlight.current) return moveFlight.current
    const saving = { ...record, phase: 'saving' as const, refusal: null }
    reviseMovement(saving)
    const flight = executeMove(saving, replay).finally(() => {
      if (moveFlight.current === flight) moveFlight.current = null
    })
    moveFlight.current = flight
    return flight
  }, [executeMove, reviseMovement])

  const startMovement = useCallback((kind: ViewerPinMovementKind): boolean => {
    const held = capture(current.current)
    if (!held || writeReason(current.current, true) || movementRef.current || removalRef.current) return false
    reviseMovement({
      capture: held,
      kind,
      phase: 'ready',
      issueId: held.issueId,
      annotationId: held.annotationId,
      committedGeometry: held.committedGeometry,
      intendedGeometry: null,
      refusal: null,
      intent: null,
      command: null,
    })
    return true
  }, [reviseMovement])

  const commitIntent = useCallback((
    event: ViewerPinScope & ViewerPinIdentity,
    intent: MoveIntent,
  ): Promise<boolean> => {
    const held = movementRef.current
    if (!held || !eventMatches(event, held.capture) || !isCurrent(held.capture)) return Promise.resolve(false)
    if (held.phase === 'saving') return moveFlight.current ?? Promise.resolve(false)
    if (held.phase !== 'ready' || held.kind !== intent.kind) return Promise.resolve(false)
    const next = { ...held, intent }
    reviseMovement(next)
    return runMove(next, false)
  }, [isCurrent, reviseMovement, runMove])

  const commitMarker = useCallback((
    event: ViewerPinScope & ViewerPinIdentity & { labelOffset: LabelOffset },
  ) => commitIntent(event, {
    kind: 'marker',
    labelOffset: validOffset(event.labelOffset) ? { ...event.labelOffset } : undefined,
  }), [commitIntent])

  const commitAnchor = useCallback((
    event: ViewerPinScope & ViewerPinIdentity & { geometry: MasterNodeTreePinGeometry },
  ) => commitIntent(event, {
    kind: 'anchor',
    anchor: validGeometry(event.geometry, current.current.target.mode)
      && event.geometry.fileVersionId === current.current.target.fileVersionId
      ? event.geometry : undefined,
  }), [commitIntent])

  const cancelMovement = useCallback((event?: ViewerPinScope & ViewerPinIdentity): boolean => {
    const held = movementRef.current
    if (!held || (event && !eventMatches(event, held.capture)) || !isCurrent(held.capture)
      || held.phase === 'saving' || held.phase === 'unresolved') return false
    reviseMovement(null)
    return true
  }, [isCurrent, reviseMovement])

  const retryMovement = useCallback((): Promise<boolean> => {
    const held = movementRef.current
    if (!held || !isCurrent(held.capture)
      || (held.phase !== 'failed' && held.phase !== 'unresolved')) return Promise.resolve(false)
    return runMove(held, held.phase === 'unresolved')
  }, [isCurrent, runMove])

  const requestRemove = useCallback((): boolean => {
    const held = capture(current.current)
    if (!held || writeReason(current.current, true) || movementRef.current || removalRef.current) return false
    reviseRemoval({ capture: held, state: { phase: 'confirming', refusal: null }, command: null })
    return true
  }, [reviseRemoval])

  const cancelRemove = useCallback(() => {
    const held = removalRef.current
    if (held?.state.phase === 'confirming' || held?.state.phase === 'failed') reviseRemoval(null)
  }, [reviseRemoval])

  const executeRemove = useCallback(async (
    record: RemovalRecord,
    replay: boolean,
  ): Promise<'removed' | 'failed' | 'unresolved' | null> => {
    if (!isCurrent(record.capture)) return null
    let command = replay ? record.command : null
    let freshWithoutPin: MasterNodeTreeIssueProjection | null = null
    try {
      if (!command) {
        const fresh = await freshIssue(record.capture).catch(async (error) => {
          if (errorCode(error) !== 'resource_not_found') throw error
          const feature = current.current.feature
          const issue = await feature?.readIssue?.({
            issueId: record.capture.issueId, messageLimit: 1, attachmentLimit: 1,
          })
          if (issue && issueMatchesCapture(issue, record.capture)
            && issueHasNoCanonicalPin(issue)) freshWithoutPin = issue
          else throw error
          return null
        })
        if (!isCurrent(record.capture)) return null
        if (freshWithoutPin) {
          reviseRemoval({ ...record, state: { phase: 'removed', refusal: null, issue: freshWithoutPin }, command: null })
          await finishIssueChange(record.capture, freshWithoutPin, 'remove')
          return 'removed'
        }
        if (!fresh) return null
        command = { operationId: mint(), expectedVersion: fresh.issue.updated_at }
        reviseRemoval({ ...record, state: { phase: 'saving', refusal: null }, command })
      }
      if (!isCurrent(record.capture)) return null
      const feature = current.current.feature
      if (!feature?.deletePin) return null
      const answer = await feature.deletePin({
        projectId: record.capture.projectId,
        issueId: record.capture.issueId,
        expectedVersion: command.expectedVersion,
        operationId: command.operationId,
      })
      if (!isCurrent(record.capture)) return null
      if (!issueMatchesCapture(answer, record.capture) || !issueHasNoCanonicalPin(answer)) {
        throw uncertainProjection('The removed pin response did not match this issue and file.')
      }
      reviseRemoval({ ...record, state: { phase: 'removed', refusal: null, issue: answer }, command: null })
      await finishIssueChange(record.capture, answer, 'remove')
      return 'removed'
    } catch (error) {
      if (!isCurrent(record.capture) || error instanceof DOMException && error.name === 'AbortError') return null
      current.current.reportAccessRefusal?.(error)
      const unresolved = Boolean(replay && command) || uncertain(error)
      reviseRemoval({
        ...record,
        state: {
          phase: unresolved ? 'unresolved' : 'failed',
          refusal: mutationRefusal(error, true),
        },
        command: unresolved ? command : null,
      })
      return unresolved ? 'unresolved' : 'failed'
    }
  }, [finishIssueChange, freshIssue, isCurrent, mint, reviseRemoval])

  const runRemove = useCallback((record: RemovalRecord, replay: boolean) => {
    if (removeFlight.current) return removeFlight.current
    const saving = { ...record, state: { phase: 'saving' as const, refusal: null } }
    reviseRemoval(saving)
    const flight = executeRemove(saving, replay).finally(() => {
      if (removeFlight.current === flight) removeFlight.current = null
    })
    removeFlight.current = flight
    return flight
  }, [executeRemove, reviseRemoval])

  const confirmRemove = useCallback(() => {
    const held = removalRef.current
    if (held?.state.phase === 'saving') return removeFlight.current ?? Promise.resolve(null)
    if (!held || held.state.phase !== 'confirming' || !isCurrent(held.capture)) return Promise.resolve(null)
    return runRemove(held, false)
  }, [isCurrent, runRemove])

  const retryRemove = useCallback(() => {
    const held = removalRef.current
    if (!held || !isCurrent(held.capture)
      || (held.state.phase !== 'failed' && held.state.phase !== 'unresolved')) return Promise.resolve(null)
    return runRemove(held, held.state.phase === 'unresolved')
  }, [isCurrent, runRemove])

  const clearRemoved = useCallback(() => {
    if (removalRef.current?.state.phase === 'removed') reviseRemoval(null)
  }, [reviseRemoval])

  const repin = useCallback(async (): Promise<boolean> => {
    const held = removalRef.current
    if (!held || held.state.phase !== 'removed' || !isCurrentResource(held.capture)
      || repinReason(current.current) || !current.current.onRepin) return false
    await current.current.onRepin(held.state.issue)
    return isCurrentResource(held.capture)
  }, [isCurrentResource])

  const visibleMovement = movement?.capture.key === currentKey ? movement : null
  const visibleRemoval = removal && (removal.state.phase === 'removed'
    ? removal.capture.resourceKey === resourceKey(input, removal.capture.issueId)
    : removal.capture.key === currentKey) ? removal.state : IDLE_REMOVAL
  return useMemo(() => ({
    pinned,
    repinAvailable: Boolean(input.onRepin),
    repinDisabledReason,
    placeDisabledReason,
    actionDisabledReason,
    movement: visibleMovement,
    removal: visibleRemoval,
    startMovement,
    commitMarker,
    commitAnchor,
    cancelMovement,
    retryMovement,
    requestRemove,
    cancelRemove,
    confirmRemove,
    retryRemove,
    clearRemoved,
    repin,
  }), [actionDisabledReason, cancelMovement, cancelRemove, clearRemoved, commitAnchor, commitMarker,
    confirmRemove, input.onRepin, pinned, placeDisabledReason, repin, repinDisabledReason, requestRemove,
    retryMovement, retryRemove,
    startMovement, visibleMovement, visibleRemoval])
}
