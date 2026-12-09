import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { MasterNodeTreeBrowseSurfaceProps } from '../MasterNodeTreeBrowseSurface.types'
import {
  openMasterNodeTreeDefinitionContext,
  openMasterNodeTreeStructureContext,
} from '../side-card/lib/context'
import {
  masterNodeTreeRevisionLabel,
  masterNodeTreeRevisionNumber,
} from '../side-card/lib/presentation'
import { preserveFilelessRevision } from '../side-card/lib/history'
import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeHistoryEntry,
  MasterNodeTreeRevisionRoute,
  MasterNodeTreeSideCardContext,
} from '../side-card/types'
import { useMasterNodeTreeSideCard } from '../side-card/use-master-node-tree-side-card'
import type { MasterNodeTreeModel, MasterNodeTreeSelection } from '../types'
import type { MasterNodeTreeCardRevisionOptions } from './components/MasterNodeTreeCard'
import type { MasterNodeTreeRevisionHopperEntry } from './components/MasterNodeTreeRevisionHopper'

function focusOriginFor(element?: HTMLElement | null): MasterNodeTreeFocusOrigin | null {
  if (!element) return null
  return {
    element,
    focus: () => {
      if (element.isConnected) element.focus()
    },
  }
}

function sameRevision(
  left: MasterNodeTreeRevisionRoute,
  right: MasterNodeTreeRevisionRoute,
) {
  if (left.kind !== right.kind) return false
  if (left.kind === 'current' && right.kind === 'current') return true
  if (left.kind === 'node' && right.kind === 'node') {
    return left.nodeId === right.nodeId
  }
  return left.kind === 'snapshot'
    && right.kind === 'snapshot'
    && left.nodeId === right.nodeId
    && left.checkinId === right.checkinId
}

function samePaths(left: readonly string[], right: readonly string[]) {
  return left.length === right.length
    && left.every((path, index) => path === right[index])
}

/**
 * The rev tag's hopper rows: the history's releases, newest first. The view
 * model already folds `releasedAt ?? createdAt` into each entry's `createdAt`.
 * The newest commits as `current` (the working structure); an older one pins
 * its node, as the side card's revision menu does.
 */
function revisionHopperEntries(
  entries: readonly MasterNodeTreeHistoryEntry[],
): MasterNodeTreeRevisionHopperEntry[] {
  return entries
    .flatMap((entry): MasterNodeTreeRevisionHopperEntry[] => (
      entry.kind === 'release' && entry.revisionNumber !== null
        ? [{
            nodeId: entry.nodeId,
            revisionNumber: entry.revisionNumber,
            date: entry.createdAt,
            isCurrent: entry.isCurrent,
            route: entry.isCurrent
              ? { kind: 'current' }
              : { kind: 'node', nodeId: entry.nodeId },
          }]
        : []
    ))
    .sort((left, right) => right.revisionNumber - left.revisionNumber)
}

interface UseMasterNodeTreeSideCardContextInput {
  cards: MasterNodeTreeModel['cards']
  selection: MasterNodeTreeSelection
  sideCard: MasterNodeTreeBrowseSurfaceProps['sideCard']
  /**
   * The region a node just born opens on (R338), taken once: the card the
   * create window's own press opens reads its files, and every later visit to
   * that node opens where a card always does.
   */
  createdNodeRegion?: NonNullable<
    MasterNodeTreeBrowseSurfaceProps['structureActions']
  >['createdNodeRegion']
}

export function useMasterNodeTreeSideCardContext({
  cards,
  selection,
  sideCard,
  createdNodeRegion,
}: UseMasterNodeTreeSideCardContextInput) {
  const [context, setContext] = useState<MasterNodeTreeSideCardContext | null>(null)
  const takenCreatedRegion = useRef<number | null>(null)
  const [revisionRequest, setRevisionRequest] = useState<{
    partId: string
    revision: MasterNodeTreeRevisionRoute
    keepPlace: boolean
  } | null>(null)
  const settleRevisionRequest = useCallback(() => setRevisionRequest(null), [])

  const occurrencePathsFor = useCallback((partId: string) => (
    cards.find((card) => card.definition.partId === partId)
      ?.occurrences
      .filter((occurrence) => occurrence.usageId !== null)
      .map((occurrence) => occurrence.occurrencePath) ?? []
  ), [cards])

  const requestedRevisionKind = sideCard?.revision.kind ?? null
  const requestedRevisionNodeId = sideCard?.revision.kind === 'node'
    || sideCard?.revision.kind === 'snapshot'
    ? sideCard.revision.nodeId
    : null
  const requestedRevisionCheckinId = sideCard?.revision.kind === 'snapshot'
    ? sideCard.revision.checkinId
    : null
  const requestedRevision = useMemo<MasterNodeTreeRevisionRoute | null>(() => {
    if (requestedRevisionKind === 'current') return { kind: 'current' }
    if (requestedRevisionKind === 'node' && requestedRevisionNodeId) {
      return { kind: 'node', nodeId: requestedRevisionNodeId }
    }
    if (requestedRevisionKind === 'snapshot'
      && requestedRevisionNodeId
      && requestedRevisionCheckinId) {
      return {
        kind: 'snapshot',
        nodeId: requestedRevisionNodeId,
        checkinId: requestedRevisionCheckinId,
      }
    }
    return null
  }, [
    requestedRevisionCheckinId,
    requestedRevisionKind,
    requestedRevisionNodeId,
  ])

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      if (!requestedRevision || !selection.partId) {
        setContext(null)
        return
      }
      const occurrencePaths = occurrencePathsFor(selection.partId)
      const born = Boolean(createdNodeRegion)
        && createdNodeRegion!.partId === selection.partId
        && takenCreatedRegion.current !== createdNodeRegion!.requestKey
      if (born) takenCreatedRegion.current = createdNodeRegion!.requestKey
      setContext((current) => {
        if (!current || current.partId !== selection.partId) {
          return {
            ...openMasterNodeTreeDefinitionContext({
              partId: selection.partId!,
              occurrencePath: selection.occurrencePath,
            }),
            occurrencePaths,
            revision: requestedRevision,
            ...(born ? { region: createdNodeRegion!.region } : {}),
          }
        }
        const revisionChanged = !sameRevision(current.revision, requestedRevision)
        if (!revisionChanged
          && current.occurrencePath === selection.occurrencePath
          && samePaths(current.occurrencePaths, occurrencePaths)) {
          return current
        }
        return {
          ...current,
          layers: revisionChanged ? [] : current.layers,
          occurrencePath: selection.occurrencePath,
          occurrencePaths,
          revision: requestedRevision,
        }
      })
    })
    return () => {
      active = false
    }
  }, [
    createdNodeRegion,
    occurrencePathsFor,
    requestedRevision,
    selection.occurrencePath,
    selection.partId,
  ])

  const openDefinition = useCallback((
    partId: string,
    occurrencePath: string | null,
    focusOrigin?: HTMLElement | null,
  ) => {
    const revision = sideCard?.revisionForPart?.(partId)
      ?? sideCard?.placeRevision?.(partId, occurrencePath)
      ?? { kind: 'current' } as const
    setContext({
      ...openMasterNodeTreeDefinitionContext({
        partId,
        occurrencePath,
        focusOrigin: focusOriginFor(focusOrigin),
      }),
      occurrencePaths: occurrencePathsFor(partId),
      revision,
    })
    sideCard?.onRouteChange?.({ partId, occurrencePath, revision })
  }, [occurrencePathsFor, sideCard])

  const openStructure = useCallback((
    partId: string,
    occurrencePaths: readonly string[],
    occurrencePath: string | null,
    focusOrigin?: HTMLElement | null,
  ) => {
    const revision = sideCard?.revisionForPart?.(partId)
      ?? sideCard?.placeRevision?.(partId, occurrencePath)
      ?? { kind: 'current' } as const
    setContext({
      ...openMasterNodeTreeStructureContext(
        { partId, region: 'structure', occurrencePaths },
        focusOriginFor(focusOrigin),
      ),
      occurrencePath,
      revision,
    })
    sideCard?.onRouteChange?.({ partId, occurrencePath, revision })
  }, [sideCard])

  const selectedPart = context && sideCard?.partRead.part?.id === context.partId
    ? sideCard.partRead.part
    : null
  const selectedRevision = selectedPart && context && sideCard
    ? preserveFilelessRevision(
      selectedPart,
      context,
      sideCard.resolveRevision(selectedPart, context.revision),
    )
    : null
  const selectedRevisionLabel = selectedRevision
    ? masterNodeTreeRevisionLabel(selectedRevision)
    : null
  const selectedRevisionNumber = selectedRevision
    ? masterNodeTreeRevisionNumber(selectedRevision)
    : null

  // The selected card's rev tag hopper reads the node's history from the same
  // view model. Only the runtime commits the request, through the same draft
  // confirmation as its own revision menu; the stage never clears layers.
  const { viewModel } = useMasterNodeTreeSideCard({
    context,
    onContextChange: setContext,
    part: selectedPart,
    resolvedRevision: selectedRevision,
  })
  const historyEntries = viewModel.history.entries
  const revisionSelectionLocked = sideCard?.revisionSelectionLocked ?? false
  const selectRevision = useCallback((revision: MasterNodeTreeRevisionRoute) => {
    if (!context || revisionSelectionLocked) return
    // The drop-down views the node at the release where it is (principle 7).
    setRevisionRequest({ partId: context.partId, revision, keepPlace: true })
  }, [context, revisionSelectionLocked])
  const revisionOptions = useMemo<MasterNodeTreeCardRevisionOptions | null>(() => (
    selectedPart && !revisionSelectionLocked
      ? { entries: revisionHopperEntries(historyEntries), selectRevision }
      : null
  ), [historyEntries, revisionSelectionLocked, selectRevision, selectedPart])

  return {
    context,
    occurrencePathsFor,
    openDefinition,
    openStructure,
    revisionOptions,
    revisionRequest: revisionRequest?.partId === context?.partId ? revisionRequest : null,
    settleRevisionRequest,
    selectedRevisionLabel,
    selectedRevisionNumber,
    setContext,
  }
}
