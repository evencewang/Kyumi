import type { PointerEvent as ReactPointerEvent } from 'react'
import type { CSSProperties } from 'react'

import { KyumiIcon } from '@/design-system'

import {
  isContextMenuKey,
  isMacSecondaryPress,
  menuAnchorFor,
  swallowContextMenuKeyEcho,
} from '../lib/stage-menus'

import { listNodeKey } from '../../lib/layout'
import type {
  MasterNodeTreeListNode as MasterNodeTreeListNodeModel,
  MasterNodeTreePoint,
} from '../../types'

/**
 * What the list node says: how many children wait off the stage, or, past the
 * child limit with every child ticked, that all of them are shown (01f-follow).
 */
function listNodeLabel(node: MasterNodeTreeListNodeModel): string {
  if (node.hiddenCount === 0) {
    const count = node.childPartIds.length
    return `All ${count} child ${count === 1 ? 'node' : 'nodes'} shown`
  }
  if (node.hiddenCount === 1) return '+1 more child node'
  return `+${node.hiddenCount} more child nodes`
}

export interface MasterNodeTreeListNodeProps {
  /** Set while this list node is the object in flight, as a card's is. */
  dragPhase?: 'dragging' | null
  /** The id of this list node's open menu, which its button controls. */
  menuId?: string
  node: MasterNodeTreeListNodeModel
  position: MasterNodeTreePoint
  /** The release after a drag: true when this click belongs to the gesture, not the menu. */
  onConsumeSuppressedClick?: (key: string) => boolean
  onPointerDown?: (event: ReactPointerEvent<HTMLElement>) => void
  onToggleListNode: (parentPartId: string) => void
  /** Its right-click menu, "Arrange child nodes" and "Show all" (01g); also the menu key. */
  onOpenContextMenu?: (
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => void
}

export function MasterNodeTreeListNode({
  dragPhase,
  menuId,
  node,
  position,
  onConsumeSuppressedClick,
  onPointerDown,
  onToggleListNode,
  onOpenContextMenu,
}: MasterNodeTreeListNodeProps) {
  const label = listNodeLabel(node)
  const key = listNodeKey(node.parentPartId)
  const style: CSSProperties = {
    left: position.x,
    position: 'absolute',
    top: position.y,
  }

  return (
    <div
      className="k-mnt-browse-list"
      data-dragging={dragPhase === 'dragging' ? true : undefined}
      data-part-id={key}
      onContextMenu={(event) => {
        event.stopPropagation()
        if (!onOpenContextMenu) return
        event.preventDefault()
        const origin = event.currentTarget.querySelector<HTMLElement>('.k-mnt-list-node') ?? event.currentTarget
        onOpenContextMenu({ x: event.clientX, y: event.clientY }, origin)
      }}
      onKeyDown={(event) => {
        if (!onOpenContextMenu || !isContextMenuKey(event) || !(event.target instanceof HTMLElement)) return
        event.preventDefault()
        event.stopPropagation()
        swallowContextMenuKeyEcho(event.currentTarget)
        onOpenContextMenu(menuAnchorFor(event.target), event.target)
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || isMacSecondaryPress(event)) return
        onPointerDown?.(event)
      }}
      style={style}
    >
      <button
        aria-controls={menuId}
        aria-expanded={node.open}
        aria-label={label}
        className="k-mnt-list-node"
        onClick={() => {
          if (onConsumeSuppressedClick?.(key)) return
          onToggleListNode(node.parentPartId)
        }}
        type="button"
      >
        <strong className="k-mnt-list-node__count">
          {node.hiddenCount > 0 ? `+${node.hiddenCount}` : `All ${node.childPartIds.length}`}
        </strong>
        <span className="k-mnt-list-node__label">
          {node.hiddenCount === 0
            ? 'shown'
            : node.hiddenCount === 1 ? 'more child node' : 'more child nodes'}
        </span>
        <KyumiIcon
          className="k-mnt-list-node__disclosure"
          name="chevron"
        />
      </button>
    </div>
  )
}
