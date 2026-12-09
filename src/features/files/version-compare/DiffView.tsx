import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { Document, Page } from 'react-pdf'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { DwgViewer } from '@/components/workspace/DwgViewer'
import { cn } from '@/lib/utils'
import {
  compareRasterData,
  fitRasterDimensions,
  IGNORED_ANTIALIAS_COLOR,
  NEW_ONLY_COLOR,
  OLD_ONLY_COLOR,
} from '../lib/raster-diff'
import { GestureSurface, type ComparisonPaging } from './shared'
import type { FileKind } from './types'

type DiffPhase = 'capture-old' | 'capture-new' | 'ready' | 'error'

interface DiffViewProps {
  oldFileUrl: string
  newFileUrl: string
  oldKind: FileKind
  newKind: FileKind
  fileName: string
  paging: ComparisonPaging
}

function loadRasterImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not decode a captured drawing.'))
    image.src = src
  })
}

export const DiffView = memo(function DiffView(props: DiffViewProps) {
  return <DiffPage key={props.paging.pageNumber} {...props} />
})

function DiffPage({
  oldFileUrl,
  newFileUrl,
  oldKind,
  newKind,
  fileName,
  paging,
}: DiffViewProps) {
  const currentPage = paging.pageNumber
  const [phase, setPhase] = useState<DiffPhase>(() => (
    paging.oldPagePresent ? 'capture-old' : 'capture-new'
  ))
  const [oldPng, setOldPng] = useState<string | null>(null)
  const [newPng, setNewPng] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState('')
  const [diffStats, setDiffStats] = useState<{ mismatchPixels: number; totalPixels: number } | null>(null)

  const handleOldCaptured = useCallback((dataUrl: string | null, numPages: number) => {
    if (!dataUrl) {
      setErrorMsg('Could not rasterize the old version for visual diff.')
      setPhase('error')
      return
    }
    paging.onOldDocumentLoad({ numPages })
    setOldPng(dataUrl)
    const newPageMissing = newKind === 'pdf' && !paging.newPagePresent
    if (newPageMissing) {
      setNewPng(null)
      setPhase('ready')
    } else {
      setPhase('capture-new')
    }
  }, [newKind, paging])

  const handleNewCaptured = useCallback((dataUrl: string | null, numPages: number) => {
    if (!dataUrl) {
      setErrorMsg('Could not rasterize the new version for visual diff.')
      setPhase('error')
      return
    }
    paging.onNewDocumentLoad({ numPages })
    setNewPng(dataUrl)
    setPhase('ready')
  }, [paging])

  const pageState = paging
  const handleDiffComplete = useCallback((mismatchPixels: number, totalPixels: number) => {
    setDiffStats({ mismatchPixels, totalPixels })
  }, [])
  const handleDiffError = useCallback((message: string) => {
    setErrorMsg(message)
    setPhase('error')
  }, [])

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-muted">
      {phase === 'ready' && (
        <div className="flex items-center justify-between border-b border-border/40 bg-background/95 px-4 py-2 text-xs">
          <div className="flex items-center gap-4">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span className="inline-block h-3 w-3 rounded-sm bg-muted ring-1 ring-border" />
              Unchanged
            </span>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span
                className="inline-block h-3 w-3 rounded-sm"
                style={{ backgroundColor: `rgb(${OLD_ONLY_COLOR.join(',')})` }}
              />
              Old version only
            </span>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span
                className="inline-block h-3 w-3 rounded-sm"
                style={{ backgroundColor: `rgb(${NEW_ONLY_COLOR.join(',')})` }}
              />
              New version only
            </span>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span
                className="inline-block h-3 w-3 rounded-sm"
                style={{ backgroundColor: `rgb(${IGNORED_ANTIALIAS_COLOR.join(',')})` }}
              />
              Anti-aliasing ignored
            </span>
          </div>
          <div className="text-right text-[10px] text-muted-foreground">
            {!pageState.oldPagePresent && <p>Page exists only in the new version.</p>}
            {!pageState.newPagePresent && <p>Page exists only in the old version.</p>}
            <p>
              {diffStats
                ? `${diffStats.mismatchPixels.toLocaleString()} changed pixels (${((diffStats.mismatchPixels / diffStats.totalPixels) * 100).toFixed(2)}%) · page-aligned raster`
                : 'Computing page-aligned changes…'}
            </p>
          </div>
        </div>
      )}

      {phase === 'capture-old' && pageState.oldPagePresent && (
        <CaptureHost
          url={oldFileUrl}
          kind={oldKind}
          fileName={fileName}
          pageNumber={currentPage}
          onCaptured={handleOldCaptured}
        />
      )}
      {phase === 'capture-new' && pageState.newPagePresent && (
        <CaptureHost
          url={newFileUrl}
          kind={newKind}
          fileName={fileName}
          pageNumber={currentPage}
          onCaptured={handleNewCaptured}
        />
      )}

      {(phase === 'capture-old' || phase === 'capture-new') && (
        <div className="flex flex-1 items-center justify-center">
          <div className="inline-flex items-center gap-2 rounded-lg bg-background/95 px-4 py-2 text-sm text-foreground shadow-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            {phase === 'capture-old' ? 'Capturing old version…' : 'Capturing new version…'}
          </div>
        </div>
      )}

      {phase === 'error' && (
        <div className="flex flex-1 items-center justify-center">
          <div className="max-w-md rounded-lg border border-kyumi-warning bg-background p-4 text-center shadow-sm">
            <AlertTriangle className="mx-auto h-6 w-6 text-amber-500" />
            <p className="mt-2 text-sm font-medium text-foreground">Visual diff unavailable</p>
            <p className="mt-1 text-xs text-muted-foreground">{errorMsg}</p>
          </div>
        </div>
      )}

      {phase === 'ready' && (
        <DiffBlendedSurface
          oldPng={oldPng}
          newPng={newPng}
          onComplete={handleDiffComplete}
          onError={handleDiffError}
        />
      )}
    </div>
  )
}

function DiffBlendedSurface({
  oldPng,
  newPng,
  onComplete,
  onError,
}: {
  oldPng: string | null
  newPng: string | null
  onComplete: (mismatchPixels: number, totalPixels: number) => void
  onError: (message: string) => void
}) {
  const [zoom, setZoom] = useState(80)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [ready, setReady] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    let cancelled = false
    void Promise.all([
      oldPng ? loadRasterImage(oldPng) : Promise.resolve(null),
      newPng ? loadRasterImage(newPng) : Promise.resolve(null),
    ])
      .then(([oldImage, newImage]) => {
        if (cancelled) return
        if (!oldImage && !newImage) throw new Error('Neither version contains this page.')
        const sourceWidth = Math.max(oldImage?.naturalWidth ?? 0, newImage?.naturalWidth ?? 0)
        const sourceHeight = Math.max(oldImage?.naturalHeight ?? 0, newImage?.naturalHeight ?? 0)
        const { width, height, scale } = fitRasterDimensions(sourceWidth, sourceHeight)

        const rasterize = (image: HTMLImageElement | null) => {
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          const context = canvas.getContext('2d', { willReadFrequently: true })
          if (!context) throw new Error('This browser could not prepare the drawing pixels.')
          context.fillStyle = '#ffffff'
          context.fillRect(0, 0, width, height)
          if (image) {
            context.drawImage(
              image,
              0,
              0,
              Math.max(1, Math.floor(image.naturalWidth * scale)),
              Math.max(1, Math.floor(image.naturalHeight * scale)),
            )
          }
          return context.getImageData(0, 0, width, height)
        }

        const oldRaster = rasterize(oldImage)
        const newRaster = rasterize(newImage)
        const result = compareRasterData(oldRaster.data, newRaster.data, width, height)
        const output = canvasRef.current
        const outputContext = output?.getContext('2d')
        if (!output || !outputContext) throw new Error('This browser could not display the computed changes.')
        output.width = width
        output.height = height
        const diffImage = new ImageData(result.data, width, height)
        outputContext.putImageData(diffImage, 0, 0)
        setReady(true)
        onComplete(result.mismatchPixels, width * height)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        onError(error instanceof Error ? error.message : 'Could not compute drawing changes.')
      })

    return () => {
      cancelled = true
    }
  }, [newPng, oldPng, onComplete, onError])

  return (
    <div className="relative flex flex-1 overflow-hidden bg-muted">
      <GestureSurface zoom={zoom} setZoom={setZoom} pan={pan} setPan={setPan}>
        <canvas
          ref={canvasRef}
          aria-label="Computed drawing changes"
          className={cn('block max-w-none', !ready && 'opacity-0')}
        />
      </GestureSurface>
      {!ready && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="inline-flex items-center gap-2 rounded-lg bg-background px-4 py-2 text-sm text-foreground shadow-sm">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            Computing changes…
          </div>
        </div>
      )}
    </div>
  )
}

function CaptureHost({
  url,
  kind,
  fileName,
  pageNumber,
  onCaptured,
}: {
  url: string
  kind: FileKind
  fileName: string
  pageNumber: number
  onCaptured: (dataUrl: string | null, numPages: number) => void
}) {
  return (
    <div className="pointer-events-none absolute inset-0 opacity-0" aria-hidden="true">
      {kind === 'cad' ? (
        <DwgViewer
          url={url}
          fileName={fileName}
          captureMode
          onCapture={(dataUrl) => onCaptured(dataUrl, 1)}
        />
      ) : kind === 'image' ? (
        <ImageCapturePanel url={url} onCaptured={(dataUrl) => onCaptured(dataUrl, 1)} />
      ) : (
        <PdfCapturePanel url={url} pageNumber={pageNumber} onCaptured={onCaptured} />
      )}
    </div>
  )
}

function PdfCapturePanel({
  url,
  pageNumber,
  onCaptured,
}: {
  url: string
  pageNumber: number
  onCaptured: (dataUrl: string | null, numPages: number) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const firedRef = useRef(false)
  const numPagesRef = useRef(1)
  const [renderWidth, setRenderWidth] = useState<number | null>(null)

  const handleDocumentLoad = useCallback(async (document: PDFDocumentProxy) => {
    numPagesRef.current = document.numPages
    try {
      const page = await document.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      setRenderWidth(fitRasterDimensions(viewport.width, viewport.height).width)
    } catch (error) {
      console.warn('PDF page preparation failed', error)
      if (!firedRef.current) {
        firedRef.current = true
        onCaptured(null, numPagesRef.current)
      }
    }
  }, [onCaptured, pageNumber])

  const handleRenderSuccess = useCallback(() => {
    if (firedRef.current) return
    firedRef.current = true
    window.requestAnimationFrame(() => {
      const canvas = canvasRef.current
      if (!canvas) {
        onCaptured(null, numPagesRef.current)
        return
      }
      try {
        onCaptured(canvasToBoundedPng(canvas), numPagesRef.current)
      } catch (error) {
        console.warn('PDF canvas capture failed', error)
        onCaptured(null, numPagesRef.current)
      }
    })
  }, [onCaptured])

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      if (!firedRef.current) {
        firedRef.current = true
        onCaptured(null, numPagesRef.current)
      }
    }, 60_000)
    return () => window.clearTimeout(timeout)
  }, [onCaptured])

  return (
    <Document
      key={`${url}:${pageNumber}`}
      file={url}
      loading={null}
      error={null}
      onLoadSuccess={handleDocumentLoad}
      onLoadError={() => {
        if (!firedRef.current) {
          firedRef.current = true
          onCaptured(null, numPagesRef.current)
        }
      }}
    >
      {renderWidth && (
        <Page
          pageNumber={pageNumber}
          canvasRef={canvasRef}
          renderTextLayer={false}
          renderAnnotationLayer={false}
          width={renderWidth}
          devicePixelRatio={1}
          onRenderSuccess={handleRenderSuccess}
        />
      )}
    </Document>
  )
}

function ImageCapturePanel({
  url,
  onCaptured,
}: {
  url: string
  onCaptured: (dataUrl: string | null) => void
}) {
  return (
    <img
      src={url}
      alt=""
      crossOrigin="anonymous"
      onError={() => onCaptured(null)}
      onLoad={(event) => {
        const image = event.currentTarget
        const fitted = fitRasterDimensions(image.naturalWidth, image.naturalHeight)
        const canvas = document.createElement('canvas')
        canvas.width = fitted.width
        canvas.height = fitted.height
        const context = canvas.getContext('2d')
        if (!context) {
          onCaptured(null)
          return
        }
        try {
          context.drawImage(image, 0, 0, fitted.width, fitted.height)
          onCaptured(canvas.toDataURL('image/png'))
        } catch (error) {
          console.warn('Image canvas capture failed', error)
          onCaptured(null)
        }
      }}
    />
  )
}

function canvasToBoundedPng(source: HTMLCanvasElement) {
  const fitted = fitRasterDimensions(source.width, source.height)
  if (fitted.width === source.width && fitted.height === source.height) {
    return source.toDataURL('image/png')
  }

  const canvas = document.createElement('canvas')
  canvas.width = fitted.width
  canvas.height = fitted.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser could not resize the drawing capture.')
  context.drawImage(source, 0, 0, fitted.width, fitted.height)
  return canvas.toDataURL('image/png')
}
