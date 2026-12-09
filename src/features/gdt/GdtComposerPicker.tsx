import { useState } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { GdtIcon } from '@/features/_shared'
import {
  GDT_GROUP_LABELS,
  GDT_GROUP_ORDER,
  GDT_SYMBOLS,
  type GdtGroup,
  type GdtSymbolKey,
} from '@/components/gdt/symbols'

export interface GdtComposerPickerProps {
  /** A symbol tile was chosen - the host arms GD&T placement with it. */
  onSelect: (key: GdtSymbolKey) => void
  /** Close the picker and return the comment box footer to normal mode. */
  onCancel: () => void
}

type CategoryFilter = 'all' | GdtGroup

const SYMBOL_KEYS = Object.keys(GDT_SYMBOLS) as GdtSymbolKey[]

/**
 * The GD&T symbol picker rendered INSIDE the comment box footer (Comment Box -
 * Voice mockup) - category segments, a glyph grid of the 14 ASME Y14.5 symbols,
 * and a hover-name line. Replaces the old toolbar segment; the dfm comment
 * surfaces receive it as an injected render-prop from the composition side, so
 * dfm never imports the gdt feature.
 */
export function GdtComposerPicker({ onSelect, onCancel }: GdtComposerPickerProps) {
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [hovered, setHovered] = useState<GdtSymbolKey | null>(null)

  const visibleKeys = category === 'all'
    ? SYMBOL_KEYS
    : SYMBOL_KEYS.filter((key) => GDT_SYMBOLS[key].group === category)
  const hoveredMeta = hovered ? GDT_SYMBOLS[hovered] : null

  return (
    <div className="border-t border-border bg-muted">
      {/* Header */}
      <div className="flex items-center gap-2 px-3.5 pb-2 pt-2.5">
        <GdtIcon className="h-[15px] w-[15px] text-primary" />
        <span className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
          Choose a GD&T symbol
        </span>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel GD&T"
          title="Cancel"
          className="ml-auto flex h-[26px] w-[26px] items-center justify-center rounded-[7px] text-muted-foreground transition-colors hover:bg-background"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Category segments */}
      <div
        role="group"
        aria-label="GD&T symbol category"
        className="flex flex-wrap gap-1 border-b border-border px-3 pb-2"
      >
        {([['all', 'All'] as const, ...GDT_GROUP_ORDER.map((group) => [group, GDT_GROUP_LABELS[group]] as const)]).map(
          ([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setCategory(value)}
              aria-pressed={category === value}
              className={cn(
                'rounded-[7px] px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
                category === value
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:bg-background',
              )}
            >
              {label}
            </button>
          ),
        )}
      </div>

      {/* Symbol grid */}
      <div className="grid grid-cols-6 gap-1.5 px-3 pb-2 pt-3">
        {visibleKeys.map((key) => {
          const { Icon, label } = GDT_SYMBOLS[key]
          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelect(key)}
              onMouseEnter={() => setHovered(key)}
              onMouseLeave={() => setHovered(null)}
              onFocus={() => setHovered(key)}
              onBlur={() => setHovered(null)}
              aria-label={label}
              className="flex h-9 items-center justify-center rounded-[9px] border border-border bg-background text-foreground transition-colors hover:border-primary hover:bg-accent"
            >
              <Icon size={20} />
            </button>
          )
        })}
      </div>

      {/* Hover-name line */}
      <div aria-live="polite" className="min-h-[20px] px-3.5 pb-3 text-[13px] text-muted-foreground">
        {hoveredMeta
          ? `${hoveredMeta.label} · ${GDT_GROUP_LABELS[hoveredMeta.group]}`
          : 'Focus or hover a symbol to see its name'}
      </div>
    </div>
  )
}
