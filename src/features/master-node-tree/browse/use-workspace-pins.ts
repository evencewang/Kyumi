import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef } from 'react'

import { CollaborationRuntimeError, type IssuePinSeverityWire } from '@/features/_shared'

import type { MasterNodeTreeSideCardRuntime } from '../MasterNodeTreeBrowseSurface.types'
import { masterNodeTreePartCollaborationKeyPrefix, viewerIssueListKeyPrefix } from '../lib/revision-collaboration-query'
import { masterNodeTreeProjectSummariesKeyPrefix } from '../lib/revision-summary-query'
import { masterNodeTreePartActivityKeyPrefix } from '../side-card/lib/activity'
import { issuePin } from '../side-card/lib/issue-mark'
import { isDrawingPinGeometry, type MasterNodeTreePinGeometry } from '../side-card/issue-collaboration'
import type { MasterNodeTreePinSource } from '../snapshot-collaboration/lib/pin-source'
import type {
  MasterNodeTreeIssueFeaturePort,
  MasterNodeTreePinAsk,
  MasterNodeTreeViewerRepinSource,
} from '../snapshot-collaboration/types'

/** What the pin door needs from the surface: the commands, and the viewer's placement. */
export interface WorkspacePinsPort {
  feature?: MasterNodeTreeIssueFeaturePort
  place?: NonNullable<MasterNodeTreeSideCardRuntime['onPlaceIssuePin']>
}

function isStale(error: unknown): boolean {
  return error instanceof CollaborationRuntimeError && error.code === 'thread_stale'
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

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function validRepinGeometry(
  geometry: MasterNodeTreePinGeometry,
  mode: '2d' | '3d',
): boolean {
  const validOffset = geometry.labelOffset === undefined
    || finite(geometry.labelOffset.x) && finite(geometry.labelOffset.y)
  if (!geometry.fileVersionId || !validOffset) return false
  if (mode === '2d') return isDrawingPinGeometry(geometry)
    && Number.isInteger(geometry.page) && geometry.page > 0
    && finite(geometry.xPercent) && geometry.xPercent >= 0 && geometry.xPercent <= 100
    && finite(geometry.yPercent) && geometry.yPercent >= 0 && geometry.yPercent <= 100
  if (isDrawingPinGeometry(geometry)) return false
  const validVector = (value: { x: number; y: number; z: number }, nonzero = false) => (
    finite(value.x) && finite(value.y) && finite(value.z)
    && (!nonzero || value.x !== 0 || value.y !== 0 || value.z !== 0)
  )
  return validVector(geometry.position) && validVector(geometry.normal, true)
    && (!geometry.cameraState || (
      validVector(geometry.cameraState.position)
      && validVector(geometry.cameraState.target)
      && (!geometry.cameraState.up || validVector(geometry.cameraState.up, true))
      // The lab's camera leaves `zoom` null when it has none (2.56); the wire leaves it out (5.21b, pinCameraWire).
      && (geometry.cameraState.zoom == null
        || finite(geometry.cameraState.zoom) && geometry.cameraState.zoom > 0)
    ))
}

function hasNoCanonicalPin(issue: Awaited<ReturnType<NonNullable<MasterNodeTreeIssueFeaturePort['readIssue']>>>): boolean {
  return issue.pinned_file_version_id == null && issue.pin_target == null && issue.pin_severity == null
    && !(issue.annotations ?? []).some((annotation) => annotation.shape === 'pin_3d'
      || (annotation.shape === 'pin' && annotation.severity != null))
}

function repinIssueMatchesSource(
  issue: Awaited<ReturnType<NonNullable<MasterNodeTreeIssueFeaturePort['readIssue']>>>,
  source: MasterNodeTreeViewerRepinSource,
): boolean {
  return issue.id === source.issueId && issue.project_id === source.projectId
    && issue.part_id === source.partId && issue.release_node_id === source.releaseNodeId
}

function repinAnswerMatches(
  issue: Awaited<ReturnType<NonNullable<MasterNodeTreeIssueFeaturePort['readIssue']>>>,
  source: MasterNodeTreeViewerRepinSource,
  geometry: MasterNodeTreePinGeometry,
  severity: IssuePinSeverityWire,
): boolean {
  const drawing = 'page' in geometry
  if (!repinIssueMatchesSource(issue, source)
    || issue.pinned_file_version_id !== geometry.fileVersionId
    || issue.pin_target !== (drawing ? 'drawing' : 'model')
    || issue.pin_severity !== severity || issue.severity !== severity) return false
  return (issue.annotations ?? []).some((annotation) => {
    if (annotation.file_version_id !== geometry.fileVersionId || annotation.severity !== severity) return false
    if (drawing) return annotation.shape === 'pin'
      && annotation.page_number === geometry.page
      && annotation.x_percent === geometry.xPercent
      && annotation.y_percent === geometry.yPercent
    const saved = annotation.geometry
    const matchesVector = (value: unknown, expected: { x: number; y: number; z: number }) => {
      if (!value || typeof value !== 'object') return false
      const vector = value as Record<string, unknown>
      return vector.x === expected.x && vector.y === expected.y && vector.z === expected.z
    }
    return annotation.shape === 'pin_3d' && Boolean(saved
      && matchesVector(saved.position, geometry.position)
      && matchesVector(saved.normal, geometry.normal))
  })
}

/**
 * A pin's own read of an Issue wants the version and the severity, not the
 * comments: the smallest page the server takes (it refuses 0).
 */
function pinRead(issueId: string): { issueId: string; messageLimit: number; attachmentLimit: number } {
  return { issueId, messageLimit: 1, attachmentLimit: 1 }
}

/**
 * The pin door (21-issues-tasks F9, R126, R168, R169, R212): `placePin`
 * opens the viewer on the node's model and, once the pin is down, asks
 * Critical · Major · Minor and a title, then makes a Finding with its pin;
 * with an issue it moves that issue's one pin, replacing it with no confirm.
 * `removePin` frees it. A moved or removed pin carries the issue's version;
 * a stale refusal reads it again, so the same button retries with the one
 * the server holds. A command whose answer was lost goes again as itself.
 */
export function useWorkspacePins(projectId: string | null, pins: WorkspacePinsPort | undefined) {
  const queryClient = useQueryClient()
  const feature = pins?.feature
  const place = pins?.place
  const activeViewerSource = useRef<{ source: MasterNodeTreePinSource; repin: MasterNodeTreeViewerRepinSource } | null>(null)

  // The side card's issues, the card's severity counts, the Activity, and the
  // pins the viewer draws (the layer the placement just changed).
  const settle = useCallback(async (partId: string | null) => {
    if (!projectId) return
    await Promise.all([
      masterNodeTreeProjectSummariesKeyPrefix(projectId),
      ['annotations'],
      ...(partId ? [
        masterNodeTreePartCollaborationKeyPrefix(projectId, partId),
        viewerIssueListKeyPrefix(projectId, partId),
        masterNodeTreePartActivityKeyPrefix(projectId, partId),
      ] : []),
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })))
  }, [projectId, queryClient])

  const placePin = useCallback(async ({ issueId, source, viewOnly = false }: {
    issueId?: string
    source: MasterNodeTreePinSource
    viewOnly?: boolean
  }) => {
    if (!projectId || !feature || !place) return
    const readIssue = feature.readIssue
    if (issueId && !readIssue) return
    // A moved pin starts from the issue's severity; a read that fails here
    // is read again when the pin is placed, where its refusal is said.
    const issue = issueId && readIssue ? await readIssue(pinRead(issueId)).catch(() => null) : null
    const pin = issue ? issuePin(issue) : null
    // A pinned issue opens the view its pin sits on (R325); everything else
    // opens what the node shows, the model when both are there (R326).
    const opened = pin && pin.target === 'drawing' && source.alternate?.mode === '2d'
      ? { target: source.alternate, alternate: source.target }
      : { target: source.target, alternate: source.alternate }
    if (issueId && pin && viewOnly) {
      const repin: MasterNodeTreeViewerRepinSource = {
        issueId,
        actorId: feature.identity.ownerKey,
        organizationId: feature.identity.organizationId,
        projectId,
        partId: source.partId,
        releaseNodeId: source.target.nodeId,
        checkinId: source.target.checkinId,
        revisionNumber: source.revisionNumber,
        draftId: source.draftId,
        choices: source.choices,
      }
      activeViewerSource.current = { source, repin }
      await place({
        target: opened.target,
        alternate: opened.alternate,
        fileVersionId: opened.target.fileVersionId,
        initialGeometry: null,
        focusIssueId: issueId,
        repinSource: repin,
        viewOnly: true,
        pinSource: source,
      })
      return
    }
    if (!issueId) {
      await place({
        target: opened.target,
        alternate: opened.alternate,
        fileVersionId: opened.target.fileVersionId,
        initialGeometry: null,
        publication: { kind: 'new', issueId: null, choices: source.choices },
        pinSource: source,
      })
      return
    }
    let version = issue?.updated_at ?? null
    let attempt: { key: string; operationId: string } | null = null
    // A pin on the shown draft's own file names the draft (R212).
    const draftFor = (fileVersionId: string) => (
      [source.target, source.alternate].some((view) => view?.draftOwn && view.fileVersionId === fileVersionId)
        ? source.draftId
        : null
    )
    // An Issue with no pin yet arms the viewer's own placement, its title and
    // severity on the banner, as the viewer's re-pin does (PIN-02); the ask
    // below still commits it, and its form starts from that severity. A moved
    // pin, or an Issue whose read failed or that has no severity to show,
    // keeps the older placement.
    const existing = issue && !pin && !viewOnly && issue.severity
      ? {
          kind: 'existing' as const, issueId, choices: source.choices,
          title: issue.title, severity: issue.severity,
        }
      : null
    const ask: MasterNodeTreePinAsk = {
      title: !issueId,
      severity: existing?.severity ?? pin?.severity ?? null,
      commit: async ({ geometry, severity, title, body }) => {
        if (issueId && readIssue && version === null) version = (await readIssue(pinRead(issueId))).updated_at
        const key = JSON.stringify([geometry, severity, title, body, version])
        if (attempt?.key !== key) attempt = { key, operationId: crypto.randomUUID() }
        const draftId = draftFor(geometry.fileVersionId)
        try {
          if (issueId) {
            await feature.putPin({
              projectId,
              issueId,
              geometry,
              severity,
              draftId,
              expectedVersion: version,
              operationId: attempt.operationId,
            })
          }
          // The counts, the region and the Activity move on the answer, not
          // on the viewer closing: a placement the person leaves mid-flight
          // still refreshes what it changed.
          await settle(source.partId)
        } catch (error) {
          if (issueId && readIssue && isStale(error)) {
            version = await readIssue(pinRead(issueId)).then((fresh) => fresh.updated_at, () => version)
          }
          throw error
        }
      },
    }
    await place({
      target: opened.target,
      alternate: opened.alternate,
      fileVersionId: opened.target.fileVersionId,
      initialGeometry: null,
      ask,
      ...(issueId ? { focusIssueId: issueId } : {}),
      ...(existing ? { publication: existing } : {}),
      pinSource: source,
    })
  }, [feature, place, projectId, settle])

  const repinIssue = useCallback(async ({ issueId, isCurrent }: {
    issueId: string
    isCurrent: () => boolean
  }): Promise<boolean> => {
    const retained = activeViewerSource.current
    if (!projectId || !feature?.readIssue || !feature.putPin || !place || !retained
      || retained.repin.issueId !== issueId || retained.repin.projectId !== projectId
      || retained.repin.actorId !== feature.identity.ownerKey
      || retained.repin.organizationId !== feature.identity.organizationId
      || !retained.repin.choices.some((choice) => choice.enabled)
      || !isCurrent()) return false
    const fresh = await feature.readIssue(pinRead(issueId))
    if (!isCurrent() || activeViewerSource.current !== retained
      || !repinIssueMatchesSource(fresh, retained.repin) || !hasNoCanonicalPin(fresh)
      || fresh.archived_at || fresh.status === 'closed' || fresh.status === 'resolved'
      || !fresh.severity) return false

    type RepinCommand = {
      operationId: string
      expectedVersion: string
      geometry: MasterNodeTreePinGeometry
      severity: IssuePinSeverityWire
      draftId: string | null
      unresolved: boolean
    }
    let command: RepinCommand | null = null
    const ask: MasterNodeTreePinAsk = {
      title: false,
      severity: fresh.severity,
      commit: async ({ geometry }) => {
        if (!isCurrent() || activeViewerSource.current !== retained) {
          throw new DOMException('The pin context changed.', 'AbortError')
        }
        const choice = retained.source.choices.find((candidate) => (
          candidate.enabled && candidate.target.fileVersionId === geometry.fileVersionId
        ))
        if (!choice || !validRepinGeometry(geometry, choice.target.mode)) {
          throw Object.assign(new Error('This file is unavailable for pin placement.'), {
            certainty: 'definite' as const,
          })
        }
        try {
          if (!command || !command.unresolved) {
            const authoritative = await feature.readIssue!(pinRead(issueId))
            if (!isCurrent() || activeViewerSource.current !== retained) {
              throw new DOMException('The pin context changed.', 'AbortError')
            }
            if (!repinIssueMatchesSource(authoritative, retained.repin) || !hasNoCanonicalPin(authoritative)
              || authoritative.archived_at || authoritative.status === 'closed'
              || authoritative.status === 'resolved' || !authoritative.severity) {
              throw Object.assign(new Error('This issue can no longer be pinned.'), { certainty: 'definite' as const })
            }
            command = {
              operationId: crypto.randomUUID(),
              expectedVersion: authoritative.updated_at,
              geometry,
              severity: authoritative.severity,
              draftId: choice.target.draftOwn ? retained.source.draftId : null,
              unresolved: false,
            }
          }
          const sending = command
          if (!isCurrent() || activeViewerSource.current !== retained) {
            throw new DOMException('The pin context changed.', 'AbortError')
          }
          const answer = await feature.putPin!({
            projectId,
            issueId,
            geometry: sending.geometry,
            severity: sending.severity,
            draftId: sending.draftId,
            expectedVersion: sending.expectedVersion,
            operationId: sending.operationId,
          })
          if (!repinAnswerMatches(answer, retained.repin, sending.geometry, sending.severity)) {
            throw Object.assign(new Error('The placed pin response did not match this issue and file.'), {
              certainty: 'uncertain' as const,
            })
          }
          command = null
          if (!isCurrent() || activeViewerSource.current !== retained) {
            throw new DOMException('The pin context changed after the saved answer.', 'AbortError')
          }
          void settle(retained.source.partId).catch(() => {})
          return answer
        } catch (error) {
          if (command && (command.unresolved || uncertain(error))) command = { ...command, unresolved: true }
          else command = null
          throw error
        }
      },
    }
    await place({
      target: retained.source.target,
      alternate: retained.source.alternate,
      fileVersionId: retained.source.target.fileVersionId,
      initialGeometry: null,
      ask,
      focusIssueId: issueId,
      publication: {
        kind: 'existing', issueId, choices: retained.source.choices,
        title: fresh.title, severity: fresh.severity,
      },
      pinSource: retained.source,
    })
    return isCurrent() && activeViewerSource.current === retained
  }, [feature, place, projectId, settle])

  const clearViewerPinSource = useCallback(() => { activeViewerSource.current = null }, [])

  // A removal keeps one command identity while its input is the same, as a
  // placement does: a press after a lost answer replays rather than asking the
  // server to remove a pin that is already gone.
  const removal = useRef<{ key: string; operationId: string } | null>(null)
  const removePin = useCallback(async (issueId: string) => {
    if (!projectId || !feature?.readIssue) return
    const issue = await feature.readIssue(pinRead(issueId))
    const key = JSON.stringify([issueId, issue.updated_at])
    if (removal.current?.key !== key) removal.current = { key, operationId: crypto.randomUUID() }
    await feature.deletePin({
      projectId,
      issueId,
      expectedVersion: issue.updated_at,
      operationId: removal.current.operationId,
    })
    await settle(issue.part_id ?? null)
  }, [feature, projectId, settle])

  return { placePin, removePin, repinIssue, clearViewerPinSource }
}
