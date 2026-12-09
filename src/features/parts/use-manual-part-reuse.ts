import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useRef, useState } from 'react'

import { partTreeKey, projectPartsKey, projectTreeKey } from '@/features/_shared'

import {
  executeManualStructureOperationRuntime,
  previewManualStructureOperationRuntime,
} from './manual-reuse-runtime-client'
import type {
  ManualStructureOperationItem,
  ManualStructureOperationPreview,
  ManualStructureOperationResult,
} from './manual-reuse-runtime-client'
import { newPartCommandIdentity } from './part-runtime-client'
import type { PartCommandIdentity } from './types'

export interface ManualPartReuseAddContext {
  defaultParentPartId?: string
  /**
   * The door opened with nothing selected, so `defaultParentPartId` is only the
   * project's master as a fallback: the create window's parent starts empty
   * (R338).
   */
  parentIsFallback?: boolean
  /** New part or New sub-assembly (create), or Use existing component (existing). */
  initialIntent?: 'create' | 'existing'
  initialKind?: 'part' | 'assembly'
  initialFileIds?: string[]
  occurrenceContext?: string[]
}

export interface ManualStructurePrepareInput {
  title: string
  items: ManualStructureOperationItem[]
  occurrenceContext?: string[] | null
}

export interface PreparedManualStructureOperation extends ManualStructurePrepareInput {
  preview: ManualStructureOperationPreview
  identity: PartCommandIdentity
}

export interface ManualStructureOperationSummary {
  operation: PreparedManualStructureOperation
  result: ManualStructureOperationResult
}

/** A preview whose window was closed while it was on its way (R83). */
class ManualStructureAbandonedError extends Error {
  constructor() {
    super('The window was closed.')
    this.name = 'ManualStructureAbandonedError'
  }
}

/**
 * The operations protocol behind the structure windows (contract §4.1): a
 * preview, then the execute of that preview's plan under one command
 * identity. Each window words its own refusals and re-reads the tree.
 */
export function useManualPartReuse({
  projectId,
  onResult,
}: {
  projectId: string | undefined
  onResult?: (
    result: ManualStructureOperationResult,
    previousStructureVersion: string,
    operation: PreparedManualStructureOperation,
  ) => void
}) {
  const queryClient = useQueryClient()
  const [addContext, setAddContext] = useState<ManualPartReuseAddContext | null>(null)
  const [catalogOpen, setCatalogOpen] = useState(false)
  const [preparedOperation, setPreparedOperation] = useState<PreparedManualStructureOperation | null>(null)
  const [operationSummary, setOperationSummary] = useState<ManualStructureOperationSummary | null>(null)
  // Cancel overtakes a send: an answer that comes back after its window
  // closed is dropped, and only the tree reads what the command did.
  const generation = useRef(0)

  const previewMutation = useMutation({
    mutationFn: (input: ManualStructurePrepareInput) =>
      previewManualStructureOperationRuntime({
        projectId: projectId!,
        items: input.items,
        occurrenceContext: input.occurrenceContext,
      }),
  })

  const executeMutation = useMutation({
    mutationFn: ({ operation }: { operation: PreparedManualStructureOperation }) => executeManualStructureOperationRuntime({
      projectId: projectId!,
      items: operation.items,
      occurrenceContext: operation.occurrenceContext,
      preview: operation.preview,
      identity: operation.identity,
    }),
  })

  const invalidateResult = useCallback(async (result: ManualStructureOperationResult) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: projectTreeKey(projectId ?? '') }),
      queryClient.invalidateQueries({ queryKey: projectPartsKey(projectId ?? '') }),
      queryClient.invalidateQueries({ queryKey: ['project-view-catalog'] }),
      queryClient.invalidateQueries({ queryKey: ['project-view-details'] }),
      ...[...new Set([
        ...result.affectedDefinitionIds,
        ...result.affectedParentIds,
      ])].map((partId) => (
        queryClient.invalidateQueries({ queryKey: partTreeKey(partId) })
      )),
    ])
  }, [projectId, queryClient])

  const finishOperation = useCallback(async (
    operation: PreparedManualStructureOperation,
    result: ManualStructureOperationResult,
  ) => {
    await invalidateResult(result)
    setPreparedOperation(null)
    setOperationSummary({ operation, result })
    setAddContext(null)
    setCatalogOpen(false)
    onResult?.(result, operation.preview.structureVersion, operation)
  }, [invalidateResult, onResult])

  const prepare = useCallback(async (input: ManualStructurePrepareInput) => {
    const started = generation.current
    executeMutation.reset()
    const preview = await previewMutation.mutateAsync(input)
    if (generation.current !== started) throw new ManualStructureAbandonedError()
    setOperationSummary(null)
    const identity = newPartCommandIdentity()
    const operation: PreparedManualStructureOperation = {
      ...input,
      preview,
      identity,
    }
    setPreparedOperation(operation)
    return operation
  }, [executeMutation, previewMutation])

  const executePrepared = useCallback(async (
    operation: PreparedManualStructureOperation,
  ) => {
    const started = generation.current
    const result = await executeMutation.mutateAsync({ operation })
    if (generation.current !== started) {
      await invalidateResult(result)
      return result
    }
    await finishOperation(operation, result)
    return result
  }, [executeMutation, finishOperation, invalidateResult])

  /** Reads the project's structure again, so a refused command's next try
   * starts from what the server holds. */
  const rereadStructure = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: projectTreeKey(projectId ?? '') })
  }, [projectId, queryClient])

  const closePrepared = useCallback(() => {
    previewMutation.reset()
    executeMutation.reset()
    setPreparedOperation(null)
  }, [executeMutation, previewMutation])

  const closeAll = useCallback(() => {
    closePrepared()
    setOperationSummary(null)
    setAddContext(null)
    setCatalogOpen(false)
  }, [closePrepared])

  const closeOperationSummary = useCallback(() => {
    setOperationSummary(null)
  }, [])

  /** Cancel or Escape while a send is on its way: the window closes now. */
  const abandon = useCallback(() => {
    generation.current += 1
    closeAll()
  }, [closeAll])

  const openAdd = useCallback((context: ManualPartReuseAddContext = {}) => {
    closeAll()
    setAddContext(context)
  }, [closeAll])

  const openCatalog = useCallback(() => {
    closeAll()
    setCatalogOpen(true)
  }, [closeAll])

  return {
    addContext,
    catalogOpen,
    preparedOperation,
    operationSummary,
    openAdd,
    openCatalog,
    closePrepared,
    closeOperationSummary,
    closeAll,
    abandon,
    rereadStructure,
    prepare,
    executePrepared,
    isPreviewing: previewMutation.isPending,
    isExecuting: executeMutation.isPending,
    error: (executeMutation.error ?? previewMutation.error) as Error | null,
  }
}

export type ManualPartReuseTool = ReturnType<typeof useManualPartReuse>
