import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { partTreeKey } from '@/features/_shared'
import { fetchReleaseStructureSnapshotRuntime } from '@/features/parts'
import type { MasterNodeTreePartAggregate, MasterNodeTreeRevisionRoute } from './side-card'
import {
  masterNodeTreeOccurrenceAnchor,
  resolveMasterNodeTreeOccurrenceAnchor,
  type MasterNodeTreeOccurrenceAnchor,
  type MasterNodeTreeSnapshotProjection,
} from './lib/snapshot-projection'

interface SnapshotRoot {
  partId: string
  releaseNodeId: string
  revisionNumber: number
  advertisedState: 'captured' | 'unavailable' | 'initial_open' | 'not_applicable'
  label: string
  occurrenceOrigin?: string
}

interface SnapshotBrowseInput<TPart extends MasterNodeTreePartAggregate> {
  projectId?: string
  part: TPart | null
  revision: MasterNodeTreeRevisionRoute
  occurrenceOrigin?: string
  ignoredAddress?: { partId: string; nodeId: string } | null
  readPart?: (partId: string, signal?: AbortSignal) => Promise<TPart>
  open: (target: {
    kind: 'node'
    partId: string
    nodeId: string
    occurrenceOrigin?: string
  } | { kind: 'parts'; selectedPartId?: string }) => unknown
}

function snapshotRoot(
  part: MasterNodeTreePartAggregate | null,
  revision: MasterNodeTreeRevisionRoute,
  occurrenceOrigin?: string,
): SnapshotRoot | null {
  if (!part || part.kind !== 'assembly' || revision.kind === 'current') return null
  const node = part.nodes.find((candidate) => candidate.id === revision.nodeId)
  if (node?.kind !== 'release' || !node.revisionNumber) return null
  return {
    partId: part.id,
    releaseNodeId: node.id,
    revisionNumber: node.revisionNumber,
    advertisedState: node.structureSnapshotState ?? 'unavailable',
    label: `${part.name} · ${node.label?.trim() || `Revision ${node.revisionNumber ?? ''}`.trim()}`,
    occurrenceOrigin,
  }
}

/** Saved assembly navigation is local to this MNT visit, never a structure mutation. */
export function useMasterNodeTreeSnapshotBrowse<TPart extends MasterNodeTreePartAggregate>({
  projectId,
  part,
  revision,
  occurrenceOrigin,
  ignoredAddress,
  readPart,
  open,
}: SnapshotBrowseInput<TPart>) {
  const queryClient = useQueryClient()
  const childReadEpoch = useRef(0)
  const latestProjectId = useRef(projectId)
  const [chosenRoot, setChosenRoot] = useState<SnapshotRoot | null | undefined>(undefined)
  const [parentReturn, setParentReturn] = useState<(SnapshotRoot & { historyPartId: string }) | null>(null)
  const [localSelection, setLocalSelection] = useState<{
    partId: string
    occurrenceAnchor: MasterNodeTreeOccurrenceAnchor | null
    displayOccurrenceAnchor?: MasterNodeTreeOccurrenceAnchor | null
  } | null>(null)
  const [pendingRootAddress, setPendingRootAddress] = useState<SnapshotRoot | null>(null)
  const [sessionProjectId, setSessionProjectId] = useState(projectId)
  const addressedNodeId = revision.kind === 'current' ? null : revision.nodeId
  useEffect(() => {
    latestProjectId.current = projectId
    childReadEpoch.current += 1
    return () => { childReadEpoch.current += 1 }
  }, [projectId, revision.kind, part?.id, addressedNodeId])
  const [previousAddress, setPreviousAddress] = useState({ partId: part?.id, nodeId: addressedNodeId })
  const addressChanged = previousAddress.partId !== part?.id || previousAddress.nodeId !== addressedNodeId
  if (addressChanged) setPreviousAddress({ partId: part?.id, nodeId: addressedNodeId })
  const addressedRoot = ignoredAddress?.partId === part?.id
    && ignoredAddress?.nodeId === addressedNodeId
    ? null : snapshotRoot(part, revision, occurrenceOrigin)
  const pendingRootAddressArrived = !!pendingRootAddress
    && addressedRoot?.partId === pendingRootAddress.partId
    && addressedRoot.releaseNodeId === pendingRootAddress.releaseNodeId
  if (pendingRootAddressArrived) setPendingRootAddress(null)
  const isIndependentLeafHistory = part?.kind === 'part' && part.id === parentReturn?.historyPartId
  const resetSession = sessionProjectId !== projectId
    || (revision.kind === 'current' && !isIndependentLeafHistory && !pendingRootAddress)
  if (resetSession && (sessionProjectId !== projectId || chosenRoot !== undefined || parentReturn)) {
    setSessionProjectId(projectId)
    setChosenRoot(undefined)
    setParentReturn(null)
    setLocalSelection(null)
    setPendingRootAddress(null)
  }
  let root = resetSession || chosenRoot === undefined ? addressedRoot : chosenRoot
  if (root && addressedRoot?.partId === root.partId
    && addressedRoot.releaseNodeId === root.releaseNodeId
    && addressedRoot.advertisedState !== root.advertisedState) {
    root = { ...root, advertisedState: addressedRoot.advertisedState }
    if (chosenRoot) setChosenRoot(root)
  }
  const currentProjection = chosenRoot ? queryClient.getQueryData<MasterNodeTreeSnapshotProjection>([
    'mnt-saved-structure', chosenRoot.partId, chosenRoot.releaseNodeId, chosenRoot.revisionNumber, chosenRoot.advertisedState,
  ]) : undefined
  const addressedPin = addressedRoot ? currentProjection?.revisionsByPartId[addressedRoot.partId] : undefined
  const addressIsPinned = addressedPin?.releaseNodeId === addressedRoot?.releaseNodeId
  const isLocallyInspectedChild = !!chosenRoot && !!localSelection && !!addressedRoot
    && addressedRoot.partId === localSelection.partId
    && addressedRoot.partId !== chosenRoot.partId
  // Synchronize an incoming Back/Forward address, not an intermediate render
  // while a local revision choice is still waiting for navigation to settle.
  const isParentAddress = !!parentReturn && addressedRoot?.partId === parentReturn.partId
    && addressedRoot?.releaseNodeId === parentReturn.releaseNodeId
  const addressMatchesChosenRoot = !!chosenRoot
    && addressedRoot?.partId === chosenRoot.partId
    && addressedRoot.releaseNodeId === chosenRoot.releaseNodeId
  if (!resetSession && addressChanged && addressedRoot
    && !isLocallyInspectedChild
    && (!chosenRoot || isParentAddress || addressedRoot.partId === chosenRoot.partId || !addressIsPinned)) {
    root = addressedRoot
    if (!addressMatchesChosenRoot) {
      setChosenRoot(addressedRoot)
      setLocalSelection(null)
    }
    if (isParentAddress) setParentReturn(null)
  }
  const query = useQuery({
    queryKey: ['mnt-saved-structure', root?.partId ?? '', root?.releaseNodeId ?? '', root?.revisionNumber ?? 0, root?.advertisedState ?? ''],
    enabled: !!root,
    staleTime: Infinity,
    queryFn: async ({ signal }): Promise<MasterNodeTreeSnapshotProjection & { state: 'captured' | 'unavailable' | 'initial_open' }> => {
      const graph = await fetchReleaseStructureSnapshotRuntime(root!.partId, root!.revisionNumber, signal)
      if (graph.root_part_id !== root!.partId || graph.release_node_id !== root!.releaseNodeId) {
        throw new Error('Historical structure did not match the requested release.')
      }
      if (graph.state !== 'captured') return {
        state: graph.state,
        structure: null,
        revisionsByPartId: {},
        missingPartIds: [],
        unavailableReason: graph.state === 'unavailable'
          ? 'Historical structure was not recorded for this revision.' : null,
      }
      if (!graph.definitions.some((definition) => definition.part_id === root!.partId)) {
        throw new Error('Historical structure is incomplete.')
      }
      return {
        state: 'captured',
        structure: {
          rootPartId: graph.root_part_id,
          structureVersion: `snapshot:${graph.release_node_id}:${graph.captured_at}`,
          definitions: graph.definitions.map((definition) => ({
            partId: definition.part_id,
            kind: definition.kind,
            name: definition.name,
            partNumber: definition.part_number,
            currentReleaseId: definition.part_id === root!.partId ? root!.releaseNodeId : null,
            revisionNumber: definition.part_id === root!.partId ? root!.revisionNumber : null,
          })),
          usages: graph.usages.map((usage) => ({
            usageId: usage.usage_id,
            quantity: usage.quantity,
            parentAssemblyPartId: usage.parent_assembly_part_id,
            childPartId: usage.child_part_id,
            occurrenceName: usage.occurrence_name,
            referenceDesignator: usage.reference_designator,
            localTransform: usage.local_transform,
            sortOrder: usage.sort_order,
            rowVersion: usage.usage_row_version,
          })),
          pins: [],
        },
        revisionsByPartId: {
          [root!.partId]: { releaseNodeId: root!.releaseNodeId, revisionNumber: root!.revisionNumber },
        },
        missingPartIds: [],
        unavailableReason: null,
      }
    },
  })

  const frozen = !!root && query.data?.state !== 'initial_open'

  const pinnedRevision = (partId: string): MasterNodeTreeRevisionRoute | null => {
    if (!frozen) return null
    if (root?.partId === partId) return { kind: 'node', nodeId: root.releaseNodeId }
    // Membership capture does not pin child files. Its own scoped Part detail
    // supplies the current file revision when that child is addressed.
    return part?.id === partId && part.currentReleaseId
      ? { kind: 'node', nodeId: part.currentReleaseId } : null
  }
  const inspect = (
    partId: string,
    occurrencePath: string | null,
    occurrenceAnchor?: MasterNodeTreeOccurrenceAnchor | null,
    displayOccurrenceAnchor?: MasterNodeTreeOccurrenceAnchor | null,
  ): boolean => {
    if (!root || query.data?.state !== 'captured') return false
    const requestEpoch = ++childReadEpoch.current
    if (partId !== root.partId) {
      if (!query.data.structure?.definitions.some((definition) => definition.partId === partId)) return false
    }
    const pin = pinnedRevision(partId)
    if ((!pin || pin.kind !== 'node') && partId !== root?.partId && readPart) {
      setChosenRoot(root)
      setLocalSelection({
        partId,
        occurrenceAnchor: occurrenceAnchor ?? (query.data?.structure
          ? masterNodeTreeOccurrenceAnchor(query.data.structure, occurrencePath) : null),
        displayOccurrenceAnchor,
      })
      void queryClient.fetchQuery({ queryKey: partTreeKey(partId), queryFn: ({ signal }) => readPart(partId, signal) })
        .then((child) => {
          if (requestEpoch !== childReadEpoch.current || latestProjectId.current !== projectId) return
          if (child.currentReleaseId) void open({ kind: 'node', partId, nodeId: child.currentReleaseId })
        })
        .catch(() => {
          if (requestEpoch === childReadEpoch.current && latestProjectId.current === projectId) {
            toast.error('This child’s files could not be loaded. Try again.')
          }
        })
      return true
    }
    if (!pin || pin.kind !== 'node') return false
    setChosenRoot(root)
    setLocalSelection({
      partId,
      occurrenceAnchor: occurrenceAnchor ?? (query.data?.structure
        ? masterNodeTreeOccurrenceAnchor(query.data.structure, occurrencePath)
        : null),
      displayOccurrenceAnchor,
    })
    // A saved path belongs to this local graph, not the live Product Structure.
    void open({ kind: 'node', partId, nodeId: pin.nodeId,
      ...(partId === root?.partId && root.occurrenceOrigin ? { occurrenceOrigin: root.occurrenceOrigin } : {}),
    })
    return true
  }
  const selectRevision = (next: MasterNodeTreeRevisionRoute) => {
    childReadEpoch.current += 1
    if (root && part?.id !== root.partId) return false
    setChosenRoot(snapshotRoot(part, next, occurrenceOrigin))
    setLocalSelection(null)
    return true
  }
  const selectRootRevision = (
    rootPart: MasterNodeTreePartAggregate,
    next: MasterNodeTreeRevisionRoute,
    selection: {
      partId: string
      occurrenceAnchor: MasterNodeTreeOccurrenceAnchor | null
      displayOccurrenceAnchor?: MasterNodeTreeOccurrenceAnchor | null
    } | null,
  ) => {
    childReadEpoch.current += 1
    const nextRoot = snapshotRoot(rootPart, next)
    setChosenRoot(nextRoot)
    setPendingRootAddress(nextRoot)
    setParentReturn(null)
    setLocalSelection(selection ? {
      ...selection,
      displayOccurrenceAnchor: selection.displayOccurrenceAnchor ?? selection.occurrenceAnchor,
    } : null)
  }
  const viewPartHistory = () => {
    childReadEpoch.current += 1
    if (!root || !part || root.partId === part.id) return
    const pin = pinnedRevision(part.id)
    if (!pin || pin.kind !== 'node') return
    setParentReturn({ ...root, historyPartId: part.id })
    setChosenRoot(snapshotRoot(part, pin, occurrenceOrigin))
    setLocalSelection(null)
    void open({ kind: 'node', partId: part.id, nodeId: pin.nodeId })
  }
  const returnToParent = () => {
    childReadEpoch.current += 1
    if (!parentReturn) return
    setChosenRoot(parentReturn)
    setParentReturn(null)
    setLocalSelection(null)
    void open({ kind: 'node', partId: parentReturn.partId, nodeId: parentReturn.releaseNodeId,
      ...(parentReturn.occurrenceOrigin ? { occurrenceOrigin: parentReturn.occurrenceOrigin } : {}),
    })
  }

  const resolvedLocalSelection = root && localSelection && query.data?.structure
    ? (() => {
        const definitionExists = query.data.structure.definitions.some(
          (definition) => definition.partId === localSelection.partId,
        )
        if (!definitionExists) {
          return {
            partId: root.partId,
            occurrencePath: null,
            definitionSelectionIntent: true as const,
          }
        }
        if (!localSelection.occurrenceAnchor) {
          return {
            partId: localSelection.partId,
            occurrencePath: null,
            definitionSelectionIntent: true as const,
          }
        }
        const occurrencePath = resolveMasterNodeTreeOccurrenceAnchor(
          query.data.structure,
          localSelection.occurrenceAnchor,
        )
        return occurrencePath ? {
          partId: localSelection.partId,
          occurrencePath,
        } : {
          partId: root.partId,
          occurrencePath: null,
          definitionSelectionIntent: true as const,
        }
      })()
    : null

  return {
    active: frozen,
    root: frozen ? root : null,
    selection: resolvedLocalSelection,
    selectionAnchor: root && localSelection ? {
      partId: localSelection.partId,
      occurrenceAnchor: localSelection.displayOccurrenceAnchor
        ?? localSelection.occurrenceAnchor,
    } : null,
    status: query.status,
    error: query.error,
    structure: frozen ? query.data?.structure ?? null : null,
    snapshotState: root ? query.data?.state ?? null : null,
    unavailableReason: query.data?.unavailableReason ?? null,
    revisionsByPartId: root ? query.data?.revisionsByPartId : undefined,
    pinnedRevision,
    inspect,
    selectRevision,
    selectRootRevision,
    clear: () => {
      childReadEpoch.current += 1
      setChosenRoot(null)
      setParentReturn(null)
      setLocalSelection(null)
      setPendingRootAddress(null)
    },
    navigation: root || parentReturn ? {
      label: root?.label ?? null,
      parentLabel: parentReturn?.label ?? null,
      onViewPartHistory: root && part && part.id !== root.partId && localSelection?.partId !== null ? viewPartHistory : null,
      onReturnToParent: parentReturn ? returnToParent : null,
    } : null,
    revisionSelectionLocked: !!root && !!part && part.id !== root.partId,
    refetch: query.refetch,
  }
}
