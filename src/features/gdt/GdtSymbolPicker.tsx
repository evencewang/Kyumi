import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { GDT_GROUP_LABELS, GDT_GROUP_ORDER, GDT_SYMBOLS, type GdtSymbolKey } from '@/components/gdt/symbols'

interface GdtSymbolPickerProps {
  value: GdtSymbolKey | null
  onChange: (key: GdtSymbolKey) => void
  /** Controlled open state. When given the picker drops its own trigger and the
   *  host (e.g. the markup toolbar's Datum button) owns the toggle. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Element the portal grid is positioned under when the host owns the trigger. */
  anchorRef?: RefObject<HTMLElement | null>
}

// Popover grid of the 14 ASME Y14.5 symbols, grouped by characteristic
// (Form / Orientation / Location / Runout / Profile). Uses a portal so the
// popover isn't clipped by the toolbar's overflow container.
export function GdtSymbolPicker({ value, onChange, open: openProp, onOpenChange, anchorRef }: GdtSymbolPickerProps) {
  const controlled = openProp !== undefined
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlled ? openProp : uncontrolledOpen
  const [rect, setRect] = useState<DOMRect | null>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const anchor: RefObject<HTMLElement | null> = anchorRef ?? buttonRef

  const meta = value ? GDT_SYMBOLS[value] : null
  const SelectedIcon = meta?.Icon

  const setOpen = (next: boolean) => {
    if (controlled) onOpenChange?.(next)
    else setUncontrolledOpen(next)
  }

  const toggle = () => {
    if (!open && anchor.current) {
      setRect(anchor.current.getBoundingClientRect())
    }
    setOpen(!open)
  }

  useLayoutEffect(() => {
    if (!open || !anchor.current) return
    const update = () => {
      if (anchor.current) setRect(anchor.current.getBoundingClientRect())
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [anchor, open])

  useEffect(() => {
    if (!open) return
    const handleClick = (event: MouseEvent) => {
      const target = event.target as Node
      if (
        buttonRef.current?.contains(target) ||
        anchor.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return
      }
      setOpen(false)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // The viewer takeover closes the whole viewer on an Escape it sees
      // undefended (it checks `defaultPrevented`); closing this grid must only
      // close the grid (Jimmy, 18 Sep 2026).
      event.preventDefault()
      setOpen(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, controlled, onOpenChange, open])

  const handlePick = (key: GdtSymbolKey) => {
    onChange(key)
    setOpen(false)
  }

  return (
    <>
      {!controlled && (
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        className={cn(
          'inline-flex h-7 items-center gap-1.5 rounded border px-2 text-[11px] font-medium transition-colors',
          open
            ? 'border-primary bg-accent text-primary'
            : 'border-border bg-background text-foreground hover:bg-muted',
        )}
      >
        {SelectedIcon ? (
          <>
            <SelectedIcon size={14} />
            <span>{meta?.label}</span>
          </>
        ) : (
          <span className="text-muted-foreground">Choose symbol</span>
        )}
        <ChevronDown className="h-3 w-3 text-muted-foreground" />
      </button>
      )}


      {open &&
        rect &&
        createPortal(
          <div
            ref={popoverRef}
            className="fixed z-[100] w-[320px] rounded-md border border-border bg-background p-2 shadow-lg"
            style={{ top: rect.bottom + 6, left: rect.left }}
          >
            {GDT_GROUP_ORDER.map((group) => {
              const keys = (Object.keys(GDT_SYMBOLS) as GdtSymbolKey[]).filter(
                (k) => GDT_SYMBOLS[k].group === group,
              )
              return (
                <div key={group} className="mb-2 last:mb-0">
                  <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {GDT_GROUP_LABELS[group]}
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {keys.map((key) => {
                      const symbolMeta = GDT_SYMBOLS[key]
                      const Icon = symbolMeta.Icon
                      const isActive = value === key
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handlePick(key)}
                          title={symbolMeta.label}
                          className={cn(
                            'flex h-12 flex-col items-center justify-center gap-0.5 rounded border text-[9px] transition-colors',
                            isActive
                              ? 'border-primary bg-accent text-primary'
                              : 'border-border bg-background text-[var(--k-text-secondary)] hover:border-border hover:bg-muted',
                          )}
                        >
                          <Icon size={18} />
                          <span className="leading-none">{symbolMeta.label.split(' ')[0]}</span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>,
          document.body,
        )}
    </>
  )
}
