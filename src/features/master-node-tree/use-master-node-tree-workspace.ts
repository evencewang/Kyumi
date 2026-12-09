import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ageWord } from '@/lib/format-time'

import {
  displayProjectIdentity,
  occurrenceRows,
  parseOccurrencePath,
  type CollaborationProjectionWire,
  type ExactRevisionCollaborationInput,
} from '@/features/_shared'

import type {
  MasterNodeTreeBrowseSurfaceProps,
  MasterNodeTreeRootRevisionOption,
  MasterNodeTreeRootRevisionView,
} from './MasterNodeTreeBrowseSurface.types'
import type { MasterNodeTreeSnapshotCollaborationPort } from './snapshot-collaboration'
import { masterNodeTreeRouteContextFromLocation } from './side-card'
import type {
  MasterNodeTreePartAggregate,
  MasterNodeTreeResolvedRevision,
  MasterNodeTreeRevisionRoute,
} from './side-card'
import type { MasterNodeTreeInput, MasterNodeTreeSelection } from './types'
import { masterNodeTreeNodeKind } from './lib/projection'
import { sharedNodeSelection } from './lib/shared-node-scope'
import { useMasterNodeTreeSnapshotBrowse } from './use-master-node-tree-snapshot-browse'
import {
  embedMasterNodeTreeSnapshot,
  sharedSnapshotOccurrencePath,
  masterNodeTreeOccurrenceAnchor,
  resolveMasterNodeTreeOccurrenceAnchor,
} from './lib/snapshot-projection'

type ReadyRevision = Extract<MasterNodeTreeResolvedRevision, { status: 'ready' }>
type ResolvedSnapshot = Omit<ReadyRevision, 'isCurrent'>
  | Extract<MasterNodeTreeResolvedRevision, { status: 'unavailable' }>

interface WorkspacePartAggregate extends MasterNodeTreePartAggregate {
  currentRelease?: { promotedCheckinId: string | null } | null
}

interface AggregateRead<T> {
  part: T | null
  status: 'pending' | 'success' | 'error'
  error: Error | null
  refetch?: () => unknown
}

interface ProjectRead {
  data?: {
    name?: string | null
    org_id?: string | null
    current_user_permissions?: string[]
  } | null
  status: 'pending' | 'success' | 'error'
  error: unknown
  refetch: () => unknown
}

interface StructureRead {
  productStructure: MasterNodeTreeInput | null
  projectionError: unknown
  status: 'pending' | 'success' | 'error'
  error: unknown
  refetch: () => unknown
}

interface WorkspaceLocation {
  kind: string
  partId?: string
  nodeId?: string
  checkinId?: string
  selectedPartId?: string
  selectedOccurrence?: string
  occurrenceOrigin?: string
}

interface WorkspaceTransitionOptions {
  replace?: boolean
  skipConfirmation?: boolean
}

type MasterNodeTreeNavigationTarget =
  | {
      kind: 'parts'
      selectedPartId?: string
      selectedOccurrence?: string
    }
  | {
      kind: 'node'
      partId: string
      nodeId: string
      occurrenceOrigin?: string
    }
  | {
      kind: 'snapshot'
      partId: string
      nodeId: string
      checkinId: string
      occurrenceOrigin?: string
    }

interface FileVersionHistoryPort {
  open: NonNullable<MasterNodeTreeBrowseSurfaceProps['sideCard']>['onOpenFileHistory']
  dialog: ReactNode
}

export interface UseMasterNodeTreeWorkspaceInput<TPart extends WorkspacePartAggregate> {
  projectId?: string
  userId?: string
  projectRead: ProjectRead
  structureRead: StructureRead
  navigation: {
    definitionSelectionPartId?: string | null
    location: WorkspaceLocation
    open: (
      location: MasterNodeTreeNavigationTarget,
      options?: WorkspaceTransitionOptions,
    ) => boolean | Promise<boolean>
  }
  usePartRead: (partId: string | undefined, options: { active: boolean }) => AggregateRead<TPart>
  readPart?: (partId: string, signal?: AbortSignal) => Promise<TPart>
  resolveSnapshot: (
    part: TPart,
    nodeId: string,
    preferredCheckinId?: string | null,
  ) => ResolvedSnapshot
  readExactRevisionCollaboration: (
    input: ExactRevisionCollaborationInput,
  ) => Promise<CollaborationProjectionWire>
  fileVersionHistory: FileVersionHistoryPort
  registerBeforeLeave?: NonNullable<MasterNodeTreeBrowseSurfaceProps['sideCard']>['registerBeforeLeave']
  snapshotCollaboration?: MasterNodeTreeSnapshotCollaborationPort
}

export interface MasterNodeTreeWorkspaceController {
  surfaceProps: MasterNodeTreeBrowseSurfaceProps
  dialog: ReactNode
}

function rootRevisionLabel(value: string | number | null | undefined): string {
  const text = value == null ? '' : String(value).trim()
  if (!text) return 'No revision'
  return /^rev(?:ision)?\b/i.test(text) ? text.replace(/^revision\b/i, 'Rev') : `Rev ${text}`
}

/** The card's release meta, in the rebuild's one date word (R341). */
function shortReleaseDate(value: string | null): string | null {
  if (!value) return null
  return ageWord(value) || null
}

export function useMasterNodeTreeWorkspace<TPart extends WorkspacePartAggregate>({
  projectId,
  userId,
  projectRead,
  structureRead,
  navigation,
  usePartRead,
  readPart,
  resolveSnapshot,
  readExactRevisionCollaboration,
  fileVersionHistory,
  registerBeforeLeave,
  snapshotCollaboration,
}: UseMasterNodeTreeWorkspaceInput<TPart>): MasterNodeTreeWorkspaceController {
  const routeContext = masterNodeTreeRouteContextFromLocation(navigation.location)
  const liveStructure = structureRead.productStructure
  const scopedSelection = sharedNodeSelection(liveStructure, routeContext.selection)
  const selection = scopedSelection.partId
    && !scopedSelection.occurrencePath
    && navigation.definitionSelectionPartId === scopedSelection.partId
    ? { ...scopedSelection, definitionSelectionIntent: true as const }
    : scopedSelection
  const [revisionScopeState, setRevisionScopeState] = useState<{
    projectId: string | undefined
    scope: MasterNodeTreeRootRevisionView['scope']
  }>(() => ({ projectId, scope: null }))
  const revisionScope = revisionScopeState.projectId === projectId
    ? revisionScopeState.scope : null
  const revisionScopeKey = JSON.stringify(revisionScope)
  const revisionScopeKeyRef = useRef(revisionScopeKey)
  revisionScopeKeyRef.current = revisionScopeKey
  const revisionChoiceEpoch = useRef(0)
  const scopeRequestEpoch = useRef(0)
  const pendingRailRevision = useRef<{ partId: string; nodeId: string } | null>(null)
  const latestRailAddress = useRef<MasterNodeTreeNavigationTarget | null>(null)
  const [ignoredRailAddress, setIgnoredRailAddress] = useState<{
    partId: string
    nodeId: string
  } | null>(null)
  const [reconciledRailAddress, setReconciledRailAddress] = useState(false)
  useEffect(() => {
    if (!ignoredRailAddress || !reconciledRailAddress) return
    if (selection.partId === ignoredRailAddress.partId
      && routeContext.revision.kind !== 'current'
      && routeContext.revision.nodeId === ignoredRailAddress.nodeId) return
    setIgnoredRailAddress(null)
    setReconciledRailAddress(false)
  }, [ignoredRailAddress, reconciledRailAddress, routeContext.revision, selection.partId])
  if (revisionScopeState.projectId !== projectId) {
    revisionChoiceEpoch.current += 1
    scopeRequestEpoch.current += 1
    pendingRailRevision.current = null
    latestRailAddress.current = null
    setRevisionScopeState({ projectId, scope: null })
    setIgnoredRailAddress(null)
    setReconciledRailAddress(false)
  }
  const addressPartRead = usePartRead(selection.partId ?? undefined, {
    active: Boolean(selection.partId),
  })
  const rootPartId = liveStructure?.rootPartId
  const revisionPartId = revisionScope?.partId ?? rootPartId
  const revisionPartRead = usePartRead(revisionPartId, { active: Boolean(revisionPartId) })
  const revisionPart = revisionPartRead.part?.id === revisionPartId ? revisionPartRead.part : null
  const revisionReadStatus = revisionPartRead.status === 'success'
    && revisionPartRead.part && !revisionPart
    ? 'pending' : revisionPartRead.status
  const currentOccurrences = useMemo(() => structureRead.productStructure
    ? occurrenceRows(structureRead.productStructure)
    : null, [structureRead.productStructure])
  const currentWhereUsedStatus = structureRead.status === 'pending'
    ? 'pending'
    : structureRead.status === 'success' && !structureRead.projectionError
      && currentOccurrences && 'rows' in currentOccurrences
      ? 'ready'
      : 'unavailable'
  const currentRows = useMemo(() => currentWhereUsedStatus === 'ready'
    && currentOccurrences && 'rows' in currentOccurrences ? currentOccurrences.rows : [],
  [currentOccurrences, currentWhereUsedStatus])
  const snapshotBrowse = useMasterNodeTreeSnapshotBrowse({
    projectId,
    part: addressPartRead.part,
    revision: routeContext.revision,
    occurrenceOrigin: currentRows.some((row) => row.partId === selection.partId
      && row.key === selection.occurrencePath) ? selection.occurrencePath ?? undefined : undefined,
    ignoredAddress: ignoredRailAddress,
    readPart,
    open: navigation.open,
  })
  const status = projectRead.status === 'pending' || structureRead.status === 'pending'
    ? 'pending'
    : projectRead.status === 'error'
      || structureRead.status === 'error'
      || structureRead.projectionError
      ? 'error'
      : 'success'
  const error = projectRead.error instanceof Error
    ? projectRead.error
    : structureRead.projectionError
      ? new Error('Product Structure could not be displayed. Try again.')
      : structureRead.error instanceof Error
        ? structureRead.error
        : null
  const awaitingExactPart = routeContext.revision.kind !== 'current'
    && !addressPartRead.part && addressPartRead.status !== 'success'
  const addressedDefinition = liveStructure?.definitions.find(
    (definition) => definition.partId === selection.partId,
  )
  const inspectionRoot = snapshotBrowse.root ?? (awaitingExactPart
    && addressedDefinition?.kind === 'assembly' && routeContext.revision.kind !== 'current' ? {
      partId: addressedDefinition.partId,
      releaseNodeId: routeContext.revision.nodeId,
      label: addressedDefinition.name,
  } : null)
  const savedStructure = snapshotBrowse.structure
  const displayedStructure = useMemo(() => liveStructure && savedStructure
    ? embedMasterNodeTreeSnapshot(liveStructure, savedStructure)
    : liveStructure, [liveStructure, savedStructure])
  const browseRead: Pick<MasterNodeTreeBrowseSurfaceProps, 'status' | 'structure' | 'error'> = {
    status, structure: displayedStructure, error,
  }
  const savedSelectionPath = snapshotBrowse.selection
    && snapshotBrowse.selectionAnchor?.occurrenceAnchor
    && snapshotBrowse.selection.partId === snapshotBrowse.selectionAnchor.partId
    && displayedStructure
    ? resolveMasterNodeTreeOccurrenceAnchor(
        displayedStructure,
        snapshotBrowse.selectionAnchor.occurrenceAnchor,
      )
    : null
  const browseSelection = snapshotBrowse.selection
    ? {
        ...snapshotBrowse.selection,
        ...(savedSelectionPath ? { occurrencePath: savedSelectionPath } : {}),
      }
    : selection
  // A release the rev drop-down picked, viewed where the node is (principle 7).
  // Like a pin it belongs to the place (principle 8): it holds while that
  // place stays selected.
  const [viewedRevision, setViewedRevision] = useState<{
    partId: string
    occurrencePath: string | null
    nodeId: string
  } | null>(null)
  const viewedHere = !!viewedRevision && viewedRevision.partId === browseSelection.partId
    && viewedRevision.occurrencePath === (browseSelection.occurrencePath ?? null)
  if (viewedRevision && !viewedHere) setViewedRevision(null)
  const viewedRoute: MasterNodeTreeRevisionRoute | null = viewedRevision && viewedHere
    ? { kind: 'node', nodeId: viewedRevision.nodeId }
    : null
  // A release the drop-down picked before the part read holds it (someone
  // released a moment ago): the pick waits at its place, the part is read
  // once more, and the pick is applied when the release arrives; nothing is
  // shown ahead of it.
  const [pendingView, setPendingView] = useState<{
    partId: string
    occurrencePath: string | null
    nodeId: string
  } | null>(null)
  if (pendingView && (pendingView.partId !== browseSelection.partId
    || pendingView.occurrencePath !== (browseSelection.occurrencePath ?? null))) setPendingView(null)
  const partRead = usePartRead(browseSelection.partId ?? undefined, {
    active: Boolean(browseSelection.partId),
  })
  const selectedDefinition = displayedStructure?.definitions.find(
    (definition) => definition.partId === browseSelection.partId,
  )
  const revisionForPart = (partId: string): MasterNodeTreeRevisionRoute | null =>
    snapshotBrowse.pinnedRevision(partId) ?? (inspectionRoot?.partId === partId
      ? { kind: 'node', nodeId: inspectionRoot.releaseNodeId } : null)
  // A pinned place is the node viewed at that revision (R251): opened, it
  // selects its pin through the side card's revision route while the address
  // stays the place, so an assembly opens no saved structure. A pin on the
  // latest reads as the latest.
  const browsingSavedStructure = !!snapshotBrowse.root
  const placeRevision = useCallback((
    partId: string,
    occurrencePath: string | null,
  ): { kind: 'node'; nodeId: string } | null => {
    if (!occurrencePath || !liveStructure || browsingSavedStructure) return null
    const usageId = parseOccurrencePath(occurrencePath)?.at(-1)
    const usage = liveStructure.usages.find((candidate) => candidate.usageId === usageId)
    const pinned = usage?.childPartId === partId ? usage.pinnedReleaseNodeId : null
    const latest = liveStructure.definitions.find((definition) => definition.partId === partId)?.currentReleaseId
    return pinned && pinned !== latest ? { kind: 'node', nodeId: pinned } : null
  }, [browsingSavedStructure, liveStructure])
  // The place whose latest the person picked over its pin, until they leave it.
  const [latestPlace, setLatestPlace] = useState<string | null>(null)
  if (latestPlace !== null && latestPlace !== browseSelection.occurrencePath) setLatestPlace(null)
  const selectedPlaceRevision = routeContext.revision.kind === 'current'
    && browseSelection.occurrencePath !== latestPlace
    ? placeRevision(browseSelection.partId ?? '', browseSelection.occurrencePath)
    : null
  const selectedSnapshotReadOnly = !!inspectionRoot
  const revisionlessRoot = routeContext.revision.kind === 'current'
    && browseSelection.partId === liveStructure?.rootPartId
    && selectedDefinition?.kind === 'assembly'
    && selectedDefinition.currentReleaseId === null
    && selectedDefinition.revisionNumber === null
    && partRead.status === 'success'
    && partRead.part?.id === selectedDefinition.partId
    && partRead.part.kind === 'assembly'
    && partRead.part.currentReleaseId === null
    && partRead.part.nodes.length === 0

  const revisionDefinition = liveStructure?.definitions.find(
    (definition) => definition.partId === revisionPartId,
  )
  const revisionCurrentNode = revisionPart?.nodes.find(
    (node) => node.kind === 'release' && node.id === revisionPart.currentReleaseId,
  )
  const currentRevisionLabel = rootRevisionLabel(
    revisionDefinition?.revisionNumber
      ?? revisionCurrentNode?.revisionNumber
      ?? revisionCurrentNode?.label,
  )
  const revisionOptions = useMemo<MasterNodeTreeRootRevisionOption[]>(() => {
    const releases = revisionPart?.nodes
      .flatMap((node) => {
        if (node.kind !== 'release') return []
        const value = node.revisionNumber ?? node.label?.trim()
        if (value == null || value === '') return []
        return [{
          id: `saved:${node.id}`,
          label: rootRevisionLabel(value),
          metadata: shortReleaseDate(node.releasedAt),
          route: { kind: 'node' as const, nodeId: node.id },
          releasedAt: node.releasedAt ?? node.createdAt,
          revisionNumber: node.revisionNumber,
        }]
      }) ?? []
    releases.sort((left, right) => (
      right.releasedAt.localeCompare(left.releasedAt)
      || (right.revisionNumber ?? -1) - (left.revisionNumber ?? -1)
      || right.id.localeCompare(left.id)
    ))
    return [{
      id: 'current',
      label: currentRevisionLabel,
      metadata: 'current',
      route: { kind: 'current' },
    }, ...releases.map((option) => ({
      id: option.id,
      label: option.label,
      metadata: option.metadata,
      route: option.route,
    }))]
  }, [currentRevisionLabel, revisionPart])
  const activeSnapshotRoot = snapshotBrowse.root
  const activeRevisionId = activeSnapshotRoot && activeSnapshotRoot.partId === revisionPartId
    ? `saved:${activeSnapshotRoot.releaseNodeId}`
    : 'current'
  const activeRevisionLabel = revisionOptions.find(
    (option) => option.id === activeRevisionId,
  )?.label ?? currentRevisionLabel
  const onRevisionScopeRequest = useCallback(async (scope: MasterNodeTreeRootRevisionView['scope']) => {
    const requestEpoch = ++scopeRequestEpoch.current
    if (!snapshotBrowse.root) return true
    const occurrencePath = scope?.occurrenceAnchor && liveStructure
      ? resolveMasterNodeTreeOccurrenceAnchor(liveStructure, scope.occurrenceAnchor)
      : null
    if (scope && !occurrencePath) return false
    const allowed = await navigation.open({
      kind: 'parts',
      ...(scope ? { selectedPartId: scope.partId, selectedOccurrence: occurrencePath! } : {}),
    }, { replace: false })
    if (!allowed) return false
    if (requestEpoch !== scopeRequestEpoch.current) {
      const latest = latestRailAddress.current
      if (latest) await navigation.open(latest, { replace: true, skipConfirmation: true })
      return false
    }
    revisionChoiceEpoch.current += 1
    snapshotBrowse.clear()
    return true
  }, [liveStructure, navigation, snapshotBrowse])
  const onRevisionScopeChange = useCallback((scope: MasterNodeTreeRootRevisionView['scope']) => {
    const nextKey = JSON.stringify(scope)
    if (nextKey === revisionScopeKeyRef.current) return
    revisionScopeKeyRef.current = nextKey
    revisionChoiceEpoch.current += 1
    if (pendingRailRevision.current) {
      setIgnoredRailAddress(pendingRailRevision.current)
      setReconciledRailAddress(false)
    }
    const occurrencePath = scope?.occurrenceAnchor && liveStructure
      ? resolveMasterNodeTreeOccurrenceAnchor(liveStructure, scope.occurrenceAnchor)
      : null
    latestRailAddress.current = {
      kind: 'parts',
      ...(scope && occurrencePath ? {
        selectedPartId: scope.partId,
        selectedOccurrence: occurrencePath,
      } : {}),
    }
    setRevisionScopeState({ projectId, scope })
    if (snapshotBrowse.root) snapshotBrowse.clear()
  }, [liveStructure, projectId, snapshotBrowse])
  const onRootRevisionSelect = useCallback(async (
    next: MasterNodeTreeRevisionRoute,
    view: MasterNodeTreeRootRevisionView,
  ) => {
    const targetPartId = view.scope?.partId ?? rootPartId
    const targetPart = revisionPart
    if (!targetPart || targetPart.id !== targetPartId || !liveStructure) return false
    const scopeKey = JSON.stringify(view.scope)
    if (scopeKey !== revisionScopeKeyRef.current) return false
    const choiceEpoch = ++revisionChoiceEpoch.current
    const reconcileStaleAddress = async (allowed: boolean) => {
      if (!allowed) {
        setIgnoredRailAddress(null)
        setReconciledRailAddress(false)
        return false
      }
      const latest = latestRailAddress.current
      const latestIsStaleTarget = next.kind === 'node' && latest?.kind === 'node'
        && latest.partId === targetPartId && latest.nodeId === next.nodeId
      if (next.kind === 'node' && !latestIsStaleTarget) {
        setIgnoredRailAddress({ partId: targetPartId, nodeId: next.nodeId })
        setReconciledRailAddress(false)
      }
      if (latest) {
        const restored = await navigation.open(latest, {
          replace: true,
          skipConfirmation: true,
        })
        if (restored) setReconciledRailAddress(true)
      }
      return false
    }
    if (next.kind === 'node') {
      pendingRailRevision.current = { partId: targetPartId, nodeId: next.nodeId }
      setIgnoredRailAddress(null)
      setReconciledRailAddress(false)
    }
    if (next.kind === 'current') {
      const requested = view.selection
      const partExists = requested && liveStructure.definitions.some(
        (definition) => definition.partId === requested.partId,
      )
      const occurrencePath = requested?.occurrenceAnchor
        ? resolveMasterNodeTreeOccurrenceAnchor(liveStructure, requested.occurrenceAnchor)
        : null
      const preserveSelection = !!partExists
        && (!requested?.occurrenceAnchor || !!occurrencePath)
      const fallbackScopePath = view.scope?.occurrenceAnchor
        ? resolveMasterNodeTreeOccurrenceAnchor(liveStructure, view.scope.occurrenceAnchor)
        : null
      const currentTarget: MasterNodeTreeNavigationTarget = {
        kind: 'parts',
        ...(preserveSelection ? { selectedPartId: requested!.partId }
          : fallbackScopePath && view.scope ? { selectedPartId: view.scope.partId } : {}),
        ...(occurrencePath ? { selectedOccurrence: occurrencePath }
          : fallbackScopePath && view.scope ? { selectedOccurrence: fallbackScopePath } : {}),
      }
      const allowed = await navigation.open(currentTarget, { replace: false })
      if (choiceEpoch !== revisionChoiceEpoch.current) return reconcileStaleAddress(allowed)
      if (!allowed) return false
      latestRailAddress.current = currentTarget
      snapshotBrowse.clear()
      return true
    }
    if (next.kind !== 'node') return false
    const savedTarget: MasterNodeTreeNavigationTarget = {
      kind: 'node',
      partId: targetPartId,
      nodeId: next.nodeId,
      ...(view.scope?.occurrenceAnchor ? {
        occurrenceOrigin: resolveMasterNodeTreeOccurrenceAnchor(
          liveStructure, view.scope.occurrenceAnchor,
        ) ?? undefined,
      } : {}),
    }
    const allowed = await navigation.open(savedTarget, { replace: false })
    if (pendingRailRevision.current?.partId === targetPartId
      && pendingRailRevision.current.nodeId === next.nodeId) pendingRailRevision.current = null
    if (choiceEpoch !== revisionChoiceEpoch.current) return reconcileStaleAddress(allowed)
    if (!allowed) return false
    latestRailAddress.current = savedTarget
    const selectionInsideScope = !!view.selection
      && (!view.scope?.occurrenceAnchor || !view.selection.occurrenceAnchor || JSON.stringify(
        view.selection.occurrenceAnchor.slice(0, view.scope.occurrenceAnchor.length),
      ) === JSON.stringify(view.scope.occurrenceAnchor))
    const relativeSelectionAnchor = selectionInsideScope && view.selection?.occurrenceAnchor
      && view.scope?.occurrenceAnchor
      ? view.selection.occurrenceAnchor.slice(view.scope.occurrenceAnchor.length)
      : view.selection?.occurrenceAnchor ?? null
    snapshotBrowse.selectRootRevision(targetPart, next, view.selection && selectionInsideScope ? {
      partId: view.selection.partId,
      occurrenceAnchor: relativeSelectionAnchor,
      displayOccurrenceAnchor: view.selection.occurrenceAnchor,
    } : null)
    return true
  }, [liveStructure, navigation, revisionPart, rootPartId, snapshotBrowse])

  const onSelectionChange = useCallback((next: MasterNodeTreeSelection) => {
    // The canvas can discover a unique live occurrence before the exact Part
    // read finishes. Do not turn that additive selection into a working route.
    if (awaitingExactPart && next.partId === selection.partId) return
    if (next.partId) {
      const displayAnchor = displayedStructure
        ? masterNodeTreeOccurrenceAnchor(displayedStructure, next.occurrencePath)
        : null
      const snapshotRootIndex = displayAnchor?.findIndex(
        (segment) => segment.partId === snapshotBrowse.root?.partId,
      ) ?? -1
      const snapshotAnchor = snapshotRootIndex >= 0
        ? displayAnchor!.slice(snapshotRootIndex + 1)
        : displayAnchor
      if (snapshotBrowse.inspect(
        next.partId,
        next.occurrencePath,
        snapshotAnchor,
        displayAnchor,
      )) return
    }
    snapshotBrowse.clear()
    void navigation.open({
      kind: 'parts',
      ...(next.partId ? { selectedPartId: next.partId } : {}),
      ...(next.occurrencePath ? { selectedOccurrence: next.occurrencePath } : {}),
    })
  }, [awaitingExactPart, displayedStructure, navigation, selection.partId, snapshotBrowse])

  const resolveRevision = useCallback((
    candidate: MasterNodeTreePartAggregate,
    revision: MasterNodeTreeRevisionRoute,
  ): MasterNodeTreeResolvedRevision => {
    const part = partRead.part
    if (!part || part.id !== candidate.id) {
      return { status: 'unavailable', reason: 'This Part is no longer available.' }
    }
    const nodeId = revision.kind === 'current' ? part.currentReleaseId : revision.nodeId
    if (!nodeId) {
      return {
        status: 'unavailable',
        reason: 'This Part does not have a released revision yet.',
      }
    }
    const snapshot = resolveSnapshot(
      part,
      nodeId,
      revision.kind === 'snapshot' ? revision.checkinId : null,
    )
    if (snapshot.status === 'unavailable') return snapshot
    return {
      ...snapshot,
      isCurrent: !selectedSnapshotReadOnly && nodeId === part.currentReleaseId
        && snapshot.checkin.id === part.currentRelease?.promotedCheckinId,
    }
  }, [partRead.part, resolveSnapshot, selectedSnapshotReadOnly])

  const refetchPart = partRead.refetch
  const onRouteChange = useCallback((input: {
    partId: string
    occurrencePath: string | null
    revision: MasterNodeTreeRevisionRoute
    keepPlace?: boolean
  }) => {
    const occurrenceOrigin = currentRows.some((row) => row.partId === input.partId
      && row.key === input.occurrencePath) ? input.occurrencePath ?? undefined : undefined
    // A pinned place's own revisions keep the place's address: its pin, or
    // the latest picked over it.
    const pin = placeRevision(input.partId, occurrenceOrigin ?? null)
    // The rev drop-down views the node at a release where it is: the address
    // stays the place, so no saved structure opens (principle 7). A release
    // the part read does not hold yet waits for it. On a pinned place its
    // latest holds over the pin until the place is left, and the pin's own
    // release shows the pin again, as the pinned place's own picks do.
    if (input.keepPlace && !snapshotBrowse.root && input.partId === partRead.part?.id) {
      const part = partRead.part
      const nodeId = input.revision.kind === 'node' ? input.revision.nodeId : null
      const release = nodeId
        ? part.nodes.find((node) => node.kind === 'release' && node.id === nodeId)
        : undefined
      if (input.revision.kind !== 'current' && !release) {
        if (nodeId && pendingView?.nodeId !== nodeId) {
          setPendingView({ partId: input.partId, occurrencePath: input.occurrencePath, nodeId })
          void refetchPart?.()
        }
        return
      }
      setPendingView(null)
      const picksLatest = !release || release.id === part.currentReleaseId
      const navigates = routeContext.revision.kind !== 'current'
      const place = navigates ? occurrenceOrigin ?? null : input.occurrencePath
      setViewedRevision(picksLatest || release.id === pin?.nodeId
        ? null
        : { partId: input.partId, occurrencePath: place, nodeId: release.id })
      setLatestPlace(picksLatest && pin ? occurrenceOrigin! : null)
      if (navigates) {
        void navigation.open({
          kind: 'parts',
          selectedPartId: input.partId,
          ...(occurrenceOrigin ? { selectedOccurrence: occurrenceOrigin } : {}),
        })
      }
      return
    }
    setViewedRevision(null)
    setPendingView(null)
    const pinned = snapshotBrowse.pinnedRevision(input.partId)
    if (pinned && input.partId !== snapshotBrowse.root?.partId && input.revision.kind === 'current') {
      const displayAnchor = displayedStructure
        ? masterNodeTreeOccurrenceAnchor(displayedStructure, input.occurrencePath)
        : null
      const snapshotRootIndex = displayAnchor?.findIndex(
        (segment) => segment.partId === snapshotBrowse.root?.partId,
      ) ?? -1
      snapshotBrowse.inspect(
        input.partId,
        input.occurrencePath,
        snapshotRootIndex >= 0 ? displayAnchor!.slice(snapshotRootIndex + 1) : displayAnchor,
        displayAnchor,
      )
      return
    }
    if (snapshotBrowse.root && input.partId !== snapshotBrowse.root.partId) return
    const keepsPlace = !!pin && (input.revision.kind === 'current'
      || (input.revision.kind === 'node' && input.revision.nodeId === pin.nodeId))
    if (keepsPlace) setLatestPlace(input.revision.kind === 'current' ? occurrenceOrigin! : null)
    let target: MasterNodeTreeNavigationTarget
    if (input.revision.kind === 'current' || keepsPlace) {
      target = {
        kind: 'parts',
        selectedPartId: input.partId,
        ...(occurrenceOrigin ? { selectedOccurrence: occurrenceOrigin } : {}),
      }
    } else if (input.revision.kind === 'node') {
      target = {
        kind: 'node',
        partId: input.partId,
        nodeId: input.revision.nodeId,
        ...(occurrenceOrigin ? { occurrenceOrigin } : {}),
      }
    } else {
      target = {
        kind: 'snapshot',
        partId: input.partId,
        nodeId: input.revision.nodeId,
        checkinId: input.revision.checkinId,
        ...(occurrenceOrigin ? { occurrenceOrigin } : {}),
      }
    }
    void (async () => {
      const allowed = await navigation.open(target)
      if (!allowed || keepsPlace) return
      if (input.partId === partRead.part?.id) {
        snapshotBrowse.selectRevision(input.revision)
      }
    })()
  }, [
    currentRows,
    displayedStructure,
    navigation,
    partRead.part,
    pendingView?.nodeId,
    placeRevision,
    refetchPart,
    routeContext.revision.kind,
    snapshotBrowse,
  ])

  // The waiting pick lands once the part read holds its release.
  useEffect(() => {
    const part = partRead.part
    if (!pendingView || !part || part.id !== pendingView.partId) return
    if (!part.nodes.some((node) => node.kind === 'release' && node.id === pendingView.nodeId)) return
    onRouteChange({
      partId: pendingView.partId,
      occurrencePath: pendingView.occurrencePath,
      revision: { kind: 'node', nodeId: pendingView.nodeId },
      keepPlace: true,
    })
  }, [onRouteChange, partRead.part, pendingView])

  return {
    surfaceProps: {
      projectName: liveStructure?.guestScope
        ? liveStructure.definitions.find((item) => item.partId === liveStructure.rootPartId)?.name ?? 'Shared node'
        : displayProjectIdentity(projectRead.data?.name),
      ...browseRead,
      revisionInspection: inspectionRoot ? {
        partId: inspectionRoot.partId,
        key: `${inspectionRoot.partId}:${inspectionRoot.releaseNodeId}`,
        label: inspectionRoot.label,
        status: awaitingExactPart ? addressPartRead.status : snapshotBrowse.status,
        unavailableReason: snapshotBrowse.unavailableReason,
        error: awaitingExactPart ? addressPartRead.error : snapshotBrowse.error,
        onRetry: () => {
          if (awaitingExactPart) { void addressPartRead.refetch?.(); return }
          void snapshotBrowse.refetch()
        },
      } : null,
      selection: browseSelection,
      onRetry: () => {
        void projectRead.refetch()
        void structureRead.refetch()
      },
      onSelectionChange,
      revisionTargetsByPartId: snapshotBrowse.revisionsByPartId,
      rootRevision: revisionPartId ? {
        activeId: activeRevisionId,
        error: revisionPartRead.error,
        label: activeRevisionLabel,
        targetName: revisionScope ? revisionDefinition?.name : undefined,
        onScopeChange: onRevisionScopeChange,
        onScopeRequest: onRevisionScopeRequest,
        onRetry: revisionPartRead.refetch,
        onSelect: onRootRevisionSelect,
        options: revisionOptions,
        status: revisionReadStatus,
      } : undefined,
      sideCard: projectId ? {
        projectId,
        partRead,
        presentation: revisionlessRoot ? { kind: 'revisionless-root' } : { kind: 'revision' },
        // A drop-down pick beats a place's pin (ruled at the swap).
        revision: revisionForPart(browseSelection.partId ?? '')
          ?? viewedRoute
          ?? selectedPlaceRevision
          ?? (snapshotBrowse.snapshotState === 'initial_open'
            || (inspectionRoot && browseSelection.partId !== inspectionRoot.partId)
            ? { kind: 'current' } : routeContext.revision),
        snapshotReadOnly: selectedSnapshotReadOnly,
        shareOccurrencePath: (partId, path) => savedStructure ? sharedSnapshotOccurrencePath(savedStructure, path, partId) : null,
        shareInspectionRoot: inspectionRoot ? { partId: inspectionRoot.partId, releaseNodeId: inspectionRoot.releaseNodeId } : null,
        revisionNavigation: snapshotBrowse.navigation,
        revisionSelectionLocked: !!snapshotBrowse.root
          && browseSelection.partId !== snapshotBrowse.root.partId,
        revisionForPart,
        placeRevision,
        currentWhereUsed: {
          status: currentWhereUsedStatus,
          occurrencePathsFor: (partId) => currentRows
            .filter((row) => row.partId === partId && row.parentKey !== null)
            .map((row) => row.key),
          // Each place of the node, in the tree's order: the parent it sits
          // in, from the read's usage.
          whereUsedFor: (partId) => {
            if (!liveStructure) return []
            return liveStructure.usages.flatMap((usage) => {
              if (usage.childPartId !== partId) return []
              const parent = liveStructure.definitions
                .find((definition) => definition.partId === usage.parentAssemblyPartId)
              const occurrencePaths = currentRows
                .filter((row) => row.usageId === usage.usageId && row.partId === partId)
                .map((row) => row.key)
              if (!parent || occurrencePaths.length === 0) return []
              return [{
                usageId: usage.usageId,
                occurrencePaths,
                parentPartId: parent.partId,
                parentName: parent.name,
                parentPartNumber: parent.partNumber,
                parentKind: masterNodeTreeNodeKind(liveStructure.rootPartId, parent),
              }]
            }).sort((left, right) => (
              currentRows.findIndex((row) => row.key === left.occurrencePaths[0])
              - currentRows.findIndex((row) => row.key === right.occurrencePaths[0])
            ))
          },
          onOpenOccurrence: (partId, occurrencePath) => {
            if (!currentRows.some((row) => row.partId === partId
              && row.key === occurrencePath && row.parentKey !== null)) return
            snapshotBrowse.clear()
            void navigation.open({ kind: 'parts', selectedPartId: partId, selectedOccurrence: occurrencePath })
          },
        },
        resolveRevision,
        readExactRevisionCollaboration,
        registerBeforeLeave,
        snapshotCollaboration,
        onRouteChange,
        onOpenFileHistory: fileVersionHistory.open,
      } : undefined,
      presentation: projectId && userId ? {
        projectId,
        userId,
        organizationId: projectRead.data?.org_id ?? undefined,
        accessContext: projectRead.data?.current_user_permissions
          ?.slice().sort().join('\u001f'),
      } : undefined,
    },
    dialog: fileVersionHistory.dialog,
  }
}
