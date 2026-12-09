import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  Columns2,
  GitCompareArrows,
  Layers,
  MessageSquare,
  X,
} from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { resolveVersionDisplay } from '@/features/_shared'
import { useVersionDisplayMap } from '@/hooks/use-version-display'
import { cn } from '@/lib/utils'
import type { DfmItem, FileVersion } from '@/types'
import { comparisonPageState } from './lib/raster-diff'
import { DiffView } from './version-compare/DiffView'
import { OverlayView } from './version-compare/OverlayView'
import { SideBySideView } from './version-compare/SideBySideView'
import { ComparisonPageControls, type ComparisonPaging } from './version-compare/shared'
import { resolveFileKind } from './version-compare/types'

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

type CompareMode = 'side-by-side' | 'overlay' | 'diff'

interface ModeSnapshot {
  oldFileUrl: string
  newFileUrl: string
  pageNumber: number
}

type ModeSnapshots = Partial<Record<CompareMode, ModeSnapshot>>

const EMPTY_DFM_ITEMS: DfmItem[] = []

function comparisonPaging(
  snapshot: ModeSnapshot,
  oldNumPages: number,
  newNumPages: number,
  onPageChange: (page: number) => void,
  onOldDocumentLoad: (value: { numPages: number }) => void,
  onNewDocumentLoad: (value: { numPages: number }) => void,
): ComparisonPaging {
  return {
    pageNumber: snapshot.pageNumber,
    ...comparisonPageState(snapshot.pageNumber, oldNumPages, newNumPages),
    onPageChange,
    onOldDocumentLoad,
    onNewDocumentLoad,
  }
}

interface VersionCompareProps {
  projectId: string
  oldVersion: FileVersion
  newVersion: FileVersion
  oldFileUrl: string
  newFileUrl: string
  fileName: string
  oldDfmItems?: DfmItem[]
  newDfmItems?: DfmItem[]
  onClose: () => void
}

export function VersionCompare({
  projectId,
  oldVersion,
  newVersion,
  oldFileUrl,
  newFileUrl,
  fileName,
  oldDfmItems = EMPTY_DFM_ITEMS,
  newDfmItems = EMPTY_DFM_ITEMS,
  onClose,
}: VersionCompareProps) {
  const [mode, setMode] = useState<CompareMode>('side-by-side')
  const [overlayOpacity, setOverlayOpacity] = useState(50)
  const [showPins, setShowPins] = useState(false)
  const [overlayPinVersion, setOverlayPinVersion] = useState<'v1' | 'v2' | 'both'>('both')
  const [pinMenuOpen, setPinMenuOpen] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [oldNumPages, setOldNumPages] = useState(1)
  const [newNumPages, setNewNumPages] = useState(1)
  const [modeSnapshots, setModeSnapshots] = useState<ModeSnapshots>(() => ({
    'side-by-side': { oldFileUrl, newFileUrl, pageNumber: 1 },
  }))
  const pinMenuRef = useRef<HTMLDivElement>(null)

  const activateMode = useCallback((nextMode: CompareMode) => {
    setModeSnapshots((current) => {
      const existing = current[nextMode]
      if (existing) {
        if (existing.pageNumber === currentPage) return current
        return { ...current, [nextMode]: { ...existing, pageNumber: currentPage } }
      }
      return {
        ...current,
        [nextMode]: { oldFileUrl, newFileUrl, pageNumber: currentPage },
      }
    })
    setMode(nextMode)
    setPinMenuOpen(false)
  }, [currentPage, newFileUrl, oldFileUrl])

  const handleOldDocumentLoad = useCallback(({ numPages }: { numPages: number }) => {
    setOldNumPages(Math.max(1, numPages))
  }, [])
  const handleNewDocumentLoad = useCallback(({ numPages }: { numPages: number }) => {
    setNewNumPages(Math.max(1, numPages))
  }, [])
  const changeModePage = useCallback((targetMode: CompareMode, page: number) => {
    setCurrentPage(page)
    setModeSnapshots((current) => {
      const existing = current[targetMode]
      if (!existing || existing.pageNumber === page) return current
      return { ...current, [targetMode]: { ...existing, pageNumber: page } }
    })
  }, [])
  const changeSplitPage = useCallback(
    (page: number) => changeModePage('side-by-side', page),
    [changeModePage],
  )
  const changeOverlayPage = useCallback(
    (page: number) => changeModePage('overlay', page),
    [changeModePage],
  )
  const changeDiffPage = useCallback(
    (page: number) => changeModePage('diff', page),
    [changeModePage],
  )

  useEffect(() => {
    if (!pinMenuOpen) return
    const onMouseDown = (event: MouseEvent) => {
      if (!pinMenuRef.current?.contains(event.target as Node)) setPinMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPinMenuOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [pinMenuOpen])

  const oldKind = resolveFileKind(fileName, oldVersion.mime_type)
  const newKind = resolveFileKind(fileName, newVersion.mime_type)
  const mismatched = oldKind !== newKind
  const versionDisplayMap = useVersionDisplayMap(projectId).data
  const oldDisplay = useMemo(
    () => resolveVersionDisplay(oldVersion.id, versionDisplayMap, oldVersion),
    [oldVersion, versionDisplayMap],
  )
  const newDisplay = useMemo(
    () => resolveVersionDisplay(newVersion.id, versionDisplayMap, newVersion),
    [newVersion, versionDisplayMap],
  )
  const splitSnapshot = modeSnapshots['side-by-side']!
  const overlaySnapshot = modeSnapshots.overlay
  const diffSnapshot = modeSnapshots.diff
  const splitPaging = useMemo(
    () => comparisonPaging(
      splitSnapshot,
      oldNumPages,
      newNumPages,
      changeSplitPage,
      handleOldDocumentLoad,
      handleNewDocumentLoad,
    ),
    [
      changeSplitPage,
      handleNewDocumentLoad,
      handleOldDocumentLoad,
      newNumPages,
      oldNumPages,
      splitSnapshot,
    ],
  )
  const overlayPaging = useMemo(
    () => overlaySnapshot
      ? comparisonPaging(
          overlaySnapshot,
          oldNumPages,
          newNumPages,
          changeOverlayPage,
          handleOldDocumentLoad,
          handleNewDocumentLoad,
        )
      : null,
    [
      changeOverlayPage,
      handleNewDocumentLoad,
      handleOldDocumentLoad,
      newNumPages,
      oldNumPages,
      overlaySnapshot,
    ],
  )
  const diffPaging = useMemo(
    () => diffSnapshot
      ? comparisonPaging(
          diffSnapshot,
          oldNumPages,
          newNumPages,
          changeDiffPage,
          handleOldDocumentLoad,
          handleNewDocumentLoad,
        )
      : null,
    [
      changeDiffPage,
      handleNewDocumentLoad,
      handleOldDocumentLoad,
      newNumPages,
      oldNumPages,
      diffSnapshot,
    ],
  )
  const activePaging = mode === 'side-by-side' ? splitPaging : mode === 'overlay' ? overlayPaging : diffPaging

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-muted/30">
      <div className="flex min-h-12 items-center justify-between gap-3 border-b border-border bg-background px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-semibold text-foreground hover:bg-accent"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to version history
          </button>
          <span className="h-5 w-px bg-border" aria-hidden="true" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-foreground">Drawing comparison</p>
            <p className="truncate text-[10px] text-muted-foreground">
              {oldDisplay.label} → {newDisplay.label}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {mode === 'overlay' && (
            <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-2 py-1">
              <span className="text-xs font-medium text-foreground">Top layer opacity</span>
              <div className="relative flex h-5 w-28 items-center">
                <span
                  data-testid="overlay-opacity-track"
                  aria-hidden="true"
                  className="absolute inset-x-0 h-2 overflow-hidden rounded-full border border-border bg-muted shadow-inner"
                >
                  <span
                    className="block h-full bg-primary"
                    style={{ width: `${overlayOpacity}%` }}
                  />
                </span>
                <input
                  aria-label="Top layer opacity"
                  type="range"
                  min={0}
                  max={100}
                  value={overlayOpacity}
                  onChange={(event) => setOverlayOpacity(Number(event.target.value))}
                  className="absolute inset-0 h-5 w-full cursor-pointer appearance-none rounded-full bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-background [&::-moz-range-thumb]:bg-primary [&::-moz-range-thumb]:shadow-md [&::-moz-range-track]:h-2 [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:h-2 [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:mt-[-4px] [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-background [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-md"
                />
              </div>
              <span className="min-w-[32px] text-xs font-medium tabular-nums text-foreground">
                {overlayOpacity}%
              </span>
            </div>
          )}

          <div className="flex items-center rounded-lg border border-border bg-muted/50 p-0.5">
            <Tooltip>
              <TooltipTrigger
                aria-label="Split comparison"
                aria-pressed={mode === 'side-by-side'}
                onClick={() => activateMode('side-by-side')}
                className={cn(
                  'flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors',
                  mode === 'side-by-side'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Columns2 className="h-4 w-4" />
                <span className="hidden lg:inline">Split</span>
              </TooltipTrigger>
              <TooltipContent side="bottom">Side by side</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                aria-label="Overlay comparison"
                aria-pressed={mode === 'overlay'}
                disabled={mismatched}
                onClick={() => {
                  if (!mismatched) activateMode('overlay')
                }}
                className={cn(
                  'flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors',
                  mode === 'overlay'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                  mismatched && 'cursor-not-allowed opacity-40',
                )}
              >
                <Layers className="h-4 w-4" />
                <span className="hidden lg:inline">Overlay</span>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {mismatched ? 'Overlay requires matching file types' : 'Overlay'}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                aria-label="Changes comparison"
                aria-pressed={mode === 'diff'}
                disabled={mismatched}
                onClick={() => {
                  if (!mismatched) activateMode('diff')
                }}
                className={cn(
                  'flex h-7 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors',
                  mode === 'diff'
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                  mismatched && 'cursor-not-allowed opacity-40',
                )}
              >
                <GitCompareArrows className="h-4 w-4" />
                <span className="hidden lg:inline">Changes</span>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {mismatched ? 'Computed changes require matching file types' : 'Computed changes'}
              </TooltipContent>
            </Tooltip>
          </div>

          {mode !== 'diff' && (
            <div ref={pinMenuRef} className="relative flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger
                  aria-label={showPins ? 'Hide comments' : 'Show comments'}
                  aria-pressed={showPins}
                  onClick={() => {
                    setShowPins((current) => !current)
                    setPinMenuOpen(false)
                  }}
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-md transition-colors',
                    showPins
                      ? 'bg-primary text-primary-foreground hover:bg-[var(--k-accent-hover)]'
                      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  <MessageSquare className="h-4 w-4" />
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {showPins ? 'Hide comments' : 'Show comments'}
                </TooltipContent>
              </Tooltip>

              {mode === 'overlay' && showPins && (
                <Tooltip>
                  <TooltipTrigger
                    aria-label={`Filter comments: ${overlayPinVersion === 'both' ? 'Both versions' : overlayPinVersion === 'v1' ? 'Old version only' : 'New version only'}`}
                    aria-haspopup="menu"
                    aria-expanded={pinMenuOpen}
                    onClick={() => setPinMenuOpen((current) => !current)}
                    className="flex h-7 items-center gap-0.5 rounded-md bg-primary px-1.5 text-[10px] font-semibold uppercase tracking-wider text-primary-foreground hover:bg-[var(--k-accent-hover)]"
                  >
                    {overlayPinVersion === 'both' ? 'Both' : overlayPinVersion === 'v1' ? 'Old' : 'New'}
                    <ChevronDown className="h-3 w-3" />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">Choose comment versions</TooltipContent>
                </Tooltip>
              )}

              {mode === 'overlay' && showPins && pinMenuOpen && (
                <div
                  role="menu"
                  aria-label="Comment versions"
                  className="animate-popover-in-150 absolute right-0 top-full z-50 mt-1 w-40 rounded-lg border border-border bg-background p-1 shadow-lg"
                >
                  {(['both', 'v1', 'v2'] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={overlayPinVersion === value}
                      onClick={() => {
                        setOverlayPinVersion(value)
                        setPinMenuOpen(false)
                      }}
                      className={cn(
                        'flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition-colors',
                        overlayPinVersion === value
                          ? 'bg-accent font-medium text-primary'
                          : 'text-foreground hover:bg-accent',
                      )}
                    >
                      <span>
                        {value === 'both' ? 'Both versions' : value === 'v1' ? 'Old version only' : 'New version only'}
                      </span>
                      {overlayPinVersion === value && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <Tooltip>
            <TooltipTrigger
              aria-label="Exit comparison"
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <X className="h-4 w-4" />
            </TooltipTrigger>
            <TooltipContent side="bottom">Exit comparison</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {mismatched && (
        <div className="flex items-start gap-2 border-b border-kyumi-warning bg-kyumi-warning-bg px-4 py-2 text-xs text-kyumi-warning-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Versions are different file types: computed changes are not available. Each panel renders in its native viewer.
          </span>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {modeSnapshots['side-by-side'] && (
          <div
            data-testid="comparison-mode-side-by-side"
            hidden={mode !== 'side-by-side'}
            aria-hidden={mode !== 'side-by-side'}
            className="absolute inset-0 flex min-h-0"
          >
            <SideBySideView
              oldVersion={oldVersion}
              newVersion={newVersion}
              oldDisplay={oldDisplay}
              newDisplay={newDisplay}
              oldFileUrl={splitSnapshot.oldFileUrl}
              newFileUrl={splitSnapshot.newFileUrl}
              oldKind={oldKind}
              newKind={newKind}
              fileName={fileName}
              oldDfmItems={oldDfmItems}
              newDfmItems={newDfmItems}
              showPins={showPins}
              paging={splitPaging}
              active={mode === 'side-by-side'}
            />
          </div>
        )}
        {overlaySnapshot && overlayPaging && (
          <div
            data-testid="comparison-mode-overlay"
            hidden={mode !== 'overlay'}
            aria-hidden={mode !== 'overlay'}
            className="absolute inset-0 flex min-h-0"
          >
            <OverlayView
              oldVersion={oldVersion}
              newVersion={newVersion}
              oldDisplay={oldDisplay}
              newDisplay={newDisplay}
              oldFileUrl={overlaySnapshot.oldFileUrl}
              newFileUrl={overlaySnapshot.newFileUrl}
              overlayOpacity={overlayOpacity}
              oldKind={oldKind}
              newKind={newKind}
              fileName={fileName}
              oldDfmItems={oldDfmItems}
              newDfmItems={newDfmItems}
              showPins={showPins}
              pinVersion={overlayPinVersion}
              paging={overlayPaging}
              active={mode === 'overlay'}
            />
          </div>
        )}
        {diffSnapshot && diffPaging && (
          <div
            data-testid="comparison-mode-diff"
            hidden={mode !== 'diff'}
            aria-hidden={mode !== 'diff'}
            className="absolute inset-0 flex min-h-0"
          >
            <DiffView
              oldFileUrl={diffSnapshot.oldFileUrl}
              newFileUrl={diffSnapshot.newFileUrl}
              oldKind={oldKind}
              newKind={newKind}
              fileName={fileName}
              paging={diffPaging}
            />
          </div>
        )}
        {activePaging && <ComparisonPageControls paging={activePaging} />}
      </div>
    </div>
  )
}
