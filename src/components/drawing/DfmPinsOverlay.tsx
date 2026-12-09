import { useRef } from 'react'
import { priorityColor } from '@/components/workspace/constants'
import { GdtCallout } from '@/components/gdt/GdtCallout'
import type { GdtPayload } from '@/components/gdt/symbols'
import type { DfmItem, LabelOffset } from '@/types'
import { LeaderedMarker } from '@/components/workspace/LeaderedMarker'

const ZERO_LABEL_OFFSET: LabelOffset = { x: 0, y: 0 }

function isLabelOffset(value: unknown): value is LabelOffset {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.x === 'number' && typeof candidate.y === 'number'
}

function labelOffsetFromGeometry(geometry: Record<string, unknown> | undefined): LabelOffset {
  const labelOffset = geometry?.labelOffset
  return isLabelOffset(labelOffset) ? labelOffset : ZERO_LABEL_OFFSET
}

interface DfmPinsOverlayProps {
  items: DfmItem[]
  visible: boolean
}

/**
 * Non-interactive pin overlay used in VersionCompare to show DFM pins and
 * GD&T callouts on top of the rendered drawing. Positioned by percentage
 * (pinX/pinY) so the overlay stays aligned regardless of render scale.
 */
export function DfmPinsOverlay({ items, visible }: DfmPinsOverlayProps) {
  const overlayRef = useRef<HTMLDivElement>(null)

  if (!visible || items.length === 0) return null
  return (
    <div ref={overlayRef} className="pointer-events-none absolute inset-0">
      {items.map((item) => {
        if (item.shape === 'gdt' && item.geometry) {
          const payload = item.geometry as unknown as GdtPayload
          return (
            <GdtCallout
              key={item.id}
              anchorX={item.pinX}
              anchorY={item.pinY}
              payload={payload}
              containerRef={overlayRef}
            />
          )
        }
        return (
          <LeaderedMarker
            key={item.id}
            anchorX={item.pinX}
            anchorY={item.pinY}
            labelOffset={labelOffsetFromGeometry(item.geometry)}
            containerRef={overlayRef}
            color={priorityColor[item.priority]}
          >
            <div
              className="flex h-[22px] w-[22px] items-center justify-center rounded-full text-[10px] font-bold text-white shadow-md"
              style={{ backgroundColor: priorityColor[item.priority] }}
            >
              {item.pinNumber}
            </div>
          </LeaderedMarker>
        )
      })}
    </div>
  )
}
