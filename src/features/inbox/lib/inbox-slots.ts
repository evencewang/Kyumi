import type { InboxItem } from '../types'

/**
 * The Inbox list as it is drawn (the Queue's held places, in the Inbox's own
 * terms). Pure, so the component only decides when to hold.
 */

/**
 * A place in the list: the item that stands there, or, while the list holds
 * its places, the item that left it (`gone`), kept so the place keeps the
 * size it had.
 */
export type InboxSlot = { id: string; item: InboxItem; gone: boolean }

/** Each item in its own place, as served. */
export function slotsOf(items: readonly InboxItem[]): InboxSlot[] {
  return items.map((item) => ({ id: item.id, item, gone: false }))
}

/**
 * The places held: each one keeps where it is, with its item as now served
 * or, when the list no longer serves it, gone with the item it last showed;
 * an item that comes back stands in its old place again. Items new to the
 * list (a next page, or one that arrived) follow after the held places, so
 * nothing already drawn moves.
 */
export function heldSlots(current: readonly InboxSlot[], items: readonly InboxItem[]): InboxSlot[] {
  const served = new Map(items.map((item) => [item.id, item] as const))
  const known = new Set(current.map((slot) => slot.id))
  return [
    ...current.map((slot) => {
      const item = served.get(slot.id)
      return item === undefined
        ? { id: slot.id, item: slot.item, gone: true }
        : { id: slot.id, item, gone: false }
    }),
    ...slotsOf(items.filter((item) => !known.has(item.id))),
  ]
}

/** The same places, holding the same items in the same state. */
export function sameSlots(a: readonly InboxSlot[], b: readonly InboxSlot[]): boolean {
  return a.length === b.length && a.every((slot, at) => {
    const other = b[at]!
    return slot.id === other.id && slot.item === other.item && slot.gone === other.gone
  })
}

/**
 * Where focus goes when the item `lostId` held it and left the list: the
 * nearest item still standing after it in `order` (the places as last
 * drawn), else the nearest before it, else nowhere in the list.
 */
export function focusSuccessor(
  order: readonly string[],
  lostId: string,
  standing: ReadonlySet<string>,
): string | null {
  const at = order.indexOf(lostId)
  const after = order.slice(at + 1).find((id) => standing.has(id))
  if (after !== undefined) return after
  if (at <= 0) return null
  return order.slice(0, at).reverse().find((id) => standing.has(id)) ?? null
}
