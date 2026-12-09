import { EMPTY_DISPLAY } from '@/lib/ui-copy'
import { GDT_SYMBOLS, type GdtPayload } from './symbols'

interface FeatureControlFrameProps {
  payload: GdtPayload
  scale?: number
  className?: string
}

// Renders the compartmentalized ASME Y14.5 Feature Control Frame:
//   [ symbol | Ø tolerance M | A | B | C ]
// Pure presentational - sizing driven by `scale` so callers can shrink it for
// sidebar previews or grow it for on-drawing placement.
export function FeatureControlFrame({ payload, scale = 1, className }: FeatureControlFrameProps) {
  const meta = GDT_SYMBOLS[payload.symbol]
  // Guard against malformed/unknown symbols (e.g. corrupt geometry JSON) so a bad
  // payload degrades gracefully instead of crashing the whole drawing render.
  if (!meta) return null
  const Icon = meta.Icon

  const cellHeight = Math.max(18, Math.round(24 * scale))
  const iconSize = Math.round(cellHeight * 0.65)
  const fontSize = Math.max(10, Math.round(12 * scale))
  const paddingX = Math.max(4, Math.round(6 * scale))

  const cellStyle = {
    height: cellHeight,
    paddingLeft: paddingX,
    paddingRight: paddingX,
    fontSize,
  } as const

  const modifierGlyph = payload.modifier === 'M' ? 'Ⓜ' : payload.modifier === 'L' ? 'Ⓛ' : payload.modifier === 'S' ? 'Ⓢ' : null
  const datums = [payload.datumA, payload.datumB, payload.datumC].filter((d): d is string => Boolean(d && d.trim()))

  return (
    <div
      className={`inline-flex items-stretch border border-neutral-900 bg-white font-mono text-neutral-900 select-none ${className ?? ''}`}
      aria-label={`Feature control frame: ${meta.label}`}
    >
      <div className="flex items-center justify-center border-r border-neutral-900" style={cellStyle}>
        <Icon size={iconSize} />
      </div>
      <div className="flex items-center justify-center gap-1 border-r border-neutral-900 whitespace-nowrap" style={cellStyle}>
        {payload.hasDiameter && <span>⌀</span>}
        <span>{payload.tolerance || EMPTY_DISPLAY}</span>
        {modifierGlyph && <span>{modifierGlyph}</span>}
      </div>
      {datums.map((datum, i) => (
        <div
          key={i}
          className={`flex items-center justify-center whitespace-nowrap ${i < datums.length - 1 ? 'border-r border-neutral-900' : ''}`}
          style={cellStyle}
        >
          {datum}
        </div>
      ))}
    </div>
  )
}
