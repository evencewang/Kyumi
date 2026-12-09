import type {
  MasterNodeTreeInput,
  MasterNodeTreePartKind,
} from '../types'

export type MasterNodeTreeProjectActionId = 'create-definition' | 'use-existing'

export type MasterNodeTreeDefinitionActionId = 'edit-node'

export type MasterNodeTreeOccurrenceActionId =
  | 'move-occurrence'
  | 'remove-occurrence'
  | 'use-revision'

export type MasterNodeTreeActionId =
  | MasterNodeTreeProjectActionId
  | MasterNodeTreeDefinitionActionId
  | MasterNodeTreeOccurrenceActionId

export interface MasterNodeTreeProjectActionIntent {
  scope: 'project'
  action: MasterNodeTreeProjectActionId
  projectId: string
  /** The kind a New part or New sub-assembly tile fixed; absent for Use existing component. */
  definitionKind?: MasterNodeTreePartKind
  defaultParentPartId?: string
  occurrenceContext?: readonly string[]
  /** The stack opened with nothing selected, so the parent is only a fallback (R338). */
  parentIsFallback?: boolean
}

export interface MasterNodeTreeOccurrenceFacts {
  partId: string
  usageId: string
  usagePath: readonly string[]
  occurrencePath: string
  parentPartId: string
  parentOccurrencePath: string
  rowVersion: number
  structureVersion: string
  occurrenceName: string | null
  referenceDesignator: string | null
  localTransform: readonly number[]
  sortOrder: number
}

export type MasterNodeTreeOccurrenceResolution =
  | { status: 'ready'; facts: MasterNodeTreeOccurrenceFacts }
  | { status: 'unavailable'; reason: string }

interface MasterNodeTreeOccurrenceActionIntentBase {
  scope: 'occurrence'
  partId: string
  occurrence: MasterNodeTreeOccurrenceFacts
}

export type MasterNodeTreeOccurrenceActionIntent = MasterNodeTreeOccurrenceActionIntentBase & {
  action: MasterNodeTreeOccurrenceActionId
}

export type MasterNodeTreeOccurrenceIntentResult =
  | { status: 'ready'; intent: MasterNodeTreeOccurrenceActionIntent }
  | { status: 'unavailable'; reason: string }

/** A command on the node itself, wherever it is placed. */
export interface MasterNodeTreeDefinitionActionIntent {
  scope: 'definition'
  action: MasterNodeTreeDefinitionActionId
  partId: string
  occurrence?: MasterNodeTreeOccurrenceFacts
}

export type MasterNodeTreeStructureActionIntent =
  | MasterNodeTreeProjectActionIntent
  | MasterNodeTreeDefinitionActionIntent
  | MasterNodeTreeOccurrenceActionIntent

export interface MasterNodeTreeStructureActionDefinition {
  partId: string
  kind: MasterNodeTreePartKind
  name: string
  occurrenceCount: number
}

export interface MasterNodeTreeStructureActionContext {
  projectId: string
  structure: MasterNodeTreeStructureInput
  definition: MasterNodeTreeStructureActionDefinition | null
  occurrencePath: string | null
  revision: 'current' | 'historical'
  createDefinition?: {
    definitionKind: MasterNodeTreePartKind
    defaultParentPartId: string
    occurrenceContext: readonly string[]
    /** Nothing was selected, so the window's parent starts empty (R338). */
    parentIsFallback?: boolean
  }
  /** Where Use existing component places the node it picks (R216, R219). */
  placeExisting?: {
    defaultParentPartId: string
    occurrenceContext: readonly string[]
  }
}

export interface MasterNodeTreeStructureActionsPort {
  capabilities: (
    context: MasterNodeTreeStructureActionContext,
  ) => readonly MasterNodeTreeActionCapability[]
  execute: (
    intent: MasterNodeTreeStructureActionIntent,
  ) => void | Promise<void>
  /** Says why a pressed action did nothing, as the port's own refusals do. */
  reportUnavailable?: (reason: string) => void
}

export interface MasterNodeTreeStructureActionSet {
  actions: readonly MasterNodeTreeActionCapability[]
  onAction: (action: MasterNodeTreeActionId) => void
}

export interface MasterNodeTreeSideCardStructureActions {
  definition: MasterNodeTreeStructureActionSet
  /** The node menu's structure rows for the node and place the card shows. */
  node: MasterNodeTreeStructureActionSet
  occurrence: (
    occurrencePath: string,
  ) => MasterNodeTreeStructureActionSet
  multiUseNotice: string | null
  occurrenceMultiUseNotice?: (occurrencePath: string) => string | null
  /**
   * Renames the node the card shows in place (01a): the name only, its part
   * number unchanged. Offered exactly where Edit node is; it rejects with the
   * line to show when the save fails.
   */
  rename?: (name: string) => Promise<void>
}

/** The host's rename command for one node: the name only, the number kept (01a). */
export type MasterNodeTreeRenameNode = (input: { partId: string; name: string }) => Promise<void>

export type MasterNodeTreeStructureActionExecution =
  | { status: 'executed' }
  | { status: 'unavailable'; reason: string }

export type MasterNodeTreeActionAvailability = 'enabled' | 'disabled'
export type MasterNodeTreeActionReasonSource =
  | 'permission'
  | 'command-preview'
  | 'context'
  | 'unavailable'
  | null

export interface MasterNodeTreeActionCapability {
  id: MasterNodeTreeActionId
  label: string
  visible: boolean
  availability: MasterNodeTreeActionAvailability
  disabledReason: string | null
  reasonSource: MasterNodeTreeActionReasonSource
  requiredPermissionKeys: readonly string[]
  intentScope: 'project' | 'definition' | 'occurrence' | null
}

export interface MasterNodeTreeActionCapabilityInput {
  revision: 'current' | 'historical'
  partKind: MasterNodeTreePartKind
  hasDefinition: boolean
  hasOccurrence: boolean
  grantedPermissionKeys: readonly string[]
  permissionDeniedReasons?: Readonly<Record<string, string | undefined>>
  contextDisabledReasons?: Partial<Record<MasterNodeTreeActionId, string>>
  commandDisabledReasons?: Partial<Record<MasterNodeTreeActionId, string>>
}

export interface MasterNodeTreeOccurrenceTarget {
  partId: string
  occurrencePath: string | null
}

export interface MasterNodeTreeReusableDefinitionImpact {
  kind: MasterNodeTreePartKind
  name: string
  occurrenceCount: number
}

export type MasterNodeTreeStructureInput = MasterNodeTreeInput
