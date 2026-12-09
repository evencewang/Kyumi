import { executeMasterNodeTreeStructureAction } from './port'
import {
  masterNodeTreeMenuActions,
  masterNodeTreeMultiUseNotice,
  masterNodeTreePlacementImpactNotice,
} from './projection'
import type {
  MasterNodeTreeActionCapability,
  MasterNodeTreeRenameNode,
  MasterNodeTreeSideCardStructureActions,
  MasterNodeTreeStructureActionContext,
  MasterNodeTreeStructureActionDefinition,
  MasterNodeTreeStructureActionSet,
  MasterNodeTreeStructureActionsPort,
  MasterNodeTreeStructureInput,
} from './types'

interface CreateMasterNodeTreeSideCardStructureActionsInput {
  projectId: string
  port: MasterNodeTreeStructureActionsPort
  structure: MasterNodeTreeStructureInput
  definition: MasterNodeTreeStructureActionDefinition
  occurrencePath: string | null
  revision: 'current' | 'historical'
  rename?: MasterNodeTreeRenameNode
}

function actionSet(
  port: MasterNodeTreeStructureActionsPort,
  context: MasterNodeTreeStructureActionContext,
  include: (capability: MasterNodeTreeActionCapability) => boolean,
): MasterNodeTreeStructureActionSet {
  return {
    actions: port.capabilities(context).filter(include),
    onAction: (action) => {
      void executeMasterNodeTreeStructureAction(
        port,
        action,
        context,
      )
    },
  }
}

export function createMasterNodeTreeSideCardStructureActions({
  projectId,
  port,
  structure,
  definition,
  occurrencePath,
  revision,
  rename,
}: CreateMasterNodeTreeSideCardStructureActionsInput): MasterNodeTreeSideCardStructureActions {
  const baseContext: MasterNodeTreeStructureActionContext = {
    projectId,
    structure,
    definition,
    occurrencePath,
    revision,
  }
  const definitionActions = actionSet(
    port,
    baseContext,
    (capability) => capability.intentScope === 'definition',
  )

  return {
    definition: definitionActions,
    node: {
      actions: masterNodeTreeMenuActions('node', port.capabilities(baseContext), {
        master: definition.partId === structure.rootPartId,
      }),
      onAction: definitionActions.onAction,
    },
    occurrence: (selectedOccurrencePath: string) => actionSet(
      port,
      { ...baseContext, occurrencePath: selectedOccurrencePath },
      (capability) => capability.intentScope === 'occurrence',
    ),
    multiUseNotice: masterNodeTreeMultiUseNotice(definition),
    occurrenceMultiUseNotice: (path) => masterNodeTreePlacementImpactNotice(structure, path),
    ...(rename ? { rename: (name: string) => rename({ partId: definition.partId, name }) } : {}),
  }
}
