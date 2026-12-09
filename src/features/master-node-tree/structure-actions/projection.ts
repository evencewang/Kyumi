import { parseOccurrencePath } from '@/features/_shared'

import type {
  MasterNodeTreeActionCapability,
  MasterNodeTreeActionCapabilityInput,
  MasterNodeTreeActionId,
  MasterNodeTreeReusableDefinitionImpact,
  MasterNodeTreeStructureInput,
} from './types'

const OCCURRENCE_REASON = 'Pick a placement first.'

interface ActionDescriptor {
  id: MasterNodeTreeActionId
  label: string
  scope: MasterNodeTreeActionCapability['intentScope']
  permissionKeys: readonly string[]
  requiresDefinition?: boolean
  requiresOccurrence?: boolean
  /** Drawn and dead, with no reason, until the track that builds it lands. */
  pending?: boolean
}

const ACTIONS: readonly ActionDescriptor[] = [
  { id: 'create-definition', label: 'Create Part or Component', scope: 'project', permissionKeys: ['part.create'] },
  { id: 'use-existing', label: 'Use existing component', scope: 'project', permissionKeys: ['part.place'] },
  // Match the server's definition-name and metadata write capability.
  { id: 'edit-node', label: 'Edit node', scope: 'definition', permissionKeys: ['part.edit_members'], requiresDefinition: true },
  // A structure edit writes no revision (R3, R77), so the placement verbs stay
  // live whatever revision the card shows.
  { id: 'move-occurrence', label: 'Move…', scope: 'occurrence', permissionKeys: ['part.move'], requiresOccurrence: true },
  { id: 'remove-occurrence', label: 'Remove…', scope: 'occurrence', permissionKeys: ['part.remove'], requiresOccurrence: true },
  // The place's pin (R252, R253), which the planner authorizes as a usage edit.
  { id: 'use-revision', label: 'Use revision…', scope: 'occurrence', permissionKeys: ['part.edit_usage'], requiresOccurrence: true },
]

function projectSupportedAction(
  descriptor: ActionDescriptor,
  input: MasterNodeTreeActionCapabilityInput,
): MasterNodeTreeActionCapability {
  const base = {
    id: descriptor.id,
    label: descriptor.label,
    visible: true,
    requiredPermissionKeys: descriptor.permissionKeys,
    intentScope: descriptor.scope,
  } as const

  if (descriptor.pending) {
    return { ...base, availability: 'disabled', disabledReason: null, reasonSource: null }
  }
  if (descriptor.requiresDefinition && !input.hasDefinition) {
    return { ...base, availability: 'disabled', disabledReason: 'Select a definition to use this action.', reasonSource: 'context' }
  }
  const contextReason = input.contextDisabledReasons?.[descriptor.id]
  if (contextReason) {
    return { ...base, availability: 'disabled', disabledReason: contextReason, reasonSource: 'context' }
  }
  if (descriptor.id === 'edit-node' && input.revision === 'historical') {
    return {
      ...base,
      availability: 'disabled',
      disabledReason: 'Historical revisions are read only.',
      reasonSource: 'context',
    }
  }
  if (descriptor.requiresOccurrence && !input.hasOccurrence) {
    return { ...base, availability: 'disabled', disabledReason: OCCURRENCE_REASON, reasonSource: 'context' }
  }

  const permissionKeys = descriptor.permissionKeys
  const missingPermission = permissionKeys.find((key) => !input.grantedPermissionKeys.includes(key))
  if (missingPermission) {
    const reason = input.permissionDeniedReasons?.[missingPermission]
    return {
      ...base,
      requiredPermissionKeys: permissionKeys,
      availability: 'disabled',
      disabledReason: reason ?? 'Capability details are unavailable for this action.',
      reasonSource: reason ? 'permission' : 'unavailable',
    }
  }

  const commandReason = input.commandDisabledReasons?.[descriptor.id]
  if (commandReason) {
    return {
      ...base,
      requiredPermissionKeys: permissionKeys,
      availability: 'disabled',
      disabledReason: commandReason,
      reasonSource: 'command-preview',
    }
  }

  return {
    ...base,
    requiredPermissionKeys: permissionKeys,
    availability: 'enabled',
    disabledReason: null,
    reasonSource: null,
  }
}

export function projectMasterNodeTreeActionCapabilities(
  input: MasterNodeTreeActionCapabilityInput,
): MasterNodeTreeActionCapability[] {
  return ACTIONS.map((descriptor) => projectSupportedAction(descriptor, input))
}

// The card's node menu after Show on canvas (R75, R248); Up-rev
// joins it with 10-drafts. The rail row's ⋯ (R216, R252). Use revision…
// sits on both; Remove… goes last, on its own, in red (01g ref 3).
const MENU_ACTIONS: Record<'node' | 'rail-row', readonly MasterNodeTreeActionId[]> = {
  node: ['edit-node', 'move-occurrence', 'use-revision', 'remove-occurrence'],
  'rail-row': ['edit-node', 'move-occurrence', 'use-revision', 'remove-occurrence'],
}

/**
 * The rows one menu draws from its node's capabilities, in the menu's order.
 * The master offers its one definition action only. It has no placement to
 * move, remove or pin (R253).
 */
export function masterNodeTreeMenuActions(
  menu: 'node' | 'rail-row',
  capabilities: readonly MasterNodeTreeActionCapability[],
  { master }: { master: boolean },
): MasterNodeTreeActionCapability[] {
  return MENU_ACTIONS[menu].flatMap((id) => {
    if (master && id !== 'edit-node') return []
    const capability = capabilities.find((candidate) => candidate.id === id && candidate.visible)
    if (!capability) return []
    return [{
      ...capability,
      label: master && id === 'edit-node' ? 'Edit Master Node' : capability.label,
    }]
  })
}

/**
 * The rows a ⋯ menu shows (01g): rows that would not run are hidden rather
 * than greyed, so a menu with none of these draws no ⋯ at all.
 */
export function masterNodeTreeShownActions(
  actions: readonly MasterNodeTreeActionCapability[],
): MasterNodeTreeActionCapability[] {
  return actions.filter((action) => (
    action.visible && action.availability === 'enabled' && !action.disabledReason
  ))
}

export function masterNodeTreeMultiUseNotice(
  impact: MasterNodeTreeReusableDefinitionImpact,
): string | null {
  if (impact.kind !== 'assembly' || impact.occurrenceCount <= 1) return null
  return `This updates all ${impact.occurrenceCount} uses of ${impact.name}.`
}

export function masterNodeTreePlacementImpactNotice(
  structure: MasterNodeTreeStructureInput,
  occurrencePath: string,
): string | null {
  const usageId = parseOccurrencePath(occurrencePath)?.at(-1)
  const usage = usageId
    ? structure.usages.find((candidate) => candidate.usageId === usageId)
    : undefined
  if (!usage) return null
  const parent = structure.definitions.find((definition) => (
    definition.partId === usage.parentAssemblyPartId
  ))
  if (!parent || parent.kind !== 'assembly') return null

  const memo = new Map<string, number>([[structure.rootPartId, 1]])
  const countOccurrences = (partId: string, visiting = new Set<string>()): number => {
    const known = memo.get(partId)
    if (known !== undefined) return known
    if (visiting.has(partId)) return 0
    const nextVisiting = new Set(visiting).add(partId)
    const count = structure.usages
      .filter((candidate) => candidate.childPartId === partId)
      .reduce((total, candidate) => (
        total + countOccurrences(candidate.parentAssemblyPartId, nextVisiting)
      ), 0)
    memo.set(partId, count)
    return count
  }
  return masterNodeTreeMultiUseNotice({
    kind: parent.kind,
    name: parent.name,
    occurrenceCount: countOccurrences(parent.partId),
  })
}
