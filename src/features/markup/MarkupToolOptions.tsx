import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'
import type {
  MarkupShapeToolPref,
  MarkupTextToolPref,
  MarkupToolId,
  MarkupToolPref,
  MarkupToolPrefPatch,
} from './types'
import { MARKUP_TEXT_SIZES, markupPalette, markupWidthRange } from './lib/markup-tools'

const TOOL_LABELS: Record<MarkupToolId, string> = {
  pen: 'Pen',
  highlighter: 'Highlighter',
  arrow: 'Arrow',
  shape: 'Shape',
  text: 'Text',
}

const SHAPE_KINDS = [
  { kind: 'rect' as const, label: 'Rectangle' },
  { kind: 'ellipse' as const, label: 'Ellipse' },
]

interface MarkupToolOptionsProps {
  tool: MarkupToolId
  value: MarkupToolPref | MarkupShapeToolPref | MarkupTextToolPref
  onChange: (patch: MarkupToolPrefPatch) => void
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The toolbar control, or the placed text box, the popover sits under. */
  anchorRef: RefObject<HTMLElement | null>
  /** A placed text box's own dropdown adds Delete and Done (Jimmy, D25-1). */
  onDelete?: () => void
  onDone?: () => void
}

/**
 * Colour and width for one markup tool (Jimmy, 18 Sep 2026, D25-3/D25-4). The
 * toolbar opens it by clicking the already selected tool a second time. It
 * portals like the GD&T picker so the toolbar's overflow cannot clip it, and it
 * swallows Escape: the viewer takeover closes the whole viewer on an Escape it
 * sees, and closing a colour popover must not close the drawing.
 */
export function MarkupToolOptions({
  tool,
  value,
  onChange,
  open,
  onOpenChange,
  anchorRef,
  onDelete,
  onDone,
}: MarkupToolOptionsProps) {
  const [rect, setRect] = useState<DOMRect | null>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const palette = markupPalette(tool)
  const isText = tool === 'text'
  const range = markupWidthRange(tool)
  const widthLabel = tool === 'highlighter' ? 'Width' : 'Stroke'
  const widthAriaLabel = tool === 'highlighter' ? 'Highlighter width' : 'Stroke width'
  const shapeKind = (value as MarkupShapeToolPref).kind
  const fontSize = (value as MarkupTextToolPref).fontSize
  const customSelected = !palette.includes(value.color)

  useLayoutEffect(() => {
    if (!open) return
    const update = () => {
      if (anchorRef.current) setRect(anchorRef.current.getBoundingClientRect())
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [anchorRef, open])

  useEffect(() => {
    if (!open) return
    const handleClick = (event: MouseEvent) => {
      const target = event.target as Node
      if (anchorRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      onOpenChange(false)
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Capture phase + stopPropagation: the viewer takeover listens for Escape
      // on window and would otherwise close the viewer behind this popover.
      event.preventDefault()
      event.stopPropagation()
      onOpenChange(false)
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey, true)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey, true)
    }
  }, [anchorRef, onOpenChange, open])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onOpenChange(false)
  }

  if (!open || !rect) return null

  return createPortal(
    <div
      ref={popoverRef}
      role="group"
      aria-label={`${TOOL_LABELS[tool]} options`}
      className="k-viewer-color-controls k-viewer-markup-options"
      style={{ top: rect.bottom + 6, left: rect.left }}
      onKeyDown={handleKeyDown}
    >
      {isText && (
        <div className="k-viewer-markup-options__row">
          <span className="k-viewer-markup-options__label">Size</span>
          {MARKUP_TEXT_SIZES.map((size) => (
            <KyumiButton
              key={size}
              aria-label={`Size ${size}`}
              aria-pressed={fontSize === size}
              className="k-viewer-tool"
              onClick={() => onChange({ fontSize: size })}
              variant="ghost"
            >
              {size}
            </KyumiButton>
          ))}
        </div>
      )}
      {tool === 'shape' && (
        <div className="k-viewer-markup-options__row">
          <span className="k-viewer-markup-options__label">Shape</span>
          {SHAPE_KINDS.map(({ kind, label }) => (
            <KyumiButton
              key={kind}
              aria-label={label}
              aria-pressed={shapeKind === kind}
              className="k-viewer-tool"
              onClick={() => onChange({ kind })}
              variant="ghost"
            >
              {label}
            </KyumiButton>
          ))}
        </div>
      )}
      <div className="k-viewer-markup-options__row">
        <span className="k-viewer-markup-options__label">Colour</span>
        {palette.map((swatch) => (
          <button
            key={swatch}
            type="button"
            title={swatch}
            aria-label={`Colour ${swatch}`}
            aria-pressed={value.color === swatch}
            className="k-viewer-color-swatch"
            style={{ background: swatch }}
            onClick={() => onChange({ color: swatch })}
          />
        ))}
        <span className="k-viewer-toolbar-separator" aria-hidden="true" />
        <label
          title="Custom colour"
          aria-label="Custom colour"
          className="k-viewer-color-swatch k-viewer-color-custom"
          data-selected={customSelected}
        >
          <span className="h-full w-full rounded-full" style={{ backgroundColor: value.color }} />
          <input
            type="color"
            aria-label={`Custom ${TOOL_LABELS[tool].toLowerCase()} colour`}
            value={value.color}
            onChange={(event) => onChange({ color: event.target.value.toLowerCase() })}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
      </div>
      {!isText && (
        <div className="k-viewer-markup-options__row">
          <span className="k-viewer-markup-options__label">{widthLabel}</span>
          <input
            type="range"
            aria-label={widthAriaLabel}
            aria-valuetext={`${(value as MarkupToolPref).width}`}
            min={range.min}
            max={range.max}
            step={range.step}
            value={(value as MarkupToolPref).width}
            onChange={(event) => onChange({ width: Number(event.target.value) })}
          />
          <span className="k-viewer-markup-options__value">{(value as MarkupToolPref).width}</span>
        </div>
      )}
      {(onDelete || onDone) && (
        <div className="k-viewer-markup-options__row">
          {onDelete && (
            <KyumiButton
              aria-label="Delete"
              className="k-viewer-tool"
              onClick={onDelete}
              style={{ color: 'var(--k-status-error)' }}
              variant="ghost"
            >
              <KyumiIcon name="trash" />
              Delete
            </KyumiButton>
          )}
          {onDone && (
            <KyumiButton
              aria-label="Done"
              className="k-viewer-tool"
              onClick={onDone}
              style={{ color: 'var(--k-accent)' }}
              variant="ghost"
            >
              Done
            </KyumiButton>
          )}
        </div>
      )}
    </div>,
    document.body,
  )
}
