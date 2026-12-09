import { useRef, useState } from 'react'
import { selectionFeature, syncDataLoaderFeature } from '@headless-tree/core'
import { useTree } from '@headless-tree/react'
import { useVirtualizer } from '@tanstack/react-virtual'

import { ModelStructureContextMenu, type ModelStructureContextMenuState } from './ModelStructureContextMenu'
import { ModelStructureNodeRow, type AssemblyRowGesturePayload } from './ModelStructureNodeRow'
import { dispatchGesture } from './lib/gestures/dispatch'
import { toGestureId } from './lib/gestures/gesture'
import type { ModelStructureMapsBundle } from './use-model-structure-maps'
import type { ModelStructureManifest, ModelStructureNode, NodeId } from './types'

const SYNTHETIC_ROOT = '__model_structure_root__'
const ROW_HEIGHT_PX = 28

interface ModelStructureTreeProps {
  manifest: ModelStructureManifest
  bundle: ModelStructureMapsBundle
}

/** Virtualized assembly tree. headless-tree is the tree-state engine (controlled
 * `selectedItems`/`expandedItems` — NODE ids, the tree's native identity, kept
 * distinct from the store's instance-id selection; they coincide only at leaves
 * where node_id === instance_id) and @tanstack/react-virtual renders its flat
 * visible-items list. Rows emit raw gestures only — all behavior flows through the
 * keymap → command registry → store seam. */
export function ModelStructureTree({ manifest, bundle }: ModelStructureTreeProps) {
  const { maps, resolveInstances } = bundle
  const [selectedItems, setSelectedItems] = useState<string[]>([])
  const [expandedItems, setExpandedItems] = useState<string[]>(() => [...manifest.root_ids])
  const [contextMenu, setContextMenu] = useState<ModelStructureContextMenuState | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const tree = useTree<ModelStructureNode | null>({
    rootItemId: SYNTHETIC_ROOT,
    state: { selectedItems, expandedItems },
    setSelectedItems,
    setExpandedItems,
    getItemName: (item) => item.getItemData()?.name ?? item.getId(),
    // The synthetic root has null data and MUST count as a folder — headless-tree
    // only descends into folders, so a non-folder root renders an empty tree.
    isItemFolder: (item) => item.getItemData()?.type !== 'component',
    dataLoader: {
      getItem: (itemId: string) => maps.nodeById.get(itemId) ?? null,
      getChildren: (itemId: string) =>
        itemId === SYNTHETIC_ROOT
          ? manifest.root_ids
          : (maps.nodeById.get(itemId)?.children ?? []),
    },
    features: [syncDataLoaderFeature, selectionFeature],
  })

  // No memo on purpose: the visible flat list must re-derive on every render that
  // changes controlled state (headless-tree memoizes internally; this is cheap).
  const items = tree.getItems().filter((item) => item.getId() !== SYNTHETIC_ROOT)

  // eslint-disable-next-line react-hooks/incompatible-library -- the build has no React Compiler, so nothing memoizes around the virtualizer
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT_PX,
    overscan: 10,
  })

  const isIsolationTarget = (nodeId: NodeId): boolean => {
    const node = maps.nodeById.get(nodeId)
    if (!node) return false
    if (node.type === 'assembly') return true
    const geometry = node.geometry_id ? maps.geometryById.get(node.geometry_id) : undefined
    return geometry?.renderable !== false
  }

  const handleToggleExpand = (nodeId: NodeId) => {
    setExpandedItems((current) =>
      current.includes(nodeId) ? current.filter((id) => id !== nodeId) : [...current, nodeId],
    )
  }

  const handleGesture = (base: 'click' | 'dblclick', { nodeId, event }: AssemblyRowGesturePayload) => {
    setSelectedItems([nodeId])
    // Non-renderable leaves stay selectable in the tree but are excluded as
    // isolation targets (nothing of theirs is rendered to isolate).
    if (!isIsolationTarget(nodeId)) return
    dispatchGesture(toGestureId(event, base), { nodeId }, resolveInstances)
  }

  const handleContextMenu = ({ nodeId, event }: AssemblyRowGesturePayload) => {
    setSelectedItems([nodeId])
    setContextMenu({
      nodeId,
      x: event.clientX,
      y: event.clientY,
      isolationEnabled: isIsolationTarget(nodeId),
      // The extracted menu takes focus on open, where the old one never moved
      // it. That is an improvement, but only with somewhere to give it back to:
      // without this, closing dropped focus on `document.body` and the next Tab
      // restarted from the top of the page.
      openedFrom: event.currentTarget,
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-1.5 py-1" role="tree">
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative', width: '100%' }}>
          {virtualizer.getVirtualItems().map((virtualItem) => {
            const item = items[virtualItem.index]
            if (!item) return null
            const node = item.getItemData()
            const nodeId = item.getId()
            const geometry = node?.geometry_id ? maps.geometryById.get(node.geometry_id) : undefined
            return (
              <ModelStructureNodeRow
                key={nodeId}
                nodeId={nodeId}
                name={node?.name ?? nodeId}
                type={node?.type === 'assembly' ? 'assembly' : 'component'}
                level={Math.max(0, item.getItemMeta().level)}
                isExpanded={item.isExpanded()}
                isSelected={item.isSelected()}
                renderable={geometry?.renderable !== false}
                faceCount={geometry?.display_face_count ?? null}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: ROW_HEIGHT_PX,
                  transform: `translateY(${virtualItem.start}px)`,
                }}
                onToggleExpand={handleToggleExpand}
                onGesture={handleGesture}
                onContextMenu={handleContextMenu}
              />
            )
          })}
        </div>
      </div>
      {contextMenu && (
        <ModelStructureContextMenu
          menu={contextMenu}
          resolveInstances={resolveInstances}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}
