import { useMemo } from 'react'

import { ContextMenu, type ContextMenuItem } from '@/features/_shared'

import { runCommand } from './lib/gestures/dispatch'
import { commands } from './lib/gestures/registry'
import type { CommandId, ResolveInstances } from './lib/gestures/types'

export interface ModelStructureContextMenuState {
  nodeId: string
  x: number
  y: number
  /** Non-renderable leaves are excluded as isolation targets — their isolation
   * commands render disabled (the row stays for future diff badges). */
  isolationEnabled: boolean
  /**
   * The row it was opened from; focus goes back there when it closes.
   *
   * Required, not optional, and that is the test: the extraction handed this
   * component focus *capture* where it previously moved focus not at all, so
   * without a return, closing drops the user on `document.body`. The tree that
   * fills this cannot be rendered in jsdom — it virtualizes — so a compile
   * error is the only thing standing between "someone deletes the field" and a
   * silent regression.
   */
  openedFrom: HTMLElement | null
}

interface ModelStructureContextMenuProps {
  menu: ModelStructureContextMenuState
  resolveInstances: ResolveInstances
  onClose: () => void
}

const ISOLATION_COMMANDS: ReadonlySet<CommandId> = new Set(['node.reveal', 'node.exclusiveShow'])

const NOT_RENDERABLE = 'This node has no geometry to isolate.'

/**
 * The command registry as menu items.
 *
 * The menu itself is `@/features/_shared`'s now — this maps the registry onto
 * it, so the menu, the click gestures and any future palette still run the
 * exact same handlers. What the extraction added for free: the menu flips at a
 * viewport edge, takes focus, walks on the arrow keys and gives focus back.
 */
export function ModelStructureContextMenu({ menu, resolveInstances, onClose }: ModelStructureContextMenuProps) {
  const items = useMemo<ContextMenuItem[]>(() => (
    (Object.entries(commands) as Array<[CommandId, (typeof commands)[CommandId]]>).map(
      ([commandId, command]) => ({
        id: commandId,
        label: command.label,
        disabledReason: ISOLATION_COMMANDS.has(commandId) && !menu.isolationEnabled
          ? NOT_RENDERABLE
          : undefined,
        onSelect: () => runCommand(commandId, { nodeId: menu.nodeId }, resolveInstances),
      }),
    )
  ), [menu.isolationEnabled, menu.nodeId, resolveInstances])

  return (
    <ContextMenu
      label="Model structure actions"
      items={items}
      x={menu.x}
      y={menu.y}
      onClose={onClose}
      returnFocusTo={menu.openedFrom}
    />
  )
}
