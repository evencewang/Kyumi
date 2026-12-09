import type { MasterNodeTreePoint } from '../../types'

export interface CardSize {
  width: number
  height: number
}

export type CardSizes = Readonly<Record<string, CardSize>>
export type CardRect = MasterNodeTreePoint & CardSize

export interface SnapGuide {
  orientation: 'vertical' | 'horizontal'
  position: number
  start: number
  end: number
}

/** Restored from the previous graph: snap each center axis independently. */
export function computeSnap(dragged: CardRect, others: readonly CardRect[], threshold: number) {
  const position = { x: dragged.x, y: dragged.y }
  const guides: SnapGuide[] = []

  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'width' : 'height'
    const center = dragged[axis] + dragged[size] / 2
    let nearest: number | null = null
    let distance = Infinity
    for (const other of others) {
      const candidate = other[axis] + other[size] / 2
      const delta = Math.abs(candidate - center)
      if (delta <= threshold && delta < distance) {
        nearest = candidate
        distance = delta
      }
    }
    if (nearest !== null) position[axis] = nearest - dragged[size] / 2
  }

  const finalRect = { ...dragged, ...position }
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'width' : 'height'
    const crossAxis = axis === 'x' ? 'y' : 'x'
    const crossSize = axis === 'x' ? 'height' : 'width'
    const center = finalRect[axis] + finalRect[size] / 2
    const aligned = others.filter((other) => Math.abs(other[axis] + other[size] / 2 - center) < 0.001)
    if (aligned.length === 0) continue
    guides.push({
      orientation: axis === 'x' ? 'vertical' : 'horizontal',
      position: center,
      start: Math.min(finalRect[crossAxis], ...aligned.map((other) => other[crossAxis])),
      end: Math.max(finalRect[crossAxis] + finalRect[crossSize], ...aligned.map((other) => other[crossAxis] + other[crossSize])),
    })
  }

  return { position, guides }
}
