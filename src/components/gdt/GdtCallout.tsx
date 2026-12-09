import { FeatureControlFrame } from './FeatureControlFrame'
import { DEFAULT_GDT_FRAME_OFFSET, type GdtPayload } from './symbols'
import { LeaderedMarker } from '@/components/workspace/LeaderedMarker'
import { cn } from '@/lib/utils'
import type { LabelOffset } from '@/types'

interface GdtCalloutProps {
  anchorX: number
  anchorY: number
  frameOffsetX?: number
  frameOffsetY?: number
  labelOffset?: LabelOffset
  payload: GdtPayload
  containerRef?: React.RefObject<HTMLDivElement | null>
  draggable?: boolean
  zoom?: number
  onFrameOffsetChange?: (x: number, y: number) => void
  onLabelOffsetChange?: (offset: LabelOffset) => void
  onLabelOffsetCommit?: (offset: LabelOffset) => void
  onClick?: (event: React.MouseEvent) => void
  selected?: boolean
  className?: string
  leaderColor?: string
  markerRef?: React.RefObject<HTMLDivElement | null>
}

function resolveGdtOffset({
  labelOffset,
  payload,
  frameOffsetX,
  frameOffsetY,
}: Pick<GdtCalloutProps, 'labelOffset' | 'payload' | 'frameOffsetX' | 'frameOffsetY'>): LabelOffset {
  if (labelOffset) return labelOffset
  if (payload.labelOffset) return payload.labelOffset
  if (typeof frameOffsetX === 'number' || typeof frameOffsetY === 'number') {
    return { x: frameOffsetX ?? 0, y: frameOffsetY ?? 0 }
  }
  if (typeof payload.frameOffsetX === 'number' || typeof payload.frameOffsetY === 'number') {
    return { x: payload.frameOffsetX ?? 0, y: payload.frameOffsetY ?? 0 }
  }
  return DEFAULT_GDT_FRAME_OFFSET
}

export function GdtCallout({
  anchorX,
  anchorY,
  frameOffsetX,
  frameOffsetY,
  labelOffset,
  payload,
  containerRef,
  draggable,
  onFrameOffsetChange,
  onLabelOffsetChange,
  onLabelOffsetCommit,
  onClick,
  selected,
  className,
  zoom = 100,
  leaderColor = '#111827',
  markerRef,
}: GdtCalloutProps) {
  const offset = resolveGdtOffset({ labelOffset, payload, frameOffsetX, frameOffsetY })
  const handleOffsetChange = (nextOffset: LabelOffset) => {
    onLabelOffsetChange?.(nextOffset)
    onFrameOffsetChange?.(nextOffset.x, nextOffset.y)
  }

  return (
    <LeaderedMarker
      anchorX={anchorX}
      anchorY={anchorY}
      labelOffset={offset}
      draggable={!!draggable}
      containerRef={containerRef as React.RefObject<HTMLElement | null>}
      zoom={zoom}
      color={leaderColor}
      className={className}
      onLabelOffsetChange={handleOffsetChange}
      onLabelOffsetCommit={onLabelOffsetCommit}
      onClick={onClick as ((event: React.MouseEvent<HTMLDivElement>) => void) | undefined}
      markerRef={markerRef}
    >
      <FeatureControlFrame
        payload={payload}
        // Soft glow on selection (sized exactly to the frame box, no offset
        // gap) - mirrors the DFM balloon selected state and replaces the old
        // hard double-border ring.
        className={cn(selected && 'shadow-[0_0_0_3px_rgba(13,148,136,0.25)]')}
      />
    </LeaderedMarker>
  )
}
