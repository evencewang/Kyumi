import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { VersionDisplay } from '@/features/_shared'
import type { DfmItem, FileVersion } from '@/types'
import {
  FilePanelContent,
  GestureSurface,
  VersionBadge,
  type ComparisonPaging,
} from './shared'
import type { FileKind } from './types'

interface SideBySideViewProps {
  oldVersion: FileVersion
  newVersion: FileVersion
  oldDisplay: VersionDisplay
  newDisplay: VersionDisplay
  oldFileUrl: string
  newFileUrl: string
  oldKind: FileKind
  newKind: FileKind
  fileName: string
  oldDfmItems: DfmItem[]
  newDfmItems: DfmItem[]
  showPins: boolean
  paging: ComparisonPaging
  active: boolean
}

export const SideBySideView = memo(function SideBySideView({
  oldVersion,
  newVersion,
  oldDisplay,
  newDisplay,
  oldFileUrl,
  newFileUrl,
  oldKind,
  newKind,
  fileName,
  oldDfmItems,
  newDfmItems,
  showPins,
  paging,
  active,
}: SideBySideViewProps) {
  const [leftZoom, setLeftZoom] = useState(80)
  const [leftPan, setLeftPan] = useState({ x: 0, y: 0 })
  const [rightZoom, setRightZoom] = useState(80)
  const [rightPan, setRightPan] = useState({ x: 0, y: 0 })
  const [splitPercent, setSplitPercent] = useState(50)
  const containerRef = useRef<HTMLDivElement>(null)
  const resizingRef = useRef(false)
  const hoveredPaneRef = useRef<'old' | 'new' | null>(null)

  useEffect(() => {
    if (!active) {
      hoveredPaneRef.current = null
      return
    }

    const handleFitShortcut = (event: KeyboardEvent) => {
      const target = event.target
      if (target instanceof HTMLElement && target.matches('input, textarea, [contenteditable="true"]')) return
      if (event.metaKey || event.ctrlKey || event.altKey || event.key.toLowerCase() !== 'f') return
      const pane = hoveredPaneRef.current
      if (!pane) return

      event.preventDefault()
      event.stopImmediatePropagation()
      if (pane === 'old') {
        setLeftZoom(100)
        setLeftPan({ x: 0, y: 0 })
      } else {
        setRightZoom(100)
        setRightPan({ x: 0, y: 0 })
      }
    }

    window.addEventListener('keydown', handleFitShortcut, { capture: true })
    return () => window.removeEventListener('keydown', handleFitShortcut, { capture: true })
  }, [active])

  const resizeFromPointer = useCallback((clientX: number) => {
    const bounds = containerRef.current?.getBoundingClientRect()
    if (!bounds || bounds.width <= 0) return
    const next = ((clientX - bounds.left) / bounds.width) * 100
    setSplitPercent(Math.min(80, Math.max(20, next)))
  }, [])

  const resizeFromKeyboard = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      setSplitPercent((current) => Math.max(20, current - 5))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      setSplitPercent((current) => Math.min(80, current + 5))
    } else if (event.key === 'Home') {
      event.preventDefault()
      setSplitPercent(20)
    } else if (event.key === 'End') {
      event.preventDefault()
      setSplitPercent(80)
    }
  }, [])

  return (
    <div ref={containerRef} className="relative flex flex-1 overflow-hidden">
      <div
        id="old-version-pane"
        className="relative flex min-w-0 shrink-0 flex-col"
        style={{ width: `${splitPercent}%` }}
        onMouseEnter={() => { hoveredPaneRef.current = 'old' }}
        onMouseLeave={() => { hoveredPaneRef.current = null }}
      >
        <div className="absolute left-3 top-3 z-20">
          <VersionBadge version={oldVersion} display={oldDisplay} variant="old" />
        </div>
        <GestureSurface zoom={leftZoom} setZoom={setLeftZoom} pan={leftPan} setPan={setLeftPan}>
          <FilePanelContent
            fileUrl={oldFileUrl}
            kind={oldKind}
            fileName={fileName}
            pinItems={oldDfmItems}
            showPins={showPins}
            pageNumber={paging.pageNumber}
            pagePresent={paging.oldPagePresent}
            onPdfLoadSuccess={paging.onOldDocumentLoad}
          />
        </GestureSurface>
      </div>

      <div
        role="separator"
        aria-label="Resize comparison panes"
        aria-orientation="vertical"
        aria-controls="old-version-pane new-version-pane"
        aria-valuemin={20}
        aria-valuemax={80}
        aria-valuenow={Math.round(splitPercent)}
        tabIndex={0}
        onKeyDown={resizeFromKeyboard}
        onDoubleClick={() => setSplitPercent(50)}
        onPointerDown={(event) => {
          resizingRef.current = true
          event.currentTarget.setPointerCapture?.(event.pointerId)
          resizeFromPointer(event.clientX)
        }}
        onPointerMove={(event) => {
          if (resizingRef.current) resizeFromPointer(event.clientX)
        }}
        onPointerUp={(event) => {
          resizingRef.current = false
          if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
            event.currentTarget.releasePointerCapture?.(event.pointerId)
          }
        }}
        onPointerCancel={() => {
          resizingRef.current = false
        }}
        className="group relative z-20 w-3 shrink-0 cursor-col-resize bg-border/40 outline-none hover:bg-primary/10 focus-visible:bg-primary/10"
      >
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover:bg-primary group-focus-visible:bg-primary" />
        <span className="absolute left-1/2 top-1/2 h-10 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-background shadow-sm ring-1 ring-border" />
      </div>

      <div
        id="new-version-pane"
        className="relative flex min-w-0 flex-1 flex-col"
        onMouseEnter={() => { hoveredPaneRef.current = 'new' }}
        onMouseLeave={() => { hoveredPaneRef.current = null }}
      >
        <div className="absolute left-3 top-3 z-20">
          <VersionBadge version={newVersion} display={newDisplay} variant="new" />
        </div>
        <GestureSurface zoom={rightZoom} setZoom={setRightZoom} pan={rightPan} setPan={setRightPan}>
          <FilePanelContent
            fileUrl={newFileUrl}
            kind={newKind}
            fileName={fileName}
            pinItems={newDfmItems}
            showPins={showPins}
            pageNumber={paging.pageNumber}
            pagePresent={paging.newPagePresent}
            onPdfLoadSuccess={paging.onNewDocumentLoad}
          />
        </GestureSurface>
      </div>
    </div>
  )
})
