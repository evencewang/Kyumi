import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { useFiles } from '@/hooks/use-files'
import {
  getProjectPermissionReason,
  partTreeKey,
  projectPartsKey,
  projectPermissionReasonIfKnown,
  projectTreeKey,
  useProjectPermissionContext,
} from '@/features/_shared'
import {
  projectMasterNodeTreeActionCapabilities,
  type MasterNodeTreeActionId,
  type MasterNodeTreeInput,
  type MasterNodeTreeOccurrenceFacts,
  type MasterNodeTreeRenameNode,
  type MasterNodeTreeSelection,
  type MasterNodeTreeStructureActionContext,
  type MasterNodeTreeStructureActionsPort,
} from '@/features/master-node-tree'
import {
  PartNameDialog,
  partMenuItems,
  partTreeRows,
  ungroupedFiles,
  useManualReuseWorkspaceController,
  updateNodeRuntime,
  usePartTool,
  useProjectParts,
  type CreatedNodeRegion,
  type EditNodeTarget,
  type PartMenuGates,
  type PartTreeTool,
  type PlacementRemoved,
} from '@/features/parts'

import { createWorkspaceMasterNodeTreeStructureActionsPort } from './create-workspace-master-node-tree-structure-actions-port'
import { MasterNodeTreeStructureActionSurfaces } from './MasterNodeTreeStructureActionSurfaces'

interface WorkspaceMasterNodeTreeActionNavigation {
  open: (location: {
    kind: 'parts'
    selectedPartId?: string
    selectedOccurrence?: string
  }) => boolean | Promise<boolean>
}

interface UseWorkspaceMasterNodeTreeStructureActionsInput {
  projectId: string
  selection: MasterNodeTreeSelection
  structureRead: Pick<
    PartTreeTool,
    'nodes' | 'productStructure' | 'projectionError' | 'refetch' | 'status'
  >
  navigation: WorkspaceMasterNodeTreeActionNavigation
}

export interface WorkspaceMasterNodeTreeStructureActions {
  browseActions: {
    authoritativeFocus: { rowKey: string; requestKey: number } | null
    /** The region a node born in the create window opens its card on (R338). */
    createdNodeRegion: CreatedNodeRegion | null
    feedback: { id: number; message: string } | null
    onAuthoritativeFocusHandled: (requestKey: number) => void
    projectId: string
    port: MasterNodeTreeStructureActionsPort
  } | undefined
  clearFeedback: () => void
  sideCardActions: {
    structure: MasterNodeTreeInput
    port: MasterNodeTreeStructureActionsPort
    rename: MasterNodeTreeRenameNode
  } | undefined
  projectFileFormation: {
    disabledReason: string | undefined
    open: (fileId: string) => boolean
  }
  projectIntake: {
    fileCount: number
    unassignedFileCount: number
    createOrAttach: {
      disabledReason: string | undefined
      open: () => void
    }
  }
  surfaces: ReactNode
}

export function useWorkspaceMasterNodeTreeStructureActions({
  projectId,
  selection,
  structureRead,
  navigation,
}: UseWorkspaceMasterNodeTreeStructureActionsInput): WorkspaceMasterNodeTreeStructureActions {
  const permissionContext = useProjectPermissionContext()
  const filesRead = useFiles(projectId)
  const files = useMemo(() => filesRead.data ?? [], [filesRead.data])
  const projectParts = useProjectParts(projectId)
  const selectedPart = usePartTool(selection.partId ?? undefined, {
    active: Boolean(selection.partId),
  })
  const membershipParts = useMemo(() => {
    const listed = projectParts.data ?? []
    const detailed = selectedPart.part
    return detailed && !listed.some((part) => part.id === detailed.id)
      ? [...listed, detailed]
      : listed
  }, [projectParts.data, selectedPart.part])

  const canCreate = permissionContext.can('part.create')
  const canPlace = permissionContext.can('part.place')
  const canEditMembers = permissionContext.can('part.edit_members')
  const canMove = permissionContext.can('part.move')
  const canRemove = permissionContext.can('part.remove')
  const canWriteFiles = permissionContext.can('files.write')

  const feedbackSequence = useRef(0)
  const feedbackTimer = useRef<number | null>(null)
  const [feedbackState, setFeedbackState] = useState<{
    projectId: string
    notice: { id: number; message: string } | null
  }>({ projectId, notice: null })
  if (feedbackState.projectId !== projectId) {
    setFeedbackState({ projectId, notice: null })
  }
  const clearFeedback = useCallback(() => {
    if (feedbackTimer.current !== null) {
      window.clearTimeout(feedbackTimer.current)
      feedbackTimer.current = null
    }
    setFeedbackState((current) => current.notice === null && current.projectId === projectId
      ? current
      : { projectId, notice: null })
  }, [projectId])
  const reportFeedback = useCallback((message: string) => {
    if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current)
    feedbackSequence.current += 1
    const id = feedbackSequence.current
    setFeedbackState({
      projectId,
      notice: { id, message },
    })
    feedbackTimer.current = window.setTimeout(() => {
      setFeedbackState((current) => current.notice?.id === id
        ? { projectId, notice: null }
        : current)
      feedbackTimer.current = null
    }, 5000)
  }, [projectId])
  const reportPlacementRemoved = useCallback((
    { partName, parentName, lastPlace }: PlacementRemoved,
    removed: { partId: string; occurrenceKey: string },
  ) => {
    // A selected removed use (or one of its descendants) no longer has a
    // route. Clear only that selection so the refreshed stage can show the
    // completion notice; another selected use stays where it is.
    const removedSelection = selection.occurrencePath
      ? selection.occurrencePath === removed.occurrenceKey
        || selection.occurrencePath.startsWith(`${removed.occurrenceKey}.`)
      : selection.partId === removed.partId
    if (removedSelection) void navigation.open({ kind: 'parts' })
    // At its last place the node itself goes (R76, R243).
    reportFeedback(lastPlace ? `${partName} deleted` : `Removed from ${parentName}`)
  }, [navigation, reportFeedback, selection.occurrencePath, selection.partId])
  useEffect(() => () => {
    if (feedbackTimer.current !== null) window.clearTimeout(feedbackTimer.current)
  }, [projectId])

  const reportUnavailable = useCallback((message: string) => {
    toast.error(message)
  }, [])
  const onOpenOccurrence = useCallback((partId: string, occurrenceKey: string) => (
    navigation.open({
      kind: 'parts',
      selectedPartId: partId,
      selectedOccurrence: occurrenceKey,
    })
  ), [navigation])
  const treeStatus = structureRead.projectionError ? 'error' : structureRead.status
  const manualReuse = useManualReuseWorkspaceController({
    projectId,
    productStructure: structureRead.productStructure,
    nodes: structureRead.nodes,
    selectedRowKey: selection.occurrencePath,
    treeStatus,
    permissions: {
      canCreate,
      createReason: projectPermissionReasonIfKnown('part.create'),
      canPlace,
      placeReason: projectPermissionReasonIfKnown('part.place'),
      canEditMembers,
      editMembersReason: projectPermissionReasonIfKnown('part.edit_members'),
      canUploadFiles: canWriteFiles,
      uploadFilesReason: projectPermissionReasonIfKnown('files.write'),
      canMove,
      moveReason: projectPermissionReasonIfKnown('part.move'),
      canRemove,
      removeReason: projectPermissionReasonIfKnown('part.remove'),
    },
    onOpenOccurrence,
    onReportUnavailable: reportUnavailable,
    onPlacementRemoved: reportPlacementRemoved,
  })

  const [editNode, setEditNode] = useState<EditNodeTarget | null>(null)
  const openEditNode = useCallback((partId: string, occurrence?: MasterNodeTreeOccurrenceFacts) => {
    if (!canEditMembers) {
      reportUnavailable('You do not have permission to edit this node.')
      return
    }
    const read = structureRead.productStructure
    const definition = read?.definitions.find((candidate) => candidate.partId === partId)
    const usage = occurrence && read?.usages.find((candidate) => candidate.usageId === occurrence.usageId)
    if (!read || !definition || (occurrence && (!usage || usage.rowVersion !== occurrence.rowVersion))) {
      reportUnavailable('That place moved. Refresh and try again.')
      return
    }
    const parent = usage && read.definitions.find((candidate) => candidate.partId === usage.parentAssemblyPartId)
    setEditNode({
      partId: definition.partId,
      name: definition.name,
      partNumber: definition.partNumber,
      kind: definition.partId === read.rootPartId
        ? 'master'
        : definition.kind === 'assembly' ? 'component' : 'part',
      ...(usage && occurrence ? {
        placement: {
          usageId: usage.usageId,
          quantity: usage.quantity,
          rowVersion: occurrence.rowVersion,
          identityVersion: definition.identityVersion,
          parentPartId: usage.parentAssemblyPartId,
          parentName: parent?.name ?? 'Parent assembly',
          usagePath: [...occurrence.usagePath],
        },
      } : {}),
    })
  }, [canEditMembers, reportUnavailable, structureRead.productStructure])
  // The side card head's rename (01a): Edit node's save with the name alone,
  // the part number sent back unchanged, and the same reads refreshed.
  const queryClient = useQueryClient()
  const productStructure = structureRead.productStructure
  const renameOperation = useRef<{ key: string; id: string } | null>(null)
  const renameNode = useCallback<MasterNodeTreeRenameNode>(async ({ partId, name }) => {
    if (!canEditMembers) throw new Error('You do not have permission to edit this node.')
    const definition = productStructure?.definitions.find((candidate) => candidate.partId === partId)
    if (!definition) throw new Error('That node moved. Refresh and try again.')
    // The same change keeps its operation id, so a retry is the same command.
    const key = JSON.stringify([partId, name, definition.partNumber])
    if (renameOperation.current?.key !== key) renameOperation.current = { key, id: crypto.randomUUID() }
    await updateNodeRuntime({
      partId,
      name,
      partNumber: definition.partNumber,
      operationId: renameOperation.current.id,
    })
    renameOperation.current = null
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: projectTreeKey(projectId) }),
      queryClient.invalidateQueries({ queryKey: projectPartsKey(projectId) }),
      queryClient.invalidateQueries({ queryKey: partTreeKey(partId) }),
      queryClient.invalidateQueries({ queryKey: ['project-view-catalog'] }),
      queryClient.invalidateQueries({ queryKey: ['project-view-details'] }),
    ])
  }, [canEditMembers, productStructure, projectId, queryClient])
  const rowsByKey = useMemo(() => new Map(
    partTreeRows(structureRead.nodes, new Set()).map((row) => [row.rowKey, row]),
  ), [structureRead.nodes])
  const resolveOccurrenceRow = useCallback((facts: MasterNodeTreeOccurrenceFacts) => {
    const structure = structureRead.productStructure
    const row = rowsByKey.get(facts.occurrencePath)
    return structure && row
      ? { row, structureVersion: structure.structureVersion }
      : null
  }, [rowsByKey, structureRead.productStructure])

  const grantedPermissionKeys = useMemo(() => {
    const granted = new Set(permissionContext.permissions)
    for (const permission of [
      'part.create',
      'part.place',
      'part.move',
      'part.remove',
      'part.edit_usage',
      'part.edit_members',
    ]) {
      if (permissionContext.can(permission)) granted.add(permission)
    }
    return [...granted]
  }, [permissionContext])
  const permissionDeniedReasons = useMemo(() => Object.fromEntries(
    [
      'part.create',
      'part.place',
      'part.move',
      'part.remove',
      'part.edit_usage',
      'part.edit_members',
    ].map((permission) => [
      permission,
      getProjectPermissionReason(permission),
    ]),
  ), [])

  const capabilities = useCallback((context: MasterNodeTreeStructureActionContext) => {
    const commandDisabledReasons: Partial<Record<MasterNodeTreeActionId, string>> = {}
    const contextDisabledReasons: Partial<Record<MasterNodeTreeActionId, string>> = {}
    if (manualReuse.addDisabledReason) {
      commandDisabledReasons['create-definition'] = manualReuse.addDisabledReason
    }
    if (!manualReuse.menuGates.move.can) {
      commandDisabledReasons['move-occurrence'] = manualReuse.menuGates.move.reason ?? 'This place cannot be moved right now.'
    }
    if (!manualReuse.menuGates.remove.can) {
      commandDisabledReasons['remove-occurrence'] = manualReuse.menuGates.remove.reason ?? 'This place cannot be removed right now.'
    }

    const occurrenceRow = context.occurrencePath
      ? rowsByKey.get(context.occurrencePath)
      : undefined
    const row = occurrenceRow ?? (context.definition
      ? [...rowsByKey.values()].find((candidate) => (
          candidate.node.id === context.definition?.partId
          && candidate.node.parentPartId === null
        )) ?? [...rowsByKey.values()].find((candidate) => (
          candidate.node.id === context.definition?.partId
        ))
      : undefined)
    if (row) {
      const gates: PartMenuGates = {
        manualReuse: manualReuse.menuGates,
      }
      const entries = new Map(partMenuItems(row, gates).map((entry) => [entry.id, entry]))
      const mapReason = (
        action: MasterNodeTreeActionId,
        menuAction: Parameters<typeof entries.get>[0],
      ) => {
        const reason = entries.get(menuAction)?.disabledReason
        if (!reason) return
        if (row.node.parentPartId === null) contextDisabledReasons[action] = reason
        else commandDisabledReasons[action] = reason
      }
      mapReason('move-occurrence', 'move-to-assembly')
      mapReason('remove-occurrence', 'remove-from-assembly')
    }

    return projectMasterNodeTreeActionCapabilities({
      revision: context.revision,
      partKind: context.definition?.kind ?? 'part',
      hasDefinition: context.definition !== null,
      hasOccurrence: Boolean(occurrenceRow && occurrenceRow.node.parentPartId !== null),
      grantedPermissionKeys,
      permissionDeniedReasons,
      contextDisabledReasons,
      commandDisabledReasons,
    })
  }, [
    grantedPermissionKeys,
    manualReuse.addDisabledReason,
    manualReuse.menuGates,
    permissionDeniedReasons,
    rowsByKey,
  ])

  const controllers = useMemo(() => ({
    manualReuse: {
      openAdd: manualReuse.openAdd,
      runMenuAction: manualReuse.runMenuAction,
      openUseRevision: manualReuse.openUseRevision,
    },
    nodes: {
      edit: openEditNode,
    },
  }), [manualReuse, openEditNode])
  const port = useMemo(() => createWorkspaceMasterNodeTreeStructureActionsPort({
    capabilities,
    controllers,
    resolveOccurrenceRow,
    reportUnavailable,
  }), [capabilities, controllers, reportUnavailable, resolveOccurrenceRow])

  const membershipFiles = useMemo(() => files.map((file) => ({
    id: file.id,
    name: file.name,
    fileType: file.file_type,
    currentVersionId: file.current_version_id ?? null,
  })), [files])
  const unassignedFiles = useMemo(
    () => ungroupedFiles(membershipFiles, membershipParts),
    [membershipFiles, membershipParts],
  )
  const createDisabledReason = manualReuse.createFromFilesDisabledReason

  const structure = structureRead.productStructure
  const authoritativeFocus = manualReuse.authoritativeTreeFocus
  return {
    browseActions: structure ? {
      authoritativeFocus,
      createdNodeRegion: manualReuse.createdNodeRegion,
      feedback: feedbackState.projectId === projectId ? feedbackState.notice : null,
      onAuthoritativeFocusHandled: manualReuse.acknowledgeAuthoritativeTreeFocus,
      projectId,
      port,
    } : undefined,
    clearFeedback,
    sideCardActions: structure ? { structure, port, rename: renameNode } : undefined,
    projectFileFormation: {
      disabledReason: createDisabledReason,
      open: (fileId) => {
        if (createDisabledReason) return false
        return manualReuse.openCreateFromFiles([fileId])
      },
    },
    projectIntake: {
      fileCount: files.length,
      unassignedFileCount: unassignedFiles.length,
      createOrAttach: {
        disabledReason: createDisabledReason,
        open: () => {
          if (createDisabledReason || unassignedFiles.length === 0) return
          manualReuse.openCreateFromFiles(unassignedFiles.map((file) => file.id))
        },
      },
    },
    surfaces: (
      <>
        <MasterNodeTreeStructureActionSurfaces
          unassignedFiles={unassignedFiles}
          manualReuse={manualReuse}
        />
        {editNode && structure ? (
          <PartNameDialog
            definitions={structure.definitions}
            key={editNode.partId}
            node={editNode}
            onClose={() => setEditNode(null)}
            projectId={projectId}
          />
        ) : null}
      </>
    ),
  }
}
