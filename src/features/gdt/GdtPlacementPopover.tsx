import { useEffect, useState } from 'react'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'
import { GDT_SYMBOLS, type GdtPayload, type GdtSymbolKey } from '@/components/gdt/symbols'
import { IssueSeverityChoice } from '@/features/_shared'
import type { IssuePinSeverityWire } from '@/features/_shared'

interface GdtPlacementPopoverProps {
  symbol: GdtSymbolKey
  onCancel: () => void
  onSave: (payload: GdtPayload) => void
  onPayloadChange?: (payload: GdtPayload) => void
  submitting?: boolean
}

// Form content for building a Feature Control Frame payload on placement.
// Positioning and gesture isolation are handled by the shared CommentPopover.
export function GdtPlacementPopover({
  symbol,
  onCancel,
  onSave,
  onPayloadChange,
  submitting = false,
}: GdtPlacementPopoverProps) {
  const meta = GDT_SYMBOLS[symbol]
  const [tolerance, setTolerance] = useState('')
  const [hasDiameter, setHasDiameter] = useState(false)
  const [modifier, setModifier] = useState<GdtPayload['modifier']>(null)
  const [datumA, setDatumA] = useState(meta.requiresDatum ? 'A' : '')
  const [datumB, setDatumB] = useState('')
  const [datumC, setDatumC] = useState('')
  const [severity, setSeverity] = useState<IssuePinSeverityWire | null>(null)
  const [severityGap, setSeverityGap] = useState(false)

  const trimmedTol = tolerance.trim()
  const trimmedA = datumA.trim()
  const canSave =
    trimmedTol.length > 0 &&
    (!meta.requiresDatum || trimmedA.length > 0) &&
    !submitting

  const previewPayload: GdtPayload = {
    symbol,
    tolerance: trimmedTol || '0.1',
    hasDiameter,
    modifier,
    datumA: trimmedA || null,
    datumB: datumB.trim() || null,
    datumC: datumC.trim() || null,
  }

  useEffect(() => {
    onPayloadChange?.(previewPayload)
    // previewPayload is derived fresh each render; intentionally depend on primitives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, trimmedTol, hasDiameter, modifier, trimmedA, datumB, datumC])

  const handleSave = () => {
    if (!canSave) return
    if (!severity) { setSeverityGap(true); return }
    onSave({
      severity,
      symbol,
      tolerance: trimmedTol,
      hasDiameter,
      modifier,
      datumA: trimmedA || null,
      datumB: datumB.trim() || null,
      datumC: datumC.trim() || null,
    })
  }

  return (
    <>
      <div className="space-y-3 px-3.5 py-3">
        <IssueSeverityChoice disabled={submitting} onChange={(value) => { setSeverity(value); setSeverityGap(false) }} value={severity} />
        {severityGap && !severity ? <p role="alert">Pick a severity.</p> : null}
        <div>
          <label className="mb-1 block text-[11px] font-medium text-[var(--k-text-secondary)]">
            Tolerance <span className="text-kyumi-critical-text">*</span>
          </label>
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1 text-[11px] text-[var(--k-text-secondary)]">
              <input
                type="checkbox"
                checked={hasDiameter}
                onChange={(e) => setHasDiameter(e.target.checked)}
                className="h-3 w-3 accent-[#0D9488]"
              />
              ⌀
            </label>
            <input
              type="text"
              value={tolerance}
              onChange={(e) => setTolerance(e.target.value)}
              placeholder="0.1"
              autoFocus
              className="h-8 flex-1 rounded border border-border px-2 text-sm font-mono text-foreground outline-none focus:border-primary"
            />
            <select
              value={modifier ?? ''}
              onChange={(e) => setModifier((e.target.value || null) as GdtPayload['modifier'])}
              className="h-8 w-14 shrink-0 rounded border border-border bg-background px-1 text-center text-xs text-foreground outline-none focus:border-primary"
              title="Material condition (MMC / LMC / RFS)"
            >
              <option value="">{EMPTY_DISPLAY}</option>
              <option value="M" title="Maximum Material Condition">Ⓜ</option>
              <option value="L" title="Least Material Condition">Ⓛ</option>
              <option value="S" title="Regardless of Feature Size">Ⓢ</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--k-text-secondary)]">
              Datum A{meta.requiresDatum && <span className="text-kyumi-critical-text"> *</span>}
            </label>
            <input
              type="text"
              value={datumA}
              onChange={(e) => setDatumA(e.target.value.toUpperCase().slice(0, 2))}
              placeholder="A"
              className="h-8 w-full rounded border border-border px-2 text-sm font-mono text-foreground outline-none focus:border-primary"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--k-text-secondary)]">Datum B</label>
            <input
              type="text"
              value={datumB}
              onChange={(e) => setDatumB(e.target.value.toUpperCase().slice(0, 2))}
              placeholder="B"
              className="h-8 w-full rounded border border-border px-2 text-sm font-mono text-foreground outline-none focus:border-primary"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-[var(--k-text-secondary)]">Datum C</label>
            <input
              type="text"
              value={datumC}
              onChange={(e) => setDatumC(e.target.value.toUpperCase().slice(0, 2))}
              placeholder="C"
              className="h-8 w-full rounded border border-border px-2 text-sm font-mono text-foreground outline-none focus:border-primary"
            />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-3.5 py-2.5">
        <button
          onClick={onCancel}
          className="h-7 rounded border border-border bg-background px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted"
        >
          Cancel
        </button>
        <button
          onClick={handleSave}
          disabled={!canSave}
          className="h-7 rounded bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:bg-[var(--k-accent-hover)] disabled:cursor-not-allowed disabled:bg-border disabled:text-muted-foreground"
        >
          {submitting ? 'Saving…' : 'Place'}
        </button>
      </div>
    </>
  )
}
