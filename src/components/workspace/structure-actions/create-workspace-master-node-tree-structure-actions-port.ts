import type {
  MasterNodeTreeActionCapability,
  MasterNodeTreeOccurrenceFacts,
  MasterNodeTreeStructureActionContext,
  MasterNodeTreeStructureActionIntent,
  MasterNodeTreeStructureActionsPort,
} from '@/features/master-node-tree'
import type { ManualPartReuseAddContext, PartMenuActionId, PartTreeRowModel } from '@/features/parts'

type PlacementMenuAction = Extract<
  PartMenuActionId,
  'move-to-assembly' | 'remove-from-assembly'
>

export interface WorkspaceMasterNodeTreeStructureActionControllers {
  manualReuse: {
    openAdd: (context?: ManualPartReuseAddContext) => void
    runMenuAction: (action: PlacementMenuAction, target: PartTreeRowModel) => boolean
    openUseRevision: (target: PartTreeRowModel) => boolean
  }
  nodes: {
    edit: (partId: string, occurrence?: MasterNodeTreeOccurrenceFacts) => void
  }
}

export interface WorkspaceMasterNodeTreeOccurrenceRow {
  row: PartTreeRowModel
  structureVersion: string
}

export interface CreateWorkspaceMasterNodeTreeStructureActionsPortInput {
  capabilities: (
    context: MasterNodeTreeStructureActionContext,
  ) => readonly MasterNodeTreeActionCapability[]
  controllers: WorkspaceMasterNodeTreeStructureActionControllers
  /**
   * Resolve only against the latest authorized Product Structure projection.
   * Return null when the structure version or exact occurrence does not match.
   */
  resolveOccurrenceRow: (
    facts: MasterNodeTreeOccurrenceFacts,
  ) => WorkspaceMasterNodeTreeOccurrenceRow | null
  reportUnavailable: (message: string) => void
}

const OCCURRENCE_CHANGED_REASON = 'That place moved. Refresh and try again.'
const ACTION_UNAVAILABLE_REASON = 'That action is no longer available.'

function exactOccurrenceRow(
  facts: MasterNodeTreeOccurrenceFacts,
  resolution: WorkspaceMasterNodeTreeOccurrenceRow | null,
): PartTreeRowModel | null {
  if (!resolution || resolution.structureVersion !== facts.structureVersion) return null
  const { row } = resolution
  if (row.rowKey !== facts.occurrencePath
    || row.parentRowKey !== facts.parentOccurrencePath
    || row.node.id !== facts.partId
    || row.node.parentPartId !== facts.parentPartId
    || row.node.usageId !== facts.usageId
    || row.node.usageRowVersion !== facts.rowVersion
    || row.node.sortOrder !== facts.sortOrder) return null
  return row
}

function placementMenuAction(
  intent: Extract<MasterNodeTreeStructureActionIntent, { scope: 'occurrence' }>,
): PlacementMenuAction | null {
  switch (intent.action) {
    case 'move-occurrence':
      return 'move-to-assembly'
    case 'remove-occurrence':
      return 'remove-from-assembly'
    default:
      return null
  }
}

export function createWorkspaceMasterNodeTreeStructureActionsPort({
  capabilities,
  controllers,
  resolveOccurrenceRow,
  reportUnavailable,
}: CreateWorkspaceMasterNodeTreeStructureActionsPortInput): MasterNodeTreeStructureActionsPort {
  return {
    capabilities,
    reportUnavailable,
    execute: (intent) => {
      if (intent.scope === 'project') {
        const occurrenceContext = intent.occurrenceContext ? [...intent.occurrenceContext] : undefined
        if (intent.action === 'use-existing' && intent.defaultParentPartId) {
          controllers.manualReuse.openAdd({
            initialIntent: 'existing',
            defaultParentPartId: intent.defaultParentPartId,
            occurrenceContext,
          })
        } else if (intent.action === 'create-definition' && intent.definitionKind && intent.defaultParentPartId) {
          controllers.manualReuse.openAdd({
            initialIntent: 'create',
            initialKind: intent.definitionKind,
            defaultParentPartId: intent.defaultParentPartId,
            ...(intent.parentIsFallback ? { parentIsFallback: true } : {}),
            occurrenceContext,
          })
        } else if (intent.action === 'use-existing') {
          // Use existing component has no kind to choose, only a parent.
          reportUnavailable('Pick a parent first.')
        } else {
          reportUnavailable('Choose what to add and where.')
        }
        return
      }
      if (intent.scope === 'definition') {
        if (intent.occurrence && !exactOccurrenceRow(
          intent.occurrence,
          resolveOccurrenceRow(intent.occurrence),
        )) {
          reportUnavailable(OCCURRENCE_CHANGED_REASON)
          return
        }
        if (intent.occurrence) controllers.nodes.edit(intent.partId, intent.occurrence)
        else controllers.nodes.edit(intent.partId)
        return
      }
      const row = exactOccurrenceRow(
        intent.occurrence,
        resolveOccurrenceRow(intent.occurrence),
      )
      if (!row) {
        reportUnavailable(OCCURRENCE_CHANGED_REASON)
        return
      }
      if (intent.action === 'use-revision') {
        if (!controllers.manualReuse.openUseRevision(row)) reportUnavailable(ACTION_UNAVAILABLE_REASON)
        return
      }
      const menuAction = placementMenuAction(intent)
      if (!menuAction) {
        reportUnavailable(ACTION_UNAVAILABLE_REASON)
        return
      }
      const handled = controllers.manualReuse.runMenuAction(menuAction, row)
      if (!handled) reportUnavailable(ACTION_UNAVAILABLE_REASON)
    },
  }
}
