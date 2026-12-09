import type { CSSProperties, MouseEvent, Ref } from 'react'
import { ChevronRight } from 'lucide-react'

import { cn } from '@/lib/utils'

export interface AssemblyRowGesturePayload {
  nodeId: string
  event: MouseEvent<HTMLElement>
}

interface ModelStructureNodeRowProps {
  nodeId: string
  name: string
  type: 'assembly' | 'component'
  level: number
  isExpanded: boolean
  isSelected: boolean
  /** false = zero-face construction leaf: dimmed and excluded as an isolation target,
   * but NOT hidden — a future diff badge must still be able to attach to it. */
  renderable: boolean
  faceCount: number | null
  rowRef?: Ref<HTMLDivElement>
  style?: CSSProperties
  onToggleExpand: (nodeId: string) => void
  /** Rows emit RAW gestures only — no selection or isolation logic lives here. */
  onGesture: (base: 'click' | 'dblclick', payload: AssemblyRowGesturePayload) => void
  onContextMenu: (payload: AssemblyRowGesturePayload) => void
}

function formatFaceCount(count: number | null): string | null {
  if (count == null) return null
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1)}k`
  return String(count)
}

export function ModelStructureNodeRow({
  nodeId,
  name,
  type,
  level,
  isExpanded,
  isSelected,
  renderable,
  faceCount,
  rowRef,
  style,
  onToggleExpand,
  onGesture,
  onContextMenu,
}: ModelStructureNodeRowProps) {
  const faces = formatFaceCount(faceCount)

  return (
    <div
      ref={rowRef}
      role="treeitem"
      aria-expanded={type === 'assembly' ? isExpanded : undefined}
      aria-selected={isSelected}
      style={style}
      className={cn(
        'flex w-full cursor-pointer select-none items-center gap-1.5 rounded-md px-2 text-xs transition-colors',
        isSelected ? 'bg-primary/10 text-primary' : 'text-[var(--k-text-secondary)] hover:bg-muted',
        !renderable && 'opacity-50',
      )}
      onClick={(event) => onGesture('click', { nodeId, event })}
      onDoubleClick={(event) => onGesture('dblclick', { nodeId, event })}
      onContextMenu={(event) => {
        event.preventDefault()
        onContextMenu({ nodeId, event })
      }}
    >
      <span style={{ width: level * 14 }} className="shrink-0" aria-hidden="true" />
      {type === 'assembly' ? (
        <button
          type="button"
          aria-label={isExpanded ? 'Collapse' : 'Expand'}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation()
            onToggleExpand(nodeId)
          }}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <ChevronRight className={cn('h-3 w-3 transition-transform', isExpanded && 'rotate-90')} />
        </button>
      ) : (
        <span className="h-4 w-4 shrink-0" aria-hidden="true" />
      )}
      <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
      <span
        className={cn(
          'shrink-0 rounded px-1 py-px text-[9px] font-medium uppercase tracking-wide',
          type === 'assembly' ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
        )}
      >
        {type === 'assembly' ? 'component' : 'part'}
      </span>
      {faces && <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{faces}</span>}
    </div>
  )
}
