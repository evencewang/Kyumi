import type { InboxItem, InboxPage } from '../types'

/**
 * The Inbox list's cached pages, as its infinite read holds them, and the
 * pure steps a read, an unread and a mark-all-read take on them before the
 * server answers (OpenSpec activity-inbox D8). Every step hands back the data
 * it was given when nothing changes, so a cache with nothing to change is
 * left alone.
 */

/** The pages of one list, newest first, and the cursor each was read with. */
export type InboxListData = {
  pages: InboxPage[]
  pageParams: unknown[]
}

/** Where an item sits in the list's order: `(created_at, id)`, newest first. */
export type InboxPlace = Pick<InboxItem, 'id' | 'createdAt'>

const INSTANT = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/

/**
 * A served timestamp as whole seconds plus its fraction to the nanosecond,
 * so two instants within one millisecond still order: a Date keeps only
 * milliseconds and the server keeps microseconds. Null when it cannot be read.
 */
function instant(value: string): { seconds: number; fraction: string } | null {
  const match = INSTANT.exec(value)
  if (!match) return null
  const seconds = Date.parse(`${match[1]}${match[3]}`)
  if (Number.isNaN(seconds)) return null
  return { seconds, fraction: (match[2] ?? '').padEnd(9, '0') }
}

/**
 * Orders two items as the server lists them: negative when `a` is older,
 * positive when it is newer, 0 for the same item. Ties on the timestamp fall
 * to the id, whose lower-case text sorts as Postgres sorts a uuid. Null when
 * either timestamp cannot be read, so a caller changes nothing it cannot
 * place.
 */
export function compareInboxPlace(a: InboxPlace, b: InboxPlace): number | null {
  if (a.id === b.id) return 0
  const left = instant(a.createdAt)
  const right = instant(b.createdAt)
  if (left === null || right === null) return null
  if (left.seconds !== right.seconds) return left.seconds < right.seconds ? -1 : 1
  if (left.fraction !== right.fraction) return left.fraction < right.fraction ? -1 : 1
  return a.id < b.id ? -1 : 1
}

/** Whether `item` is `through` or older than it: what a mark-all-read up to `through` reads. */
export function atOrBefore(item: InboxPlace, through: InboxPlace): boolean {
  const order = compareInboxPlace(item, through)
  return order !== null && order <= 0
}

/**
 * Every item the list holds, page after page. An item two pages both served
 * (one arrived between their reads) is shown once, where it came first.
 */
export function inboxItems(data: InboxListData | undefined): InboxItem[] {
  if (!data) return []
  const known = new Set<string>()
  return data.pages.flatMap((page) => page.items.filter((item) => {
    if (known.has(item.id)) return false
    known.add(item.id)
    return true
  }))
}

/** The item with this id, if the list holds it. */
export function findInboxItem(data: InboxListData | undefined, itemId: string): InboxItem | null {
  if (!data) return null
  for (const page of data.pages) {
    const found = page.items.find((item) => item.id === itemId)
    if (found) return found
  }
  return null
}

/** The list with each of these items read, or unread. */
export function withItemsRead<T extends InboxListData>(
  data: T,
  itemIds: ReadonlySet<string>,
  read: boolean,
): T {
  let changed = false
  const pages = data.pages.map((page) => {
    let pageChanged = false
    const items = page.items.map((item) => {
      if (item.read === read || !itemIds.has(item.id)) return item
      pageChanged = true
      return { ...item, read }
    })
    if (!pageChanged) return page
    changed = true
    return { ...page, items }
  })
  return changed ? { ...data, pages } : data
}

/** The list with one item read, or unread. */
export function withItemRead<T extends InboxListData>(data: T, itemId: string, read: boolean): T {
  return withItemsRead(data, new Set([itemId]), read)
}

/**
 * The ids of the unread items a mark-all-read up to `through` reads: `through`
 * itself and every item older than it. Newer ones, which arrived after the
 * person was shown the list, stay unread.
 */
export function unreadThrough(data: InboxListData, through: InboxPlace): string[] {
  return inboxItems(data)
    .filter((item) => !item.read && atOrBefore(item, through))
    .map((item) => item.id)
}

/** The list after a mark-all-read up to `through`. */
export function withAllRead<T extends InboxListData>(data: T, through: InboxPlace): T {
  return withItemsRead(data, new Set(unreadThrough(data, through)), true)
}

/** The unread count moved by `delta`, never below zero. */
export function withUnreadCount(count: number, delta: number): number {
  return Math.max(0, count + delta)
}

/**
 * The list cut back to its first page, so the next read starts from the top:
 * what a cursor the server refuses calls for. The first page stays on screen
 * while it is read again.
 */
export function withFirstPageOnly<T extends InboxListData>(data: T): T {
  if (data.pages.length <= 1) return data
  return { ...data, pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }
}
