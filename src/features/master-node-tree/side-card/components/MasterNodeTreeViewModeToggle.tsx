import { KyumiButton } from '@/components/ui/kyumi-actions'

import type { MasterNodeTreeViewerMode } from '../../snapshot-collaboration/types'

import '../side-card.css'

const MODES: readonly { mode: MasterNodeTreeViewerMode; label: string }[] = [
  { mode: '3d', label: '3D' },
  { mode: '2d', label: '2D' },
]

/**
 * The 3D | 2D control of the side card's preview, reused (R326): the same
 * pill and tabs, drawn from the preview's own recipe. The viewer's head
 * carries it when the revision or draft it shows has both a model and a
 * drawing; the tab of the view on show is pressed, and the other one
 * switches to it.
 */
export function MasterNodeTreeViewModeToggle({
  className,
  disabled = false,
  mode,
  onSwitch,
}: {
  className?: string
  disabled?: boolean
  mode: MasterNodeTreeViewerMode
  onSwitch: (mode: MasterNodeTreeViewerMode) => void
}) {
  return (
    <div
      aria-label="View"
      className={`k-mnt-side-card__preview-switcher${className ? ` ${className}` : ''}`}
      role="group"
    >
      {MODES.map((option) => (
        <KyumiButton
          aria-pressed={option.mode === mode}
          className="k-mnt-side-card__preview-tab"
          disabled={disabled}
          key={option.mode}
          onClick={() => { if (option.mode !== mode) onSwitch(option.mode) }}
          variant="ghost"
        >
          {option.label}
        </KyumiButton>
      ))}
    </div>
  )
}
