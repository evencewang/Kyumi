import type { GestureId } from './types'

/** The shape of the event fields this layer reads — a structural subset of
 * React.MouseEvent / native MouseEvent, so pure unit tests can pass plain objects. */
export interface GestureModifierEvent {
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

/** The ONLY place raw input events are read. Everything downstream sees a normalized
 * GestureId, so rebinding or adding a modifier gesture never touches components. */
export function toGestureId(event: GestureModifierEvent, base: string = 'click'): GestureId {
  const modifiers: string[] = []
  if (event.ctrlKey) modifiers.push('ctrl')
  if (event.altKey) modifiers.push('alt')
  if (event.shiftKey) modifiers.push('shift')
  if (event.metaKey) modifiers.push('meta')
  return [...modifiers, base].join('+')
}
