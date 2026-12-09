import type { PartTreeRowModel } from './tree-rows'

export type PartMenuActionId =
  | 'history'
  | 'add-item'
  | 'move-to-assembly'
  | 'remove-from-assembly'

export interface PartMenuGate {
  can: boolean
  /** Why not. Shown on the item, which stays rather than disappearing. */
  reason?: string
}

export interface PartMenuGates {
  manualReuse: {
    addPart: PartMenuGate
    place: PartMenuGate
    move: PartMenuGate
    remove: PartMenuGate
  }
}

export interface PartMenuEntry {
  id: PartMenuActionId
  label: string
  disabledReason?: string
}

/**
 * What this row's menu offers, and what it explains instead.
 *
 * Two different reasons an action is not on offer, and they need different
 * treatment. An action its **kind** can never take is omitted: a leaf has
 * nothing to freeze, an Assembly has no file revision package of its own,
 * and neither can be its own parent. Listing those would be listing things that
 * are refused by name. An action it could take but **cannot right now** stays,
 * disabled, with the reason — because "why can I not do this" is the question,
 * and an item that vanishes answers it with silence.
 *
 * Pure, and separate from the menu that draws it, so the matrix can be read as
 * a matrix. Nine actions across two kinds and a root, each with a permission
 * and sometimes a state, is not something to verify by opening menus.
 */
export function partMenuItems(
  { node }: PartTreeRowModel,
  gates: PartMenuGates,
): PartMenuEntry[] {
  const isAssembly = node.kind === 'assembly'
  const isRoot = node.parentPartId === null
  /**
   * History leads, and that ordering is load-bearing rather than aesthetic.
   *
   * A menu covers what is under it — ordinary, and harmless while the item it
   * covers is harmless. Right-click the top of a row and then press the ⋯ and
   * the pointer-anchored menu is over that button, so the press lands on
   * whatever is *first*. It reads a version history today. Put something
   * destructive at the top and that gesture deletes a Part instead, which is
   * the defect this menu already had once by a different route: a flipped menu
   * laid over its own trigger with Remove under the cursor.
   *
   * Pinned by a test rather than left to this comment.
   */
  const entries: PartMenuEntry[] = [
    { id: 'history', label: 'Open version history' },
  ]

  if (isAssembly) {
    entries.push({
      id: 'add-item',
      label: 'Add item',
      disabledReason: gates.manualReuse.addPart.can
        ? undefined
        : gates.manualReuse.addPart.reason ?? 'You cannot add a Part to this Assembly.',
    })
  }

  const rootPlacementReason = 'The master is not placed.'
  entries.push(
        {
          id: 'move-to-assembly',
          label: 'Move to assembly',
          disabledReason: isRoot
            ? rootPlacementReason
            : gates.manualReuse.move.can
            ? undefined
            : gates.manualReuse.move.reason ?? 'You do not have permission to move placements.',
        },
        {
          id: 'remove-from-assembly',
          label: 'Remove from assembly',
          disabledReason: isRoot
            ? rootPlacementReason
            : gates.manualReuse.remove.can
            ? undefined
            : gates.manualReuse.remove.reason ?? 'You do not have permission to remove placements.',
        },
    )

  return entries
}
