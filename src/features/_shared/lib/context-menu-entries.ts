import type { ReactNode } from 'react'

/* The shared right-click menu's rows (`components/context-menu.tsx`), kept apart so the component file exports only components. */

export interface ContextMenuItem {
  id: string
  label: string
  /**
   * Present but not available right now. The item stays — an action that
   * silently disappears teaches nothing, and "why can I not freeze this" is
   * the question the reason answers. A menu that hides what does not apply
   * (`hideDisabled`) drops it instead.
   */
  disabledReason?: string
  /**
   * Greyed with this reason, yet still run on a press (03d: Up-rev with no model yet, whose press says why in a
   * toast). Kept under `hideDisabled`; the reason shows in the app tooltip right of the menu after 300 ms.
   */
  inactiveReason?: string
  /** The row's glyph, drawn in the viewer menu's 16 px slot before the label. */
  glyph?: ReactNode
  /** Key hints at the row's end, one key cap each ("F", "←"). */
  keys?: readonly string[]
  /** A destructive row (Remove…): drawn in the error ink. */
  tone?: 'danger'
  onSelect: () => void
}

/** A rule between groups of rows. Leading, trailing and doubled rules are dropped. */
export interface ContextMenuSeparator {
  id: string
  separator: true
}

export type ContextMenuEntry = ContextMenuItem | ContextMenuSeparator

/**
 * The menu's layer: above the side card (`--k-z-overlay`, 600) and the rail's
 * search results and nested overlays (`--k-z-overlay-nested`, 650), under the
 * toasts (700) and the tooltips (800) its disabled rows explain themselves with.
 */
export const CONTEXT_MENU_Z = 660

export function isContextMenuSeparator(entry: ContextMenuEntry): entry is ContextMenuSeparator {
  return 'separator' in entry
}

/**
 * The rows as drawn: disabled rows dropped where they are hidden, and no rule
 * at either end or next to another, so hiding a group never leaves a rule
 * dangling.
 */
export function visibleContextMenuEntries(
  items: readonly ContextMenuEntry[],
  hideDisabled = false,
): ContextMenuEntry[] {
  const kept = items.filter((entry) => isContextMenuSeparator(entry) || !hideDisabled || !entry.disabledReason)
  const result: ContextMenuEntry[] = []
  for (const entry of kept) {
    if (isContextMenuSeparator(entry)) {
      if (result.length === 0 || isContextMenuSeparator(result[result.length - 1]!)) continue
    }
    result.push(entry)
  }
  while (result.length > 0 && isContextMenuSeparator(result[result.length - 1]!)) result.pop()
  return result
}

