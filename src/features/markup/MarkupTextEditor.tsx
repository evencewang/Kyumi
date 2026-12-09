import { useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

import { MARKUP_TEXT_MAX_LENGTH } from './lib/markup-tools'

export interface MarkupTextEditorProps {
  /** Anchor in overlay px - the top left of the box. */
  x: number
  y: number
  value: string
  fontSize: number
  color: string
  maxWidth: number
  maxHeight: number
  onChange: (value: string) => void
  /** Blur or Escape: the box commits (Jimmy, 18 Sep 2026, D25-1). */
  onCommit: () => void
}

/**
 * The plain `<textarea>` a text box is typed into, styled like the text it will
 * become so what is typed is what is placed. Enter inserts a newline; Escape
 * commits and is swallowed, because the viewer takeover closes the whole viewer
 * on an Escape it sees (MasterNodeTreeViewerTakeover).
 */
export function MarkupTextEditor({
  x,
  y,
  value,
  fontSize,
  color,
  maxWidth,
  maxHeight,
  onChange,
  onCommit,
}: MarkupTextEditorProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    textareaRef.current?.focus()
  }, [])

  // Grow with the content. jsdom reports no scrollHeight, so the row count
  // keeps the box the right size there (and before the first layout).
  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    if (textarea.scrollHeight > 0) textarea.style.height = `${textarea.scrollHeight}px`
  }, [value, fontSize])

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    onCommit()
  }

  return (
    <foreignObject
      x={x}
      y={y}
      width={Math.max(1, maxWidth)}
      height={Math.max(1, maxHeight)}
      overflow="visible"
      style={{ overflow: 'visible' }}
    >
      <textarea
        ref={textareaRef}
        aria-label="Markup text"
        rows={Math.max(1, value.split('\n').length)}
        maxLength={MARKUP_TEXT_MAX_LENGTH}
        value={value}
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onCommit}
        onKeyDown={handleKeyDown}
        onPointerDown={(event) => event.stopPropagation()}
        style={{
          background: 'transparent',
          border: 'none',
          color,
          font: `${fontSize}px/1.25 var(--k-font-sans)`,
          margin: 0,
          outline: '1px dashed var(--k-accent)',
          overflow: 'hidden',
          padding: 0,
          resize: 'none',
          width: '100%',
        }}
      />
    </foreignObject>
  )
}
