import type { DfmItem, LabelOffset } from '@/types'
import { DEFAULT_GDT_FRAME_OFFSET, type GdtPayload } from '@/components/gdt/symbols'

export const ZERO_LABEL_OFFSET: LabelOffset = { x: 0, y: 0 }

export function isLabelOffset(value: unknown): value is LabelOffset {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.x === 'number' && typeof candidate.y === 'number'
}

export function labelOffsetFromGeometry(geometry: Record<string, unknown> | undefined): LabelOffset | undefined {
  const labelOffset = geometry?.labelOffset
  return isLabelOffset(labelOffset) ? labelOffset : undefined
}

export function labelOffsetFromGdtPayload(payload: GdtPayload): LabelOffset {
  if (isLabelOffset(payload.labelOffset)) return payload.labelOffset
  if (typeof payload.frameOffsetX === 'number' || typeof payload.frameOffsetY === 'number') {
    return { x: payload.frameOffsetX ?? 0, y: payload.frameOffsetY ?? 0 }
  }
  return DEFAULT_GDT_FRAME_OFFSET
}

/**
 * Committed label offset (in drawing-percent units) for a placed DFM balloon or
 * GD&T callout - i.e. how far the visible marker is dragged from its anchor pin.
 * Shared by the on-drawing renderer and the "fly to item" pan logic so both
 * agree on where the marker actually lives.
 */
export function getDfmItemLabelOffset(item: DfmItem): LabelOffset {
  if (item.shape === 'gdt' && item.geometry) {
    return labelOffsetFromGdtPayload(item.geometry as unknown as GdtPayload)
  }
  return labelOffsetFromGeometry(item.geometry) ?? ZERO_LABEL_OFFSET
}
