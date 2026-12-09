import { useModelStructureSelectionStore } from '../../model-structure-selection-store'
import type { CommandId, GestureCtx, ResolveInstances } from './types'

export interface AssemblyCommand {
  /** Human label — rendered by the context menu (and a future palette) directly. */
  label: string
  run: (ctx: GestureCtx, resolve: ResolveInstances) => void
}

/** CommandId → behavior. New actions (hide, focus-camera, comment-on-part — or the
 * future `diff.showChangedOnly`) are new entries here; they appear in the context
 * menu automatically. Commands resolve instances through the injected `resolve` so
 * this registry stays manifest-agnostic, and the store's actions take
 * already-resolved InstanceId[] so the store stays gesture-agnostic. */
export const commands: Record<CommandId, AssemblyCommand> = {
  'node.reveal': {
    label: 'Reveal',
    run: (ctx, resolve) => useModelStructureSelectionStore.getState().reveal(resolve(ctx)),
  },
  'node.exclusiveShow': {
    label: 'Exclusive show',
    run: (ctx, resolve) => useModelStructureSelectionStore.getState().exclusiveShow(resolve(ctx)),
  },
  'node.clear': {
    label: 'Show all',
    run: () => useModelStructureSelectionStore.getState().clear(),
  },
}
