import {
  createOccurrenceActionIntent,
  createProjectActionIntent,
} from './intents'
import { resolveMasterNodeTreeOccurrenceFacts } from './occurrence'
import type {
  MasterNodeTreeActionId,
  MasterNodeTreeStructureActionContext,
  MasterNodeTreeStructureActionExecution,
  MasterNodeTreeStructureActionIntent,
  MasterNodeTreeStructureActionsPort,
} from './types'

const UNAVAILABLE_REASON = 'That action is no longer available.'

function intentFor(
  action: MasterNodeTreeActionId,
  context: MasterNodeTreeStructureActionContext,
): MasterNodeTreeStructureActionIntent | MasterNodeTreeStructureActionExecution {
  if (action === 'create-definition') {
    if (!context.createDefinition) {
      return { status: 'unavailable', reason: 'Choose what to add and where.' }
    }
    return createProjectActionIntent(action, context.projectId, context.createDefinition)
  }
  if (action === 'use-existing') {
    if (!context.placeExisting) return { status: 'unavailable', reason: UNAVAILABLE_REASON }
    return createProjectActionIntent(action, context.projectId, context.placeExisting)
  }
  const definition = context.definition
  if (!definition) {
    return { status: 'unavailable', reason: 'Select a definition to use this action.' }
  }

  if (action === 'edit-node') {
    if (context.occurrencePath && definition.partId !== context.structure.rootPartId) {
      const resolution = resolveMasterNodeTreeOccurrenceFacts(context.structure, {
        partId: definition.partId,
        occurrencePath: context.occurrencePath,
      })
      if (resolution.status === 'unavailable') return resolution
      return { scope: 'definition', action, partId: definition.partId, occurrence: resolution.facts }
    }
    return { scope: 'definition', action, partId: definition.partId }
  }

  const result = createOccurrenceActionIntent(action, context.structure, {
    partId: definition.partId,
    occurrencePath: context.occurrencePath,
  })
  return result.status === 'ready' ? result.intent : result
}

/**
 * Runs a pressed action. A refusal here (the action no longer offered, or a
 * place the structure no longer resolves) is said through the port, so a
 * press never does nothing in silence (principle 13).
 */
export async function executeMasterNodeTreeStructureAction(
  port: MasterNodeTreeStructureActionsPort,
  action: MasterNodeTreeActionId,
  context: MasterNodeTreeStructureActionContext,
): Promise<MasterNodeTreeStructureActionExecution> {
  const capability = port.capabilities(context).find((candidate) => (
    candidate.id === action && candidate.visible
  ))
  if (!capability || capability.availability !== 'enabled') {
    const reason = capability?.disabledReason ?? UNAVAILABLE_REASON
    port.reportUnavailable?.(reason)
    return { status: 'unavailable', reason }
  }

  const intent = intentFor(action, context)
  if ('status' in intent) {
    if (intent.status === 'unavailable') port.reportUnavailable?.(intent.reason)
    return intent
  }
  await port.execute(intent)
  return { status: 'executed' }
}
