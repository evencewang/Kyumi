import { memo, useState } from 'react'
import { AlertTriangle, ArrowRightLeft } from 'lucide-react'
import { Document, Page } from 'react-pdf'
import { DfmPinsOverlay } from '@/components/drawing/DfmPinsOverlay'
import type { VersionDisplay } from '@/features/_shared'
import type { DfmItem, FileVersion } from '@/types'
import { SideBySideView } from './SideBySideView'
import {
  GestureSurface,
  PdfLoading,
  VersionBadge,
  type ComparisonPaging,
} from './shared'
import type { FileKind } from './types'

interface OverlayViewProps {
  oldVersion: FileVersion
  newVersion: FileVersion
  oldDisplay: VersionDisplay
  newDisplay: VersionDisplay
  oldFileUrl: string
  newFileUrl: string
  overlayOpacity: number
  oldKind: FileKind
  newKind: FileKind
  fileName: string
  oldDfmItems: DfmItem[]
  newDfmItems: DfmItem[]
  showPins: boolean
  pinVersion: 'v1' | 'v2' | 'both'
  paging: ComparisonPaging
  active: boolean
}

export const OverlayView = memo(function OverlayView({
  oldVersion,
  newVersion,
  oldDisplay,
  newDisplay,
  oldFileUrl,
  newFileUrl,
  overlayOpacity,
  oldKind,
  newKind,
  fileName,
  oldDfmItems,
  newDfmItems,
  showPins,
  pinVersion,
  paging,
  active,
}: OverlayViewProps) {
  const [zoom, setZoom] = useState(80)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [topLayer, setTopLayer] = useState<'old' | 'new'>('old')
  const [loadError, setLoadError] = useState<string | null>(null)
  const splitFallback = oldKind === 'cad' || newKind === 'cad' || oldKind !== newKind
  if (splitFallback) {
    return (
      <SideBySideView
        oldVersion={oldVersion}
        newVersion={newVersion}
        oldDisplay={oldDisplay}
        newDisplay={newDisplay}
        oldFileUrl={oldFileUrl}
        newFileUrl={newFileUrl}
        oldKind={oldKind}
        newKind={newKind}
        fileName={fileName}
        oldDfmItems={oldDfmItems}
        newDfmItems={newDfmItems}
        showPins={showPins}
        paging={paging}
        active={active}
      />
    )
  }

  const topIsOld = topLayer === 'old'
  const topDisplay = topIsOld ? oldDisplay : newDisplay
  const currentPage = paging.pageNumber
  const pageState = paging
  const bothPagesPresent = pageState.oldPagePresent && pageState.newPagePresent
  const oldLayerStyle = {
    zIndex: topIsOld ? 2 : 1,
    opacity: bothPagesPresent && topIsOld ? overlayOpacity / 100 : 1,
  }
  const newLayerStyle = {
    zIndex: topIsOld ? 1 : 2,
    opacity: bothPagesPresent && !topIsOld ? overlayOpacity / 100 : 1,
  }
  const unmatchedPageLabel = !pageState.oldPagePresent
    ? 'Only in new version'
    : !pageState.newPagePresent
      ? 'Only in old version'
      : null

  if (loadError) {
    return (
      <div className="flex flex-1 items-center justify-center bg-muted p-6">
        <div className="max-w-md rounded-lg border border-kyumi-warning bg-background p-4 text-center shadow-sm">
          <AlertTriangle className="mx-auto h-6 w-6 text-amber-500" />
          <p className="mt-2 text-sm font-medium text-foreground">Overlay unavailable</p>
          <p className="mt-1 text-xs text-muted-foreground">{loadError}</p>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex-1 overflow-hidden">
      <div className="absolute left-3 top-3 z-20 flex items-center gap-2">
        <VersionBadge version={oldVersion} display={oldDisplay} variant="old" />
        <VersionBadge version={newVersion} display={newDisplay} variant="new" />
      </div>
      <div className="absolute right-3 top-3 z-20 flex items-center gap-2 rounded-lg border border-border bg-background/95 px-2 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
        <span>
          Page aligned · {topDisplay.label} on top
          {unmatchedPageLabel ? ` · ${unmatchedPageLabel}` : ''}
        </span>
        <button
          type="button"
          onClick={() => setTopLayer((current) => current === 'old' ? 'new' : 'old')}
          className="flex items-center gap-1 rounded-md px-1.5 py-1 font-semibold text-foreground hover:bg-accent"
        >
          <ArrowRightLeft className="h-3.5 w-3.5" />
          Swap layers
        </button>
      </div>

      <GestureSurface zoom={zoom} setZoom={setZoom} pan={pan} setPan={setPan}>
        <div className="relative grid place-items-start">
          {oldKind === 'image' ? (
            <>
              <div
                data-testid="old-overlay-layer"
                className="col-start-1 row-start-1"
                style={oldLayerStyle}
              >
                <img
                  src={oldFileUrl}
                  alt="Old drawing layer"
                  className="block max-h-[80vh] max-w-[80vw] object-contain"
                  onError={() => setLoadError('The old drawing could not be loaded for overlay.')}
                />
              </div>
              <div
                data-testid="new-overlay-layer"
                className="col-start-1 row-start-1"
                style={newLayerStyle}
              >
                <img
                  src={newFileUrl}
                  alt="New drawing layer"
                  className="block max-h-[80vh] max-w-[80vw] object-contain"
                  onError={() => setLoadError('The new drawing could not be loaded for overlay.')}
                />
              </div>
            </>
          ) : (
            <>
              <div
                data-testid="old-overlay-layer"
                className="col-start-1 row-start-1"
                style={oldLayerStyle}
              >
                <Document
                  key={oldFileUrl}
                  file={oldFileUrl}
                  onLoadSuccess={paging.onOldDocumentLoad}
                  onLoadError={() => setLoadError('The old PDF could not be loaded for overlay.')}
                  loading={<PdfLoading />}
                  error={null}
                >
                  {pageState.oldPagePresent && (
                    <Page
                      pageNumber={currentPage}
                      renderTextLayer={false}
                      renderAnnotationLayer={false}
                      scale={1.5}
                      onRenderError={() => setLoadError('The old PDF page could not be rendered for overlay.')}
                    />
                  )}
                </Document>
              </div>
              <div
                data-testid="new-overlay-layer"
                className="col-start-1 row-start-1"
                style={newLayerStyle}
              >
                <Document
                  key={newFileUrl}
                  file={newFileUrl}
                  onLoadSuccess={paging.onNewDocumentLoad}
                  onLoadError={() => setLoadError('The new PDF could not be loaded for overlay.')}
                  loading={<PdfLoading />}
                  error={null}
                >
                  {pageState.newPagePresent && (
                    <Page
                      pageNumber={currentPage}
                      renderTextLayer={false}
                      renderAnnotationLayer={false}
                      scale={1.5}
                      onRenderError={() => setLoadError('The new PDF page could not be rendered for overlay.')}
                    />
                  )}
                </Document>
              </div>
            </>
          )}

          <div
            data-testid="overlay-pin-layer"
            className="pointer-events-none absolute inset-0 z-10"
          >
            {(pinVersion === 'v1' || pinVersion === 'both') && (
              <DfmPinsOverlay items={oldDfmItems} visible={showPins} />
            )}
            {(pinVersion === 'v2' || pinVersion === 'both') && (
              <DfmPinsOverlay items={newDfmItems} visible={showPins} />
            )}
          </div>
        </div>
      </GestureSurface>
    </div>
  )
})
