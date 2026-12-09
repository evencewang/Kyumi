import type { CSSProperties, MouseEvent, ReactNode, RefObject } from 'react'
import { cn } from '@/lib/utils'
import { useLabelDrag } from '@/hooks/use-label-drag'
import type { LabelOffset } from '@/types'
import { LeaderLine } from '@/components/workspace/LeaderLine'

const ZERO_LABEL_OFFSET: LabelOffset = { x: 0, y: 0 }
const OFFSET_VISIBILITY_THRESHOLD = 0.1

interface LeaderedMarkerProps {
  anchorX: number
  anchorY: number
  labelOffset?: LabelOffset
  draggable?: boolean
  containerRef: RefObject<HTMLElement | null>
  zoom?: number
  color?: string
  className?: string
  style?: CSSProperties
  onLabelOffsetChange?: (offset: LabelOffset) => void
  onLabelOffsetCommit?: (offset: LabelOffset) => void
  onLabelDragStart?: () => void
  onLabelDragCancel?: () => void
  dragKey?: string
  onClick?: (event: MouseEvent<HTMLDivElement>) => void
  /** Ref to the marker element, used to measure its on-screen box. */
  markerRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

export function LeaderedMarker({
  anchorX,
  anchorY,
  labelOffset = ZERO_LABEL_OFFSET,
  draggable = false,
  containerRef,
  zoom = 100,
  color = '#111827',
  className,
  style,
  onLabelOffsetChange,
  onLabelOffsetCommit,
  onLabelDragStart,
  onLabelDragCancel,
  dragKey,
  onClick,
  markerRef,
  children,
}: LeaderedMarkerProps) {
  const visibleOffset = Math.hypot(labelOffset.x, labelOffset.y) > OFFSET_VISIBILITY_THRESHOLD
    ? labelOffset
    : ZERO_LABEL_OFFSET
  const markerX = anchorX + visibleOffset.x
  const markerY = anchorY + visibleOffset.y
  const drag = useLabelDrag({
    containerRef,
    labelOffset,
    disabled: !draggable,
    onChange: onLabelOffsetChange,
    onCommit: onLabelOffsetCommit,
    onStart: onLabelDragStart,
    onCancel: onLabelDragCancel,
    gestureKey: dragKey,
  })

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (drag.consumeClickSuppression()) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    onClick?.(event)
  }

  return (
    <>
      <LeaderLine
        from={{ x: anchorX, y: anchorY }}
        to={{ x: markerX, y: markerY }}
        color={color}
        // The leader SVG lives inside the zoom-scaled drawing, so absolute px
        // (dot radius, stroke) would grow with zoom - counter-scale them to keep
        // the anchor dot/line a constant on-screen size, like the marker itself.
        anchorRadius={4 * (100 / zoom)}
        strokeWidth={1.2 * (100 / zoom)}
      />
      <div
        ref={markerRef}
        className={cn(
          'absolute',
          draggable ? 'z-40' : 'z-10',
          className,
        )}
        style={{
          left: `${markerX}%`,
          top: `${markerY}%`,
          transform: `translate(-50%, -50%) scale(${100 / zoom})`,
          transformOrigin: 'center center',
          touchAction: 'none',
          ...style,
        }}
        onPointerDown={draggable ? drag.handlePointerDown : undefined}
        onClick={handleClick}
      >
        {children}
      </div>
    </>
  )
}
