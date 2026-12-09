import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type { CreatedNode } from './CreateComponentDialog'
import { releasedRevisionChoices } from './lib/existing-component-rows'
import { findAnotherUseOptions, type FindAnotherUseOption } from './lib/find-another-use'
import {
  manualReuseContextForRow,
  manualReuseWorkspaceProjection,
  type ManualReuseWorkspacePermissions,
} from './lib/manual-reuse-workspace-projection'
import { resolveManualStructureFocus } from './lib/manual-structure-focus'
import { parseOccurrencePath, serializeOccurrencePath } from './lib/occurrences'
import { placementLifecycleRequest } from './lib/placement-lifecycle-request'
import type { PartMenuActionId } from './lib/part-menu-items'
import type { PartTreeRowModel } from './lib/tree-rows'
import type { ManualStructureOperationResult } from './manual-reuse-runtime-client'
import type { PlacementLifecycleRequest, PlacementRemoved } from './PlacementLifecycleDialog'
import type { ProductStructureRead } from './part-runtime-client'
import { useManualPartReuse, type ManualPartReuseAddContext } from './use-manual-part-reuse'
import type { UseRevisionRequest } from './UseRevisionDialog'
import type { PreparedManualStructureOperation } from './use-manual-part-reuse'
import { rowKeyOf, type PartTreeNode } from './types'

// The placement paths' one line for a place that is gone (R217, principle 12).
const PLACE_MOVED = 'That place moved. Refresh and try again.'

export type { ManualReuseWorkspacePermissions } from './lib/manual-reuse-workspace-projection'

interface FindAnotherUseState {
  partId: string
  partName: string
  options: FindAnotherUseOption[]
}

/** The place "Use revision…" was opened on, as the tree read named it then. */
interface UseRevisionTarget {
  usageId: string
  usageRowVersion: number
  partId: string
  parentPartId: string
  occurrencePath: string[]
}

/** Which side card region a newly created node opens on, and for which press. */
export interface CreatedNodeRegion {
  partId: string
  region: NonNullable<CreatedNode['openRegion']>
  requestKey: number
}

interface PendingFocusDirective {
  focus: NonNullable<ManualStructureOperationResult['focus']>
  previousStructureVersion: string
  resultStructureVersion: string
}

/**
 * Where a new place sits: under the parent's place the command was opened
 * from. A context that ends on a part names the part's own place, so the
 * parent's is the one above it.
 */
function newPlacePath(
  productStructure: ProductStructureRead,
  contextPath: readonly string[],
  parentPartId: string,
  usageId: string,
): string[] {
  const last = contextPath.at(-1)
  if (!last) return [usageId]
  const openedOnParent = productStructure.usages.some((usage) => (
    usage.usageId === last && usage.childPartId === parentPartId
  ))
  return [...(openedOnParent ? contextPath : contextPath.slice(0, -1)), usageId]
}

/**
 * Parts-owned adapter between authorized Product Structure state and the thin
 * Workspace composition root. It owns no duplicate graph state: every option,
 * lifecycle request, and focus choice is projected from the supplied read.
 */
export function useManualReuseWorkspaceController({
  projectId,
  productStructure,
  nodes,
  selectedRowKey,
  treeStatus,
  permissions,
  onOpenOccurrence,
  onReportUnavailable,
  onPlacementRemoved,
}: {
  projectId: string | undefined
  productStructure: ProductStructureRead | null
  nodes: readonly PartTreeNode[]
  selectedRowKey: string | null
  treeStatus: 'pending' | 'success' | 'error'
  permissions: ManualReuseWorkspacePermissions
  onOpenOccurrence: (partId: string, occurrenceKey: string) => boolean | Promise<boolean>
  onReportUnavailable: (message: string) => void
  onPlacementRemoved?: (removed: PlacementRemoved, place: { partId: string; occurrenceKey: string }) => void
}) {
  const [pendingFocus, setPendingFocus] = useState<PendingFocusDirective | null>(null)
  const [catalogFocusPartId, setCatalogFocusPartId] = useState<string | null>(null)
  const [catalogFocusRequestKey, setCatalogFocusRequestKey] = useState(0)
  const [catalogSearchFocusRequestKey, setCatalogSearchFocusRequestKey] = useState(0)
  const [authoritativeTreeFocus, setAuthoritativeTreeFocus] = useState<{
    rowKey: string
    requestKey: number
  } | null>(null)
  const authoritativeTreeFocusSequence = useRef(0)
  // The region a node born in the create window opens its side card on, kept
  // with its own key so the card takes it once (R338).
  const createdRegionSequence = useRef(0)
  const [createdNodeRegion, setCreatedNodeRegion] = useState<CreatedNodeRegion | null>(null)
  const [findAnotherUse, setFindAnotherUse] = useState<FindAnotherUseState | null>(null)
  // The request Move or Remove was opened with; the dialog reads it again
  // from every tree read below.
  const [openedLifecycle, setOpenedLifecycle] = useState<PlacementLifecycleRequest | null>(null)
  const activeLifecycleKindRef = useRef<PlacementLifecycleRequest['kind'] | null>(null)
  const [useRevisionTarget, setUseRevisionTarget] = useState<UseRevisionTarget | null>(null)

  const clearLifecycleRequest = useCallback(() => {
    activeLifecycleKindRef.current = null
    setOpenedLifecycle(null)
  }, [])

  const showLifecycleRequest = useCallback((request: PlacementLifecycleRequest) => {
    activeLifecycleKindRef.current = request.kind
    setOpenedLifecycle(request)
  }, [])

  const handleResult = useCallback((
    result: ManualStructureOperationResult,
    previousStructureVersion: string,
    operation?: PreparedManualStructureOperation,
  ) => {
    const removeActive = activeLifecycleKindRef.current === 'remove-from-assembly'
    const moveActive = activeLifecycleKindRef.current === 'move-to-assembly'
    // Most terminal server results end the lifecycle draft. Until then Back
    // from preview can reveal the still-mounted authored form again.
    // Remove owns its terminal truth inline until it either reports scoped
    // success or the user dismisses/retries. It also never follows a catalog
    // focus response after the last Usage disappears.
    if (removeActive) return
    // Move also owns its result and recovery inline. Its completed focus must
    // still survive until the refreshed structure read is available.
    if (!moveActive) clearLifecycleRequest()
    // Conflicted or terminated commands did not change the live structure.
    // They retain their durable summary and never refocus.
    if (result.state !== 'completed' || !result.focus || !result.structureVersion) return
    const item = operation?.items.length === 1 ? operation.items[0] : null
    // A place lands on the new place, as a create does. The server keeps the
    // origin it was sent, which for a place is the parent's own place.
    const placed = item?.kind === 'place' ? item : null
    // A moved place lands under its destination, at the destination's first
    // row in the tree's order.
    const moved = item?.kind === 'move' ? item : null
    const destination = moved
      ? nodes.filter((node) => node.id === moved.destinationParentPartId)
        .sort((left, right) => left.depth - right.depth)[0]
      : undefined
    const destinationPath = destination ? parseOccurrencePath(rowKeyOf(destination)) : null
    const movedPartId = moved
      ? productStructure?.usages.find((usage) => usage.usageId === moved.usageId)?.childPartId
      : undefined
    const focus = placed && productStructure ? {
      kind: 'occurrence' as const,
      partId: placed.childPartId,
      usageId: placed.usageId,
      occurrencePath: newPlacePath(
        productStructure,
        operation?.occurrenceContext ?? [],
        placed.parentPartId,
        placed.usageId,
      ),
      occurrencePaths: [],
    } : moved && destinationPath && movedPartId ? {
      kind: 'occurrence' as const,
      partId: movedPartId,
      usageId: moved.usageId,
      occurrencePath: [...destinationPath, moved.usageId],
      occurrencePaths: [],
    } : result.focus
    // Invalidating a query can finish before this subscriber receives the new
    // projection. Keep the directive paired with the result version so stale
    // rows cannot falsely turn a successful command into "no longer available".
    setPendingFocus({
      focus,
      previousStructureVersion,
      resultStructureVersion: result.structureVersion,
    })
  }, [clearLifecycleRequest, nodes, productStructure])
  const tool = useManualPartReuse({ projectId, onResult: handleResult })
  const toolOperationSummary = tool.operationSummary
  const openToolCatalog = tool.openCatalog

  const selectedRow = useMemo(() => selectedRowKey
    ? nodes.find((node) => rowKeyOf(node) === selectedRowKey) ?? null
    : null, [nodes, selectedRowKey])
  const selectedRowModel = useMemo<PartTreeRowModel | null>(() => selectedRow
    ? {
        node: selectedRow,
        rowKey: rowKeyOf(selectedRow),
        parentRowKey: selectedRow.parentRowKey,
        pathLast: [],
        childCount: 0,
        posInSet: 1,
        setSize: 1,
      }
    : null, [selectedRow])
  const selectedContext = manualReuseContextForRow(selectedRowModel, productStructure?.rootPartId)
  const {
    destinations,
    destinationCandidatesByDefinitionId,
    addDisabledReason,
    createFromFilesDisabledReason,
    menuGates,
  } = useMemo(() => manualReuseWorkspaceProjection({
    productStructure,
    treeStatus,
    permissions,
  }), [permissions, productStructure, treeStatus])

  const openOccurrenceWithFocus = useCallback(async (
    partId: string,
    occurrenceKey: string,
  ) => {
    const opened = await onOpenOccurrence(partId, occurrenceKey)
    if (!opened) return false
    authoritativeTreeFocusSequence.current += 1
    setAuthoritativeTreeFocus({
      rowKey: occurrenceKey,
      requestKey: authoritativeTreeFocusSequence.current,
    })
    return true
  }, [onOpenOccurrence])
  const acknowledgeAuthoritativeTreeFocus = useCallback((requestKey: number) => {
    setAuthoritativeTreeFocus((current) => (
      current?.requestKey === requestKey ? null : current
    ))
  }, [])

  useEffect(() => {
    if (!pendingFocus) return
    // Structure versions are opaque tokens, not ordered counters. The result
    // version may already have been superseded by another authorized commit;
    // what proves this projection is post-command is that it left the preview
    // version. Validate the result's focus against that newest projection.
    if (!productStructure
      || productStructure.structureVersion === pendingFocus.previousStructureVersion
      || toolOperationSummary) return
    const frame = window.requestAnimationFrame(() => {
      const resolution = resolveManualStructureFocus(pendingFocus.focus)
      setPendingFocus(null)

      if (resolution.kind === 'refetch') return
      if (resolution.kind === 'catalog') {
        const targetRemainsActive = productStructure.definitions.some((definition) => (
          definition.partId === resolution.partId && !definition.archived
        ))
        setCatalogFocusPartId(targetRemainsActive ? resolution.partId : null)
        if (targetRemainsActive) setCatalogFocusRequestKey((key) => key + 1)
        else setCatalogSearchFocusRequestKey((key) => key + 1)
        openToolCatalog()
        return
      }
      if (resolution.kind === 'parent') {
        const authorized = productStructure.definitions.some((definition) => (
          definition.partId === resolution.partId && !definition.archived
        ))
        if (!authorized) {
          onReportUnavailable(PLACE_MOVED)
          return
        }
        setCatalogFocusPartId(resolution.partId)
        setCatalogFocusRequestKey((key) => key + 1)
        return
      }
      if (resolution.kind === 'occurrence' || resolution.kind === 'preserve-origin') {
        const exact = nodes.some((node) => (
          node.id === resolution.partId && rowKeyOf(node) === resolution.occurrenceKey
        ))
        if (!exact) {
          onReportUnavailable(PLACE_MOVED)
          return
        }
        void openOccurrenceWithFocus(resolution.partId, resolution.occurrenceKey)
        return
      }
      const projection = findAnotherUseOptions(nodes, resolution.occurrenceKeys)
      if (projection.unresolvedOccurrenceKeys.length > 0) {
        onReportUnavailable(PLACE_MOVED)
        return
      }
      setFindAnotherUse({
        partId: resolution.partId,
        partName: nodes.find((node) => node.id === resolution.partId)?.name ?? 'This Part',
        options: projection.options,
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [nodes, onReportUnavailable, openOccurrenceWithFocus, openToolCatalog, pendingFocus, productStructure, toolOperationSummary])

  // A node made by the New part or New sub-assembly dialog is focused where it
  // landed, once the refreshed structure read carries it, with the side card
  // opening on the region the window named (R338: its files).
  const focusCreatedNode = useCallback((created: CreatedNode) => {
    if (!productStructure || !created.usageId) return
    if (created.openRegion) {
      createdRegionSequence.current += 1
      setCreatedNodeRegion({
        partId: created.partId,
        region: created.openRegion,
        requestKey: createdRegionSequence.current,
      })
    }
    setPendingFocus({
      focus: {
        kind: 'occurrence',
        partId: created.partId,
        usageId: created.usageId,
        occurrencePath: newPlacePath(
          productStructure,
          created.contextOccurrencePath ?? [],
          created.parentPartId,
          created.usageId,
        ),
        occurrencePaths: [],
      },
      previousStructureVersion: productStructure.structureVersion,
      resultStructureVersion: productStructure.structureVersion,
    })
  }, [productStructure])

  const openAdd = useCallback((context?: ManualPartReuseAddContext) => {
    clearLifecycleRequest()
    tool.openAdd(context ?? selectedContext)
  }, [clearLifecycleRequest, selectedContext, tool])
  const openCreateFromFiles = useCallback((fileIds: readonly string[]) => {
    if (createFromFilesDisabledReason) return false
    const initialFileIds = [...new Set(fileIds)]
    if (initialFileIds.length === 0) return false
    clearLifecycleRequest()
    tool.openAdd({
      ...selectedContext,
      initialIntent: 'create',
      initialKind: 'part',
      initialFileIds,
    })
    return true
  }, [clearLifecycleRequest, createFromFilesDisabledReason, selectedContext, tool])
  const openCatalog = useCallback(() => {
    clearLifecycleRequest()
    setCatalogFocusPartId(null)
    tool.openCatalog()
  }, [clearLifecycleRequest, tool])
  const closeCatalog = useCallback(() => {
    setCatalogFocusPartId(null)
    if (tool.catalogOpen) tool.closeAll()
  }, [tool])

  const runMenuAction = useCallback((
    action: PartMenuActionId,
    target: PartTreeRowModel,
  ): boolean => {
    if (action === 'add-item') {
      tool.openAdd({
        defaultParentPartId: target.node.id,
        occurrenceContext: parseOccurrencePath(target.rowKey) ?? undefined,
      })
      return true
    }
    if (!['move-to-assembly', 'remove-from-assembly'].includes(action) || !productStructure) return false

    const projection = placementLifecycleRequest({
      action: action as Parameters<typeof placementLifecycleRequest>[0]['action'],
      target,
      nodes,
      definitions: productStructure.definitions,
      destinationCandidatesByDefinitionId,
    })
    if (!projection.request) {
      onReportUnavailable(projection.error ?? 'That structure placement is no longer available.')
    } else {
      showLifecycleRequest(projection.request)
    }
    return true
  }, [destinationCandidatesByDefinitionId, nodes, onReportUnavailable, productStructure, showLifecycleRequest, tool])

  const openUseRevision = useCallback((target: PartTreeRowModel): boolean => {
    const { node } = target
    const occurrencePath = parseOccurrencePath(target.rowKey)
    if (!node.usageId || !node.usageRowVersion || !node.parentPartId || !occurrencePath) return false
    clearLifecycleRequest()
    tool.closeAll()
    setUseRevisionTarget({
      usageId: node.usageId,
      usageRowVersion: node.usageRowVersion,
      partId: node.id,
      parentPartId: node.parentPartId,
      occurrencePath,
    })
    return true
  }, [clearLifecycleRequest, tool])
  const useRevisionRequest = useMemo<UseRevisionRequest | null>(() => {
    if (!useRevisionTarget || !productStructure) return null
    const { usageId, partId, parentPartId, occurrencePath } = useRevisionTarget
    const usage = productStructure.usages.find((candidate) => candidate.usageId === usageId)
    const nameOf = (id: string) => productStructure.definitions.find((definition) => definition.partId === id)?.name ?? ''
    return {
      partName: nameOf(partId),
      parentName: nameOf(parentPartId),
      usageId,
      usageRowVersion: usage?.rowVersion ?? useRevisionTarget.usageRowVersion,
      occurrencePath,
      pinnedReleaseNodeId: usage?.pinnedReleaseNodeId ?? null,
      revisions: releasedRevisionChoices(partId, productStructure.revisions),
      gone: !usage,
    }
  }, [productStructure, useRevisionTarget])

  // Move and Remove read their place from the latest tree read, so a retry
  // after a refusal sends the place's version as it stands; a place the read
  // no longer holds says whether it went or sits elsewhere now.
  const lifecycleRequest = useMemo<PlacementLifecycleRequest | null>(() => {
    if (!openedLifecycle) return null
    const rowKey = serializeOccurrencePath(openedLifecycle.target.occurrencePath)
    const node = nodes.find((candidate) => rowKeyOf(candidate) === rowKey)
    const projection = node && productStructure ? placementLifecycleRequest({
      action: openedLifecycle.kind,
      target: {
        node,
        rowKey,
        parentRowKey: node.parentRowKey,
        pathLast: [],
        childCount: 0,
        posInSet: 1,
        setSize: 1,
      },
      nodes,
      definitions: productStructure.definitions,
      destinationCandidatesByDefinitionId,
    }) : null
    if (projection?.request) return projection.request
    const sitsElsewhere = productStructure?.usages.some((usage) => (
      usage.usageId === openedLifecycle.target.usageId
    ))
    return { ...openedLifecycle, missing: sitsElsewhere ? 'moved' : 'gone' }
  }, [destinationCandidatesByDefinitionId, nodes, openedLifecycle, productStructure])

  const chooseAnotherUse = useCallback(async (occurrenceKey: string) => {
    const option = findAnotherUse?.options.find((candidate) => candidate.occurrenceKey === occurrenceKey)
    if (!option) return false
    const opened = await openOccurrenceWithFocus(option.partId, occurrenceKey)
    if (!opened) return false
    setFindAnotherUse(null)
    return true
  }, [findAnotherUse?.options, openOccurrenceWithFocus])

  return {
    projectId,
    productStructure,
    permissions,
    tool,
    destinations,
    destinationCandidatesByDefinitionId,
    addDisabledReason,
    createFromFilesDisabledReason,
    menuGates,
    openAdd,
    openCreateFromFiles,
    focusCreatedNode,
    createdNodeRegion,
    openCatalog,
    runMenuAction,
    catalogOpen: tool.catalogOpen || Boolean(catalogFocusPartId && !tool.operationSummary),
    catalogFocusPartId,
    catalogFocusRequestKey,
    catalogSearchFocusRequestKey,
    authoritativeTreeFocus,
    acknowledgeAuthoritativeTreeFocus,
    closeCatalog,
    findAnotherUse,
    chooseAnotherUse,
    closeFindAnotherUse: () => setFindAnotherUse(null),
    lifecycleRequest,
    reportPlacementRemoved: (removed: PlacementRemoved) => {
      if (lifecycleRequest?.kind !== 'remove-from-assembly') return
      onPlacementRemoved?.(removed, {
        partId: lifecycleRequest.target.partId,
        occurrenceKey: serializeOccurrencePath(lifecycleRequest.target.occurrencePath),
      })
    },
    closeLifecycle: clearLifecycleRequest,
    openUseRevision,
    useRevisionRequest,
    closeUseRevision: () => setUseRevisionTarget(null),
    cancelActiveFlow: () => {
      clearLifecycleRequest()
      setPendingFocus(null)
    },
  }
}

export type ManualReuseWorkspaceController = ReturnType<typeof useManualReuseWorkspaceController>
