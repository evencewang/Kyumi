import { useEffect } from 'react'

interface DwgViewerProps {
  url: string
  fileName?: string
  captureMode?: boolean
  onCapture?: (dataUrl: string | null) => void
}

export function DwgViewer({ captureMode, onCapture }: DwgViewerProps) {
  useEffect(() => {
    if (captureMode) onCapture?.(null)
  }, [captureMode, onCapture])

  if (captureMode) return null

  return (
    <div className="flex h-full items-center justify-center p-4 text-sm text-muted-foreground">
      DWG preview is unavailable in this release.
    </div>
  )
}
