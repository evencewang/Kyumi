import { Maximize2, Minus, Plus } from 'lucide-react'

export interface MasterNodeTreeCameraControlsProps {
  onFit: () => void
  onZoomIn: () => void
  onZoomOut: () => void
}

export function MasterNodeTreeCameraControls({
  onFit,
  onZoomIn,
  onZoomOut,
}: MasterNodeTreeCameraControlsProps) {
  return (
    <div aria-label="Camera controls" className="mnt-browse-camera-controls" role="toolbar">
      <button aria-label="Zoom out" onClick={onZoomOut} type="button">
        <Minus aria-hidden="true" />
      </button>
      <button aria-label="Fit visible graph" onClick={onFit} type="button">
        <Maximize2 aria-hidden="true" />
      </button>
      <button aria-label="Zoom in" onClick={onZoomIn} type="button">
        <Plus aria-hidden="true" />
      </button>
    </div>
  )
}
