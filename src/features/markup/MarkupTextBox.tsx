import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'

/** The selection handles are decoration in 25c: there is no resize yet. */
const HANDLE_POSITIONS = [
  { top: -4, left: -4 },
  { top: -4, right: -4 },
  { bottom: -4, left: -4 },
  { bottom: -4, right: -4 },
] as const

export interface MarkupTextBoxProps {
  /** Anchor in overlay px - the top left of the box (Jimmy, 18 Sep 2026). */
  x: number
  y: number
  text: string
  fontSize: number
  color: string
  /** 60% of the page width: where the text wraps. */
  maxWidth: number
  /** Height the foreignObject may use before the page's bottom edge. */
  maxHeight: number
  selected?: boolean
  /** Whether the box takes pointer events (Select or the Text tool). */
  interactive?: boolean
  onPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerMove?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onPointerUp?: (event: ReactPointerEvent<HTMLDivElement>) => void
  onDoubleClick?: (event: ReactMouseEvent<HTMLDivElement>) => void
  /** The element the box's options dropdown anchors to. */
  boxRef?: (element: HTMLDivElement | null) => void
}

/**
 * One placed text box, rendered inside the overlay `<svg>` so it scales with the
 * page and keeps its place in the stroke order. `foreignObject` itself never
 * takes pointer events - only the content-sized `<div>` does - so the 60%-wide
 * box does not swallow clicks meant for the drawing beside it.
 */
export function MarkupTextBox({
  x,
  y,
  text,
  fontSize,
  color,
  maxWidth,
  maxHeight,
  selected = false,
  interactive = false,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onDoubleClick,
  boxRef,
}: MarkupTextBoxProps) {
  const style: CSSProperties = {
    color,
    cursor: selected ? 'move' : interactive ? 'pointer' : 'default',
    font: `${fontSize}px/1.25 var(--k-font-sans)`,
    maxWidth: '100%',
    outline: selected ? '1px dashed var(--k-accent)' : undefined,
    pointerEvents: interactive ? 'auto' : 'none',
    position: 'relative',
    whiteSpace: 'pre-wrap',
    width: 'fit-content',
    wordBreak: 'break-word',
  }

  return (
    <foreignObject
      x={x}
      y={y}
      width={Math.max(1, maxWidth)}
      height={Math.max(1, maxHeight)}
      overflow="visible"
      style={{ overflow: 'visible', pointerEvents: 'none' }}
    >
      <div
        ref={boxRef}
        data-markup-text="true"
        data-selected={selected || undefined}
        style={style}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onDoubleClick={onDoubleClick}
      >
        {text}
        {selected && HANDLE_POSITIONS.map((position, index) => (
          <span
            key={index}
            aria-hidden="true"
            data-markup-text-handle="true"
            style={{
              background: '#ffffff',
              border: '1px solid var(--k-accent)',
              height: 8,
              position: 'absolute',
              width: 8,
              ...position,
            }}
          />
        ))}
      </div>
    </foreignObject>
  )
}
