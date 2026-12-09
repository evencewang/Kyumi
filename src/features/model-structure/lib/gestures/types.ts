import type { InstanceId, NodeId } from '../../types'

/** Normalized input gesture: `[modifiers+]base` with modifiers in the fixed order
 * ctrl < alt < shift < meta (e.g. `click`, `dblclick`, `shift+click`). */
export type GestureId = string

export type CommandId = 'node.reveal' | 'node.exclusiveShow' | 'node.clear'

/** `instanceIds` present means "act on exactly these instances" — the door to a
 * future per-instance subset selection (3 of 4 propellers). Absent means "the whole
 * subtree of nodeId". */
export interface GestureCtx {
  nodeId: NodeId
  instanceIds?: InstanceId[]
}

/** Injected from the manifest maps (see makeResolveInstances) so the keymap and
 * command registry never touch manifest data themselves. */
export type ResolveInstances = (ctx: GestureCtx) => InstanceId[]
