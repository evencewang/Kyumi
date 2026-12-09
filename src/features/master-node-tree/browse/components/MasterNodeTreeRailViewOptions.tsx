import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'

import type { MasterNodeTreeRailDensity } from '../use-rail-view-options'

export interface MasterNodeTreeRailViewOptionsProps {
  density: MasterNodeTreeRailDensity
  onCollapseAll: () => void
  onDensityChange: (density: MasterNodeTreeRailDensity) => void
  onShowKindGlyphsChange: (showKindGlyphs: boolean) => void
  onShowRevisionsChange: (showRevisions: boolean) => void
  showKindGlyphs: boolean
  showRevisions: boolean
}

const DENSITIES: readonly { id: MasterNodeTreeRailDensity; label: string }[] = [
  { id: 'baseline', label: 'Baseline' },
  { id: 'compact', label: 'Compact' },
]

function ViewOptionSwitch({
  checked,
  label,
  onChange,
}: {
  checked: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <div className="mnt-browse-rail__view-row">
      <span className="mnt-browse-rail__view-label">{label}</span>
      <button
        aria-checked={checked}
        aria-label={label}
        className="mnt-browse-rail__switch"
        onClick={() => onChange(!checked)}
        role="switch"
        type="button"
      >
        <span aria-hidden="true" className="mnt-browse-rail__switch-knob" />
      </button>
    </div>
  )
}

/**
 * The adjuster beside the search field (4a-A). The density buttons and the two
 * switches are plain controls, not menu items: a setting is picked and looked
 * at, so the popover stays open. Only "Collapse all" is an item — it acts and
 * the popover is done.
 */
export function MasterNodeTreeRailViewOptions({
  density,
  onCollapseAll,
  onDensityChange,
  onShowKindGlyphsChange,
  onShowRevisionsChange,
  showKindGlyphs,
  showRevisions,
}: MasterNodeTreeRailViewOptionsProps) {
  return (
    <KyumiMenu>
      <KyumiMenuTrigger
        aria-haspopup="menu"
        aria-label="View options"
        className="mnt-browse-rail__adjuster"
        type="button"
      >
        <KyumiIcon name="view-options" />
      </KyumiMenuTrigger>
      <KyumiMntMenuContent
        align="end"
        aria-label="View options"
        className="mnt-browse-rail__view-menu"
        side="bottom"
      >
        <div
          aria-label="Density"
          className="mnt-browse-rail__segmented"
          role="group"
        >
          {DENSITIES.map((option) => (
            <button
              aria-pressed={density === option.id}
              className={cn(
                'mnt-browse-rail__segment',
                density === option.id && 'is-active',
              )}
              key={option.id}
              onClick={() => onDensityChange(option.id)}
              type="button"
            >
              {option.label}
            </button>
          ))}
        </div>

        <ViewOptionSwitch
          checked={showRevisions}
          label="Show revisions"
          onChange={onShowRevisionsChange}
        />
        <ViewOptionSwitch
          checked={showKindGlyphs}
          label="Kind glyphs"
          onChange={onShowKindGlyphsChange}
        />
        {/* "Issues on the stage" moved to the stage's own View settings (01g ref 7, B). */}

        <DropdownMenuSeparator className="mnt-browse-rail__view-sep" />

        <KyumiMenuItem onClick={onCollapseAll}>Collapse all</KyumiMenuItem>
      </KyumiMntMenuContent>
    </KyumiMenu>
  )
}
