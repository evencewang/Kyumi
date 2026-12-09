import { interestKey } from '@kyumi-ai/realtime-protocol'
import { usePresenceSnapshot } from '../presence-context'
import { PresenceBoundary } from './PresenceBoundary'
import { RemoteCursorsLayer, type RemoteCursorMark } from './RemoteCursorsLayer'

/** A sheet place to drawing-surface percent, or null while that sheet is not measured. */
export type PlaceOnSurface = (page: number, xPercent: number, yPercent: number) => { x: number; y: number } | null

/** The others' cursors on a drawing, inside its zoomed layer. The only presence component that re-renders per frame. */
export function RemoteDrawingCursors(props: {
  fileVersionId: string
  placeOnSurface: PlaceOnSurface
  zoom: number
}) {
  return (
    <PresenceBoundary>
      <DrawingCursors {...props} />
    </PresenceBoundary>
  )
}

function DrawingCursors({
  fileVersionId,
  placeOnSurface,
  zoom,
}: {
  fileVersionId: string
  placeOnSurface: PlaceOnSurface
  zoom: number
}) {
  const { store, snapshot } = usePresenceSnapshot()
  if (!store || !snapshot) return null
  const marks: RemoteCursorMark[] = []
  for (const entry of store.cursorsFor(interestKey(fileVersionId.toLowerCase(), '2d'), snapshot)) {
    if (entry.cursor.surf !== '2d') continue
    const place = placeOnSurface(entry.cursor.pg, entry.cursor.x / 100, entry.cursor.y / 100)
    if (place) marks.push({ key: entry.key, label: entry.label, color: entry.color, x: place.x, y: place.y })
  }
  return <RemoteCursorsLayer cursors={marks} zoom={zoom} />
}
