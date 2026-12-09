import { parseOccurrencePath, serializeOccurrencePath } from '@/features/_shared'

import type {
  MasterNodeTreeOccurrenceFacts,
  MasterNodeTreeOccurrenceResolution,
  MasterNodeTreeOccurrenceTarget,
  MasterNodeTreeStructureInput,
} from './types'

const CHOOSE_OCCURRENCE_REASON = 'Pick a placement first.'
const STALE_OCCURRENCE_REASON = 'That place moved. Refresh and try again.'

export function resolveMasterNodeTreeOccurrenceFacts(
  input: MasterNodeTreeStructureInput,
  target: MasterNodeTreeOccurrenceTarget,
): MasterNodeTreeOccurrenceResolution {
  if (target.occurrencePath === null) {
    return { status: 'unavailable', reason: CHOOSE_OCCURRENCE_REASON }
  }

  const usagePath = parseOccurrencePath(target.occurrencePath)
  if (!usagePath || usagePath.length === 0) {
    return { status: 'unavailable', reason: CHOOSE_OCCURRENCE_REASON }
  }

  let currentPartId = input.rootPartId
  let selectedUsage: (typeof input.usages)[number] | null = null
  for (const usageId of usagePath) {
    const usage = input.usages.find((candidate) => candidate.usageId === usageId)
    if (!usage || usage.parentAssemblyPartId !== currentPartId) {
      return { status: 'unavailable', reason: STALE_OCCURRENCE_REASON }
    }
    selectedUsage = usage
    currentPartId = usage.childPartId
  }

  if (!selectedUsage || currentPartId !== target.partId) {
    return { status: 'unavailable', reason: STALE_OCCURRENCE_REASON }
  }

  const facts: MasterNodeTreeOccurrenceFacts = {
    partId: target.partId,
    usageId: selectedUsage.usageId,
    usagePath,
    occurrencePath: serializeOccurrencePath(usagePath),
    parentPartId: selectedUsage.parentAssemblyPartId,
    parentOccurrencePath: serializeOccurrencePath(usagePath.slice(0, -1)),
    rowVersion: selectedUsage.rowVersion,
    structureVersion: input.structureVersion,
    occurrenceName: selectedUsage.occurrenceName,
    referenceDesignator: selectedUsage.referenceDesignator,
    localTransform: selectedUsage.localTransform,
    sortOrder: selectedUsage.sortOrder,
  }

  return { status: 'ready', facts }
}
