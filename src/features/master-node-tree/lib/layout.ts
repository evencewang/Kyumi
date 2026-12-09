import { masterNodeTreeCardKey } from './canvas-cards'
import type {
  MasterNodeTreeBounds,
  MasterNodeTreeLayout,
  MasterNodeTreeLayoutOptions,
  MasterNodeTreePoint,
  MasterNodeTreeProjection,
} from '../types'

/**
 * The list node's slot below the last child, as a share of its group's row
 * pitch (5B-a): its top sits one pitch below the last child's top, and the
 * group's extent ends this far below that.
 */
export const LIST_NODE_SLOT_RATIO = 0.42

/**
 * A list node is a node: it is dragged and stored like a card, under a key of
 * its own so it never collides with a part id (owner, 11 Sep 2026).
 */
export const listNodeKey = (parentPartId: string): string => `list:${parentPartId}`

/** The parent a list key belongs to, or null when the key is a part id. */
export function listNodeParentId(key: string): string | null {
  return key.startsWith('list:') ? key.slice('list:'.length) : null
}

interface Rect {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

interface Group {
  /** The parent's drawn children no earlier group has claimed, in sibling order. */
  childPartIds: readonly string[]
  listNode: boolean
  pitch: number
}

/** A group's rows as offsets from its parent's top. */
interface GroupRows {
  cardTops: readonly number[]
  listNodeTop: number
}

/**
 * What a drawn branch fills in one column, as offsets from the top of the
 * card it hangs from: where its rows start and end, and the same widened by
 * each row's own pitch gap, which is the room a neighbouring branch leaves it.
 */
interface Span {
  minY: number
  maxY: number
  clearMinY: number
  clearMaxY: number
}

function shifted(columns: readonly Span[], by: number): Span[] {
  return columns.map((column) => ({
    minY: column.minY + by,
    maxY: column.maxY + by,
    clearMinY: column.clearMinY + by,
    clearMaxY: column.clearMaxY + by,
  }))
}

/** Two branches' columns as one branch's. */
function merged(first: readonly Span[], second: readonly Span[]): Span[] {
  const [longer, shorter] = first.length >= second.length ? [first, second] : [second, first]
  return longer.map((column, depth) => {
    const other = shorter[depth]
    return other
      ? {
          minY: Math.min(column.minY, other.minY),
          maxY: Math.max(column.maxY, other.maxY),
          clearMinY: Math.min(column.clearMinY, other.clearMinY),
          clearMaxY: Math.max(column.clearMaxY, other.clearMaxY),
        }
      : column
  })
}

function enclosingBounds(
  cards: Readonly<Record<string, MasterNodeTreePoint>>,
  listNodes: Readonly<Record<string, MasterNodeTreePoint>>,
  dimensions: Pick<
    MasterNodeTreeLayout,
    'cardWidth' | 'cardHeight' | 'listNodeWidth' | 'listNodeHeight'
  >,
): MasterNodeTreeBounds {
  const rectangles = [
    ...Object.values(cards).map(({ x, y }) => ({
      minX: x,
      minY: y,
      maxX: x + dimensions.cardWidth,
      maxY: y + dimensions.cardHeight,
    })),
    ...Object.values(listNodes).map(({ x, y }) => ({
      minX: x,
      minY: y,
      maxX: x + dimensions.listNodeWidth,
      maxY: y + dimensions.listNodeHeight,
    })),
  ]
  if (rectangles.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 }
  }
  const minX = Math.min(...rectangles.map((item) => item.minX))
  const minY = Math.min(...rectangles.map((item) => item.minY))
  const maxX = Math.max(...rectangles.map((item) => item.maxX))
  const maxY = Math.max(...rectangles.map((item) => item.maxY))
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY }
}

/**
 * The row pitch for a family of `count` drawn children: 260 for two (2a-E2),
 * 190 for three (2a-E3), 156 for four or more (5B-a). A lone child has no
 * pitch of its own; the densest serves its list node and its clearance.
 */
function rowPitch(options: MasterNodeTreeLayoutOptions, count: number): number {
  if (count === 2) return options.rowPitch.two
  if (count === 3) return options.rowPitch.three
  return options.rowPitch.many
}

/**
 * How far down a group has to move, as a whole, to clear what is already
 * placed: the least shift at which none of its rows sits within `gap` of a
 * placed rectangle it overlaps horizontally. Zero when it is clear as it is.
 *
 * Each such pair rules out one open range of shifts, and the answer is the
 * first shift from zero that no range holds: one pass over the ranges in
 * order, whatever the positions. Stepping the group down until nothing was in
 * the way never ended when a hand move left it a rounding error short (#109).
 */
function clearance(rows: readonly Rect[], placed: readonly Rect[], gap: number): number {
  const ruledOut: (readonly [number, number])[] = []
  for (const row of rows) {
    for (const other of placed) {
      if (row.minX >= other.maxX || row.maxX <= other.minX) continue
      ruledOut.push([other.minY - (row.maxY + gap), other.maxY + gap - row.minY])
    }
  }
  ruledOut.sort(([first], [second]) => first - second)
  let shift = 0
  for (const [from, to] of ruledOut) {
    if (from >= shift) break
    if (to > shift) shift = to
  }
  return shift
}

/**
 * Children fork out behind their parent (2a-E0 to 2a-E3, 5B-a): a parent's
 * drawn children sit one column to its right, stacked at the pitch for their
 * count and centred on it, the list node last. Siblings whose drawn branches
 * would meet further right sit as much further apart as those branches need,
 * so every open branch keeps its group centred on it (#107); a branch that
 * meets nothing moves nothing. A hand move is an offset from the card's home,
 * and children centre on the parent's moved position, so a branch travels
 * with its parent. Groups are placed in the order their parents were opened,
 * the root's first, and one a hand move has carried onto cards placed before
 * it moves down as a whole.
 */
export function layoutMasterNodeTree(
  projection: MasterNodeTreeProjection,
  rootPartId: string,
  options: MasterNodeTreeLayoutOptions,
): MasterNodeTreeLayout {
  const visiblePartIds = new Set(projection.cards.map(masterNodeTreeCardKey))
  const childPartIdsByParent = new Map<string, string[]>()
  const parentedPartIds = new Set<string>()
  for (const edge of projection.edges) {
    if (!visiblePartIds.has(edge.parentPartId)
      || !visiblePartIds.has(edge.childPartId)) continue
    const children = childPartIdsByParent.get(edge.parentPartId) ?? []
    children.push(edge.childPartId)
    childPartIdsByParent.set(edge.parentPartId, children)
    parentedPartIds.add(edge.childPartId)
  }
  const listNodeParentIds = new Set(
    projection.listNodes
      .map(({ parentPartId }) => parentPartId)
      .filter((partId) => visiblePartIds.has(partId)),
  )
  const manualOffsets = options.manualOffsets ?? {}
  const cardHomes = new Map<string, MasterNodeTreePoint>()
  const cardPositions = new Map<string, MasterNodeTreePoint>()
  const listNodeHomes = new Map<string, MasterNodeTreePoint>()
  const listNodePositions = new Map<string, MasterNodeTreePoint>()
  const placed: Rect[] = []

  const cardRect = ({ x, y }: MasterNodeTreePoint): Rect => ({
    minX: x,
    minY: y,
    maxX: x + options.cardWidth,
    maxY: y + options.cardHeight,
  })

  /** A home plus the hand offset stored under `key`, when there is a usable one. */
  const moved = (key: string, home: MasterNodeTreePoint): MasterNodeTreePoint => {
    const offset = manualOffsets[key]
    return offset && Number.isFinite(offset.x) && Number.isFinite(offset.y)
      ? { x: home.x + offset.x, y: home.y + offset.y }
      : { ...home }
  }

  // A card sits at its home plus its own hand offset; the rectangle it then
  // occupies is what every later group clears.
  const settle = (partId: string, home: MasterNodeTreePoint) => {
    const position = moved(partId, home)
    cardHomes.set(partId, home)
    cardPositions.set(partId, position)
    placed.push(cardRect(position))
  }

  // Which group draws which card. Groups claim their cards in the order their
  // parents were opened, the root's first, so a part drawn under two open
  // parents belongs to the one opened first. A parent's group waits until the
  // parent itself is claimed.
  const roots = [
    ...(visiblePartIds.has(rootPartId) ? [rootPartId] : []),
    ...projection.cards
      .map(masterNodeTreeCardKey)
      .filter((partId) => partId !== rootPartId && !parentedPartIds.has(partId)),
  ]
  const pending = [...new Set([
    ...roots,
    ...(options.expandedPartIds ?? []),
    ...projection.edges.map(({ parentPartId }) => parentPartId),
    ...listNodeParentIds,
  ])].filter((partId) => (
    childPartIdsByParent.has(partId) || listNodeParentIds.has(partId)
  ))
  const groups = new Map<string, Group>()
  /** Roots and group parents, in the order they are placed. */
  const steps: (readonly ['root' | 'group', string])[] = []
  const claimed = new Set<string>()
  const claimRoot = (partId: string) => {
    claimed.add(partId)
    steps.push(['root', partId])
  }
  const claimGroups = () => {
    for (;;) {
      const index = pending.findIndex((partId) => claimed.has(partId))
      if (index < 0) return
      const [parentPartId] = pending.splice(index, 1)
      const childPartIds = (childPartIdsByParent.get(parentPartId) ?? [])
        .filter((partId) => !claimed.has(partId))
      const listNode = listNodeParentIds.has(parentPartId)
      if (childPartIds.length === 0 && !listNode) continue
      for (const partId of childPartIds) claimed.add(partId)
      groups.set(parentPartId, {
        childPartIds,
        listNode,
        pitch: rowPitch(options, childPartIds.length),
      })
      steps.push(['group', parentPartId])
    }
  }
  for (const partId of roots) claimRoot(partId)
  claimGroups()
  // A card no drawn edge reaches stands as a root of its own: the projection
  // never draws one, and the layout leaves nothing out.
  for (const key of projection.cards.map(masterNodeTreeCardKey)) {
    if (claimed.has(key)) continue
    claimRoot(key)
    claimGroups()
  }

  // Each group's rows, measured at rest so a hand move re-spaces nothing.
  // Siblings sit a pitch apart, or as much further as their drawn branches
  // need to clear each other in every column to their right, each row keeping
  // its own pitch's gap. The first and last are then symmetric about the
  // parent's top, so one child sits on the parent's line, two sit either side
  // of it and three at the pitch put the middle child on it. The list node is
  // the last row, one pitch below the last child; on its own it sits centred
  // on the line.
  const rowsByParent = new Map<string, GroupRows>()
  /** The columns `partId`'s drawn branch fills to its right, nearest first. */
  const branchOf = (partId: string): Span[] => {
    const group = groups.get(partId)
    if (!group) return []
    const tops: number[] = []
    let deeper: Span[] = []
    for (const childPartId of group.childPartIds) {
      const columns = branchOf(childPartId)
      let top = tops.length === 0 ? 0 : tops[tops.length - 1] + group.pitch
      columns.forEach((column, depth) => {
        const above = deeper[depth]
        if (above) top = Math.max(top, above.clearMaxY - column.minY, above.maxY - column.clearMinY)
      })
      tops.push(top)
      deeper = merged(deeper, shifted(columns, top))
    }
    const count = tops.length
    const lift = count > 0 ? tops[count - 1] / 2 : 0
    const cardTops = tops.map((top) => top - lift)
    const listNodeTop = count > 0
      ? cardTops[count - 1] + group.pitch
      : (options.cardHeight - options.listNodeHeight) / 2
    rowsByParent.set(partId, { cardTops, listNodeTop })
    const minY = count > 0 ? cardTops[0] : listNodeTop
    // The slot is rounded up to a whole pixel: every other length here is a
    // multiple of half a pixel, so homes stay exact and a neighbour never
    // sits a rounding error inside this gap.
    const maxY = group.listNode
      ? listNodeTop + Math.ceil(LIST_NODE_SLOT_RATIO * group.pitch)
      : cardTops[count - 1] + options.cardHeight
    const gap = group.pitch - options.cardHeight
    return [
      { minY, maxY, clearMinY: minY - gap, clearMaxY: maxY + gap },
      ...shifted(deeper, -lift),
    ]
  }

  // A parent's children fork out one column to its right, on their rows from
  // where the parent sits. At rest no group meets another. A group a hand
  // move has carried onto cards placed before it moves down as a whole to the
  // nearest clear position, keeping its own pitch's gap; nothing placed
  // earlier moves.
  const placeGroup = (parentPartId: string) => {
    const parent = cardPositions.get(parentPartId)
    const group = groups.get(parentPartId)
    const offsets = rowsByParent.get(parentPartId)
    if (!parent || !group || !offsets) return
    const x = parent.x + options.columnGap
    const cardTops = offsets.cardTops.map((top) => parent.y + top)
    const listNodeTop = parent.y + offsets.listNodeTop
    const listNodeRect: Rect = {
      minX: x,
      minY: listNodeTop,
      maxX: x + options.listNodeWidth,
      maxY: listNodeTop + LIST_NODE_SLOT_RATIO * group.pitch,
    }
    const rows = cardTops.map((y) => cardRect({ x, y }))
    if (group.listNode) rows.push(listNodeRect)
    const shift = clearance(rows, placed, group.pitch - options.cardHeight)
    group.childPartIds.forEach((partId, index) => {
      settle(partId, { x, y: cardTops[index] + shift })
    })
    if (group.listNode) {
      // The list node is a node: it takes a hand offset like a card, off the
      // same home its slot gives it (owner, 11 Sep 2026). What it occupies,
      // and so what a later group clears, is where it actually sits.
      const home = { x, y: listNodeTop + shift }
      const position = moved(listNodeKey(parentPartId), home)
      listNodeHomes.set(parentPartId, home)
      listNodePositions.set(parentPartId, position)
      placed.push({
        minX: position.x,
        minY: position.y,
        maxX: position.x + options.listNodeWidth,
        maxY: position.y + LIST_NODE_SLOT_RATIO * group.pitch,
      })
    }
  }

  // A root sits at the origin, whatever it draws under it: its children
  // centre on it like any parent's, above and below, so collapsing and
  // reopening the master never moves the master (owner, 10 Sep). A second
  // root clears the cards placed before it, as every group does.
  const placeRoot = (partId: string) => {
    // Measuring the root's branch gives every group under it its rows.
    branchOf(partId)
    const pitch = groups.get(partId)?.pitch ?? rowPitch(options, 0)
    const home = { x: options.originX, y: options.originY }
    const shift = clearance([cardRect(home)], placed, pitch - options.cardHeight)
    settle(partId, { x: home.x, y: home.y + shift })
  }

  for (const [kind, partId] of steps) {
    if (kind === 'root') placeRoot(partId)
    else placeGroup(partId)
  }

  const dimensions = {
    cardWidth: options.cardWidth,
    cardHeight: options.cardHeight,
    listNodeWidth: options.listNodeWidth,
    listNodeHeight: options.listNodeHeight,
  }
  const positions = Object.fromEntries(cardPositions)
  const listNodes = Object.fromEntries(listNodePositions)
  return {
    cardPositions: positions,
    cardHomes: Object.fromEntries(cardHomes),
    listNodePositions: listNodes,
    listNodeHomes: Object.fromEntries(listNodeHomes),
    ...dimensions,
    bounds: enclosingBounds(positions, listNodes, dimensions),
  }
}
