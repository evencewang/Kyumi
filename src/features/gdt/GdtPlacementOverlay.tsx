import React from 'react'
import { COMMENT_POPOVER_MARKER_EDGE_GAP, CommentPopover } from '@/components/workspace/CommentPopover'
import { ZERO_LABEL_OFFSET } from '@/components/workspace/dfm-geometry'
import { GdtCallout } from '@/components/gdt/GdtCallout'
import { GDT_SYMBOLS, type GdtPayload, type GdtSymbolKey } from '@/components/gdt/symbols'
import { GdtPlacementPopover } from './GdtPlacementPopover'

type MarkerHalfSize = { width: number; height: number }

export interface GdtPlacementOverlayProps {
  selectedSymbol: GdtSymbolKey | null
  draftPosition: { x: number; y: number } | null
  zoom: number
  containerRef: React.RefObject<HTMLDivElement | null>
  onCancel: () => void
  onSave: (payload: GdtPayload) => void
  isSaving: boolean
}

// The GD&T placement preview, rendered inside the zoom-scaled drawing: the draft
// Feature Control Frame (anchored on the clicked point) plus the FCF form popover.
// Owns the live draft-payload mirror (so the preview reflects form edits) and the
// marker-size measurement that anchors the popover to the frame's nearest edge.
// Composed into Canvas2dHost's children by DrawingCanvas.
// See docs/architecture/workspace-feature-slices.md.
export function GdtPlacementOverlay({
  selectedSymbol,
  draftPosition,
  zoom,
  containerRef,
  onCancel,
  onSave,
  isSaving,
}: GdtPlacementOverlayProps) {
  const draftMeta = selectedSymbol ? GDT_SYMBOLS[selectedSymbol] : null
  // Mirror draft payload so the FCF preview reflects form edits live.
  const [draftPayload, setDraftPayload] = React.useState<GdtPayload | null>(null)
  const draftMarkerRef = React.useRef<HTMLDivElement | null>(null)
  const [draftMarkerHalfSize, setDraftMarkerHalfSize] = React.useState<MarkerHalfSize | null>(null)

  React.useEffect(() => {
    if (!draftPosition || !selectedSymbol) {
      setDraftPayload(null)
      return
    }
    setDraftPayload((prev) => ({
      symbol: selectedSymbol,
      tolerance: prev?.tolerance ?? '',
      hasDiameter: prev?.hasDiameter ?? false,
      modifier: prev?.modifier ?? null,
      datumA: prev?.datumA ?? null,
      datumB: prev?.datumB ?? null,
      datumC: prev?.datumC ?? null,
    }))
  }, [draftPosition, selectedSymbol])

  React.useLayoutEffect(() => {
    if (!draftPosition || !draftPayload) {
      setDraftMarkerHalfSize(null)
      return
    }

    const marker = draftMarkerRef.current
    if (!marker) {
      setDraftMarkerHalfSize(null)
      return
    }

    const update = () => {
      const counterScale = zoom ? 100 / zoom : 1
      const next = {
        width: (marker.offsetWidth * counterScale) / 2,
        height: (marker.offsetHeight * counterScale) / 2,
      }
      setDraftMarkerHalfSize((current) => (
        current &&
        Math.abs(current.width - next.width) < 0.5 &&
        Math.abs(current.height - next.height) < 0.5
          ? current
          : next
      ))
    }

    update()
    const observer = new ResizeObserver(update)
    observer.observe(marker)
    return () => observer.disconnect()
  }, [draftPayload, draftPosition, zoom])

  if (!draftPosition || !selectedSymbol) return null

  return (
    <>
      {/* GD&T draft: FCF starts directly on the clicked point, matching 2D DFM placement. */}
      {draftPayload && (
        <GdtCallout
          anchorX={draftPosition.x}
          anchorY={draftPosition.y}
          labelOffset={ZERO_LABEL_OFFSET}
          payload={draftPayload}
          containerRef={containerRef}
          zoom={zoom}
          onClick={(e) => e.stopPropagation()}
          leaderColor="#0D9488"
          markerRef={draftMarkerRef}
        />
      )}

      {/* GD&T placement form, anchored like the new DFM item form. */}
      {draftMeta && draftMarkerHalfSize && (
        <CommentPopover
          pinX={draftPosition.x}
          pinY={draftPosition.y}
          zoom={zoom}
          width={320}
          anchorHalfWidth={draftMarkerHalfSize.width}
          anchorHalfHeight={draftMarkerHalfSize.height}
          markerEdgeGap={COMMENT_POPOVER_MARKER_EDGE_GAP * (zoom ? 100 / zoom : 1)}
          headerLeft={
            <>
              <draftMeta.Icon size={16} className="text-foreground" />
              <span className="text-xs font-semibold text-foreground">{draftMeta.label}</span>
            </>
          }
          onClose={onCancel}
          closeDisabled={isSaving}
        >
          <GdtPlacementPopover
            symbol={selectedSymbol}
            onCancel={onCancel}
            onSave={onSave}
            onPayloadChange={setDraftPayload}
            submitting={isSaving}
          />
        </CommentPopover>
      )}
    </>
  )
}
