import type { CommandId, GestureId } from './types'

/** CONFIG — the one place gesture→command bindings live. Rebinding an action or
 * adding a modifier gesture (e.g. `'shift+click': 'node.clear'`) is a one-line edit
 * here, with no change to the tree, the viewport, or the command handlers. */
export const keymap: Record<GestureId, CommandId> = {
  click: 'node.reveal',
  dblclick: 'node.exclusiveShow',
}
