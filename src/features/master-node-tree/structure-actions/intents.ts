import { resolveMasterNodeTreeOccurrenceFacts } from './occurrence'
import type {
  MasterNodeTreeOccurrenceActionId,
  MasterNodeTreeOccurrenceIntentResult,
  MasterNodeTreeOccurrenceTarget,
  MasterNodeTreeProjectActionId,
  MasterNodeTreeProjectActionIntent,
  MasterNodeTreeStructureInput,
} from './types'

export function createProjectActionIntent(
  action: MasterNodeTreeProjectActionId,
  projectId: string,
  destination: {
    definitionKind?: MasterNodeTreeProjectActionIntent['definitionKind']
    defaultParentPartId: string
    occurrenceContext: readonly string[]
    parentIsFallback?: boolean
  },
): MasterNodeTreeProjectActionIntent {
  return { scope: 'project', action, projectId, ...destination }
}

export function createOccurrenceActionIntent(
  action: MasterNodeTreeOccurrenceActionId,
  input: MasterNodeTreeStructureInput,
  target: MasterNodeTreeOccurrenceTarget,
): MasterNodeTreeOccurrenceIntentResult {
  const resolution = resolveMasterNodeTreeOccurrenceFacts(input, target)
  if (resolution.status === 'unavailable') return resolution
  return {
    status: 'ready',
    intent: {
      scope: 'occurrence',
      action,
      partId: target.partId,
      occurrence: resolution.facts,
    },
  }
}
