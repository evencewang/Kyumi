import { keymap } from './keymap'
import { commands } from './registry'
import type { CommandId, GestureCtx, GestureId, ResolveInstances } from './types'

/** The seam: tree rows and the context menu emit gestures/commands into here and
 * carry no selection or isolation logic themselves. An unbound gesture is a no-op. */
export function dispatchGesture(
  gesture: GestureId,
  ctx: GestureCtx,
  resolve: ResolveInstances,
): void {
  const commandId = keymap[gesture]
  if (commandId) commands[commandId].run(ctx, resolve)
}

/** Direct invocation by name — the context menu (and a future palette / keyboard
 * layer) reuses the exact handlers the click gestures run. */
export function runCommand(id: CommandId, ctx: GestureCtx, resolve: ResolveInstances): void {
  commands[id].run(ctx, resolve)
}
