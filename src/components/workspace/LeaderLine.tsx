import { cn } from '@/lib/utils'
import type { LabelOffset } from '@/types'

type LeaderLineUnit = 'percent' | 'pixel'

interface LeaderLineProps {
  from: LabelOffset
  to: LabelOffset
  unit?: LeaderLineUnit
  color?: string
  threshold?: number
  className?: string
  strokeWidth?: number
  anchorRadius?: number
  /** Per-sample occlusion flags along the line (anchor → end), used to dim occluded portions. Pixel mode only. */
  segmentOcclusion?: boolean[]
  /** Dims the anchor dot when its origin point is occluded by the model. */
  anchorOccluded?: boolean
  /** Opacity applied to occluded portions (0–1). */
  dimOpacity?: number
  /** Unique id for the occlusion gradient; required to enable per-segment dimming. */
  gradientId?: string
}

export function LeaderLine({
  from,
  to,
  unit = 'percent',
  color = '#111827',
  threshold = unit === 'percent' ? 0.1 : 3,
  className,
  strokeWidth = 1.2,
  anchorRadius = 4,
  segmentOcclusion,
  anchorOccluded = false,
  dimOpacity = 0.4,
  gradientId,
}: LeaderLineProps) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y)
  if (distance <= threshold) return null

  if (unit === 'pixel') {
    const padding = Math.max(anchorRadius + strokeWidth, 6)
    const minX = Math.min(from.x, to.x)
    const minY = Math.min(from.y, to.y)
    const width = Math.abs(to.x - from.x) + padding * 2
    const height = Math.abs(to.y - from.y) + padding * 2
    const ax = from.x - minX + padding
    const ay = from.y - minY + padding
    const bx = to.x - minX + padding
    const by = to.y - minY + padding
    const hasGradient = !!gradientId && Array.isArray(segmentOcclusion) && segmentOcclusion.length >= 2
    const sampleCount = hasGradient ? segmentOcclusion!.length : 0

    return (
      <svg
        className={cn('pointer-events-none absolute z-[5]', className)}
        width={width}
        height={height}
        style={{
          left: minX - padding,
          top: minY - padding,
          overflow: 'visible',
        }}
        aria-hidden="true"
      >
        {hasGradient && (
          <defs>
            <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1={ax} y1={ay} x2={bx} y2={by}>
              {segmentOcclusion!.map((occluded, index) => (
                <stop
                  key={index}
                  offset={`${(index / (sampleCount - 1)) * 100}%`}
                  stopColor={color}
                  stopOpacity={occluded ? dimOpacity : 1}
                />
              ))}
            </linearGradient>
          </defs>
        )}
        <line
          x1={ax}
          y1={ay}
          x2={bx}
          y2={by}
          stroke={hasGradient ? `url(#${gradientId})` : color}
          strokeWidth={strokeWidth}
          strokeDasharray="3 3"
          strokeLinecap="round"
        />
        <circle
          cx={ax}
          cy={ay}
          r={anchorRadius}
          fill={color}
          fillOpacity={anchorOccluded ? dimOpacity : 1}
        />
      </svg>
    )
  }

  return (
    <svg
      className={cn('pointer-events-none absolute inset-0 z-[5]', className)}
      width="100%"
      height="100%"
      preserveAspectRatio="none"
      style={{ overflow: 'visible' }}
      aria-hidden="true"
    >
      <line
        x1={`${from.x}%`}
        y1={`${from.y}%`}
        x2={`${to.x}%`}
        y2={`${to.y}%`}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeDasharray="3 3"
        strokeLinecap="round"
      />
      <circle cx={`${from.x}%`} cy={`${from.y}%`} r={anchorRadius} fill={color} />
    </svg>
  )
}
