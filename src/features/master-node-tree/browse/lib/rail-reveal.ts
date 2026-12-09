/**
 * F1 reveal and the Y15 scroll anchors for the browse rail (design.md 3, 4).
 *
 * Geometry is known, never measured: the tree pads 6px at the top and every
 * row is one height (36px baseline, 24px compact), so a row's top is
 * `6 + index * height` even while rows above it are still growing. The rail
 * sets `scrollTop` itself: `scrollIntoView` would also scroll the
 * `overflow: hidden` `.k-mnt-rail` around the tree.
 */

export const RAIL_TREE_PAD_TOP = 6
export const RAIL_ROW_HEIGHT = { baseline: 36, compact: 24 } as const

export type RailDensity = keyof typeof RAIL_ROW_HEIGHT

export function railRowHeight(density: string | undefined): number {
  return density === 'compact' ? RAIL_ROW_HEIGHT.compact : RAIL_ROW_HEIGHT.baseline
}

export function railRowTop(index: number, density: string | undefined): number {
  return RAIL_TREE_PAD_TOP + index * railRowHeight(density)
}

/** A row's place in the scroll box, known ahead of any growth. */
export interface RailRowBox {
  top: number
  height: number
  scrollTop: number
  clientHeight: number
  /** When given, the result is clamped to the scroll range. */
  scrollHeight?: number
}

/**
 * The `scrollTop` that brings a row fully into view at the nearest edge: the
 * same value when it is already fully visible (a visible row never moves),
 * the top edge when it is above, the bottom edge when it is below.
 */
export function railRevealScrollTop({
  top,
  height,
  scrollTop,
  clientHeight,
  scrollHeight,
}: RailRowBox): number {
  const bottom = top + height
  if (top >= scrollTop - 0.5 && bottom <= scrollTop + clientHeight + 0.5) return scrollTop
  const to = top < scrollTop ? top : bottom - clientHeight
  return clampRailScroll(to, clientHeight, scrollHeight)
}

export function clampRailScroll(
  to: number,
  clientHeight: number,
  scrollHeight: number | undefined,
): number {
  const max = scrollHeight === undefined
    ? Number.POSITIVE_INFINITY
    : Math.max(0, scrollHeight - clientHeight)
  return Math.round(Math.max(0, Math.min(max, to)))
}

/** Sets the tree's scroll, instantly, only when it differs. */
export function setRailScroll(tree: HTMLElement, to: number) {
  const next = clampRailScroll(to, tree.clientHeight, tree.scrollHeight)
  if (next !== Math.round(tree.scrollTop)) tree.scrollTop = next
}

function rowIndex(tree: HTMLElement, row: HTMLElement): number {
  return [...tree.children]
    .filter((child) => child.getAttribute('role') === 'treeitem')
    .indexOf(row)
}

/** Height transitions still running in the tree (a growth, file 1 4.6). */
function runningGrowth(tree: HTMLElement): Animation[] {
  if (typeof tree.getAnimations !== 'function') return []
  return tree.getAnimations({ subtree: true }).filter((animation) => (
    (animation as Animation & { transitionProperty?: string }).transitionProperty === 'height'
  ))
}

function revealNow(tree: HTMLElement, row: HTMLElement) {
  if (!row.isConnected || !tree.contains(row)) return
  const index = rowIndex(tree, row)
  if (index < 0) return
  const to = railRevealScrollTop({
    top: railRowTop(index, tree.dataset.density),
    height: railRowHeight(tree.dataset.density),
    scrollTop: tree.scrollTop,
    clientHeight: tree.clientHeight,
  })
  setRailScroll(tree, to)
}

/**
 * Scrolls the tree so the row is fully visible at the nearest edge, instantly.
 * With `afterGrowth`, waits for running height transitions to finish first,
 * so the scroll range has its full height; it then returns a promise that
 * settles after the reveal. Otherwise it reveals at once and returns nothing.
 */
export function revealRailRow(
  tree: HTMLElement | null | undefined,
  row: HTMLElement | null | undefined,
  { afterGrowth = false }: { afterGrowth?: boolean } = {},
): Promise<void> | undefined {
  if (!tree || !row) return undefined
  const running = afterGrowth ? runningGrowth(tree) : []
  if (running.length === 0) {
    revealNow(tree, row)
    return undefined
  }
  return Promise.allSettled(running.map((animation) => animation.finished))
    .then(() => revealNow(tree, row))
}

/** A row's place in the view: its path and its top minus `scrollTop`. */
export interface RailAnchor {
  path: string
  offset: number
}

export interface RailAnchors {
  /** The first fully visible row. */
  first: RailAnchor | null
  /** The selected row, when it is fully visible. */
  selected: RailAnchor | null
  scrollTop: number
}

/** The Y15 anchor record, from known geometry. */
export function railAnchors(
  paths: readonly string[],
  selectedPath: string | null,
  { scrollTop, clientHeight, density }: {
    scrollTop: number
    clientHeight: number
    density: string | undefined
  },
): RailAnchors {
  const height = railRowHeight(density)
  const visible = (index: number) => {
    const top = railRowTop(index, density)
    return top >= scrollTop - 0.5 && top + height <= scrollTop + clientHeight + 0.5
  }
  const at = (index: number): RailAnchor => ({
    path: paths[index]!,
    offset: railRowTop(index, density) - scrollTop,
  })
  // Rows are one height, so the first fully visible one is found, not searched.
  let firstIndex = Math.max(0, Math.ceil((scrollTop - 0.5 - RAIL_TREE_PAD_TOP) / height))
  if (firstIndex < paths.length && !visible(firstIndex)) firstIndex = paths.length
  const selectedIndex = selectedPath === null ? -1 : paths.indexOf(selectedPath)
  return {
    first: firstIndex < paths.length ? at(firstIndex) : null,
    selected: selectedIndex >= 0 && visible(selectedIndex) ? at(selectedIndex) : null,
    scrollTop,
  }
}

/** The `scrollTop` that puts an anchor's row back at its offset, or null when it is gone. */
export function railAnchorScrollTop(
  paths: readonly string[],
  anchor: RailAnchor | null,
  density: string | undefined,
): number | null {
  if (!anchor) return null
  const index = paths.indexOf(anchor.path)
  if (index < 0) return null
  return railRowTop(index, density) - anchor.offset
}
