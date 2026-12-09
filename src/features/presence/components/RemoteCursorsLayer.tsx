import { memo } from 'react'

export interface RemoteCursorMark {
  key: string
  label: string
  color: string
  /** Position as a percent of the drawing surface. */
  x: number
  y: number
}

/**
 * Remote 2D cursors drawn inside the drawing's zoomed layer (spec live-cursors): placed in surface percent, so they
 * land on the same spot at any zoom, and counter-scaled so they keep their on-screen size. They glide between
 * updates and jump when the viewer prefers reduced motion. Decorative for assistive tech: the avatar stack names
 * who is here.
 */
export const RemoteCursorsLayer = memo(function RemoteCursorsLayer({
  cursors,
  zoom,
}: {
  cursors: RemoteCursorMark[]
  /** The drawing's zoom in percent (100 = 1x). */
  zoom: number
}) {
  if (cursors.length === 0) return null
  const scale = 100 / Math.max(1, zoom)
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-30" data-testid="remote-cursors">
      {cursors.map((cursor) => (
        <div
          key={cursor.key}
          className="absolute transition-[left,top] duration-100 ease-linear motion-reduce:transition-none"
          data-remote-cursor={cursor.key}
          style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }}
        >
          <div style={{ transform: `scale(${scale})`, transformOrigin: '0 0' }}>
            <svg height="20" viewBox="0 0 16 20" width="16">
              <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" fill={cursor.color} stroke="white" strokeWidth="1.5" />
            </svg>
            <span
              className="ml-3 -mt-1 inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium leading-tight text-white shadow-sm"
              style={{ backgroundColor: cursor.color }}
            >
              {cursor.label}
            </span>
          </div>
        </div>
      ))}
    </div>
  )
})
