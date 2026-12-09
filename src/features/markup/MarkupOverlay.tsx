import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react'
import type {
  MarkupColor,
  MarkupEraseBatch,
  MarkupMode,
  MarkupStrokeKind,
  MarkupTextTarget,
  SavedMarkupDraft,
  Stroke,
} from './types'
import { appendMarkupPoint, createMarkupGeometry, parseMarkupStrokes } from './lib/markup-geometry'
import {
  MARKUP_TEXT_LINE_HEIGHT,
  MARKUP_TEXT_MAX_WIDTH_RATIO,
  arrowGeometryPx,
  isStrokeHit,
  strokeOutlinePath,
  strokeThicknessPx,
  twoPointBoxPx,
  type ArrowGeometryPx,
  type TwoPointBoxPx,
} from './lib/markup-path'
import {
  MARKUP_HIGHLIGHTER_OPACITY,
  MARKUP_TEXT_STROKE_WIDTH,
  resolveMarkupColor,
} from './lib/markup-tools'
import { MarkupTextBox } from './MarkupTextBox'
import { MarkupTextEditor } from './MarkupTextEditor'
import { MarkupToolOptions } from './MarkupToolOptions'

/** Arrows, rectangles and ellipses are dragged out between two points. */
const TWO_POINT_KINDS = new Set<MarkupStrokeKind>(['arrow', 'rect', 'ellipse'])
/** A two-point drag shorter than this (percent of the page) is a stray click. */
const MIN_TWO_POINT_SPAN_PERCENT = 1
/** A press that travels further than this (px) placed nothing - it was a drag. */
const TEXT_CLICK_SLOP_PX = 4

interface MarkupOverlayProps {
  isActive: boolean
  mode: MarkupMode
  color: MarkupColor
  strokeWidth: number
  currentStrokes: Stroke[]
  onStrokesChange: (strokes: Stroke[]) => void
  onErase: (batch: MarkupEraseBatch) => void
  savedMarkups: SavedMarkupDraft[]
  /**
   * The viewer visit's hide-all-markup flag (Jimmy, 18 Sep 2026). Saved markup -
   * ink and text boxes alike - renders not at all, so nothing of it can be
   * clicked, erased or deleted. Ink drawn while hidden still shows: it is the
   * local draft, not saved markup.
   */
  markupHidden?: boolean
  onMarkupClick?: (id: string, centerPercent: { x: number; y: number }) => void
  highlightedMarkupId?: string | null
  /** The Text tool's size for the next box (Jimmy, 18 Sep 2026, D25-1). */
  textFontSize?: number
  /**
   * Replace (or, with `null`, remove) one placed text box. Absent means text
   * boxes are read-only: no selection, no dropdown, no drag.
   */
  onTextEdit?: (target: MarkupTextTarget, next: Stroke | null) => void
}

function markupCenter(strokes: Stroke[]): { x: number; y: number } {
  const points = (parseMarkupStrokes(strokes) ?? []).flatMap((stroke) => stroke.points)
  if (points.length === 0) return { x: 50, y: 50 }
  const sum = points.reduce((acc, [x, y]) => ({ x: acc.x + x, y: acc.y + y }), { x: 0, y: 0 })
  return { x: sum.x / points.length, y: sum.y / points.length }
}

type StrokeShape =
  | { type: 'path'; d: string; color: string }
  | { type: 'arrow'; geometry: ArrowGeometryPx; color: string; thickness: number }
  | { type: 'rect'; box: TwoPointBoxPx; color: string; thickness: number }
  | { type: 'ellipse'; box: TwoPointBoxPx; color: string; thickness: number }
  | { type: 'text'; x: number; y: number; text: string; fontSize: number; color: string; maxWidth: number }

/**
 * One stroke as it draws. Pen and highlighter keep the perfect-freehand filled
 * outline; the two-point kinds are plain stroked primitives at the same px
 * thickness the pen uses, so a width reads the same whichever tool drew it. A
 * text box is its anchor plus the size it renders at.
 */
function strokeShape(stroke: Stroke, w: number, h: number): StrokeShape | null {
  const color = resolveMarkupColor(stroke.color)
  const thickness = strokeThicknessPx(stroke)
  if (stroke.kind === 'text') {
    if (!stroke.text || !stroke.fontSize || stroke.points.length === 0 || w <= 0 || h <= 0) return null
    const [x, y] = stroke.points[0]
    return {
      type: 'text',
      x: (x / 100) * w,
      y: (y / 100) * h,
      text: stroke.text,
      fontSize: stroke.fontSize,
      color,
      maxWidth: w * MARKUP_TEXT_MAX_WIDTH_RATIO,
    }
  }
  if (stroke.kind === 'arrow') {
    const geometry = arrowGeometryPx(stroke, w, h)
    return geometry ? { type: 'arrow', geometry, color, thickness } : null
  }
  if (stroke.kind === 'rect' || stroke.kind === 'ellipse') {
    const box = twoPointBoxPx(stroke, w, h)
    return box ? { type: stroke.kind, box, color, thickness } : null
  }
  const d = strokeOutlinePath(stroke, w, h)
  return d ? { type: 'path', d, color } : null
}

function isHighlighterStroke(stroke: Stroke): boolean {
  return stroke.kind === 'highlighter'
}

/**
 * A placed text box's identity: its serialised stroke, the same key the tool
 * hook matches strokes by. It survives the move from the local draft into the
 * saved record (where the index changes), and an edit produces a new key, which
 * every edit path sets as the new selection.
 */
function textStrokeKey(stroke: Stroke): string {
  return JSON.stringify(stroke)
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

interface StrokeShapeNodeProps {
  shape: StrokeShape
  style?: CSSProperties
  opacity?: number
  onPointerDown?: (event: ReactPointerEvent<SVGElement>) => void
}

function StrokeShapeNode({ shape, style, opacity, onPointerDown }: StrokeShapeNodeProps) {
  if (shape.type === 'text') return null
  if (shape.type === 'path') {
    return <path d={shape.d} fill={shape.color} stroke="none" style={style} opacity={opacity} onPointerDown={onPointerDown} />
  }
  const strokeProps = {
    fill: 'none' as const,
    stroke: shape.color,
    strokeWidth: shape.thickness,
  }
  if (shape.type === 'arrow') {
    const { x1, y1, x2, y2, head } = shape.geometry
    return (
      <g style={style} opacity={opacity} onPointerDown={onPointerDown}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} strokeLinecap="round" {...strokeProps} />
        <polygon points={head} fill={shape.color} stroke="none" />
      </g>
    )
  }
  if (shape.type === 'rect') {
    const { x, y, width, height } = shape.box
    return <rect x={x} y={y} width={width} height={height} style={style} opacity={opacity} onPointerDown={onPointerDown} {...strokeProps} />
  }
  const { cx, cy, rx, ry } = shape.box
  return <ellipse cx={cx} cy={cy} rx={rx} ry={ry} style={style} opacity={opacity} onPointerDown={onPointerDown} {...strokeProps} />
}

interface EraseSession {
  draft: Set<number>
  saved: Map<string, Set<number>>
}

/** The box being typed into: a fresh placement (`key: null`) or a re-edit. */
interface TextEditorState {
  key: string | null
  point: [number, number]
  value: string
  color: string
  fontSize: number
}

interface TextDragState {
  key: string
  originX: number
  originY: number
  /** Travel so far, in percent of the page. */
  delta: [number, number]
}

export function MarkupOverlay({
  isActive,
  mode,
  color,
  strokeWidth,
  currentStrokes,
  onStrokesChange,
  onErase,
  savedMarkups,
  markupHidden = false,
  onMarkupClick,
  highlightedMarkupId,
  textFontSize = 14,
  onTextEdit,
}: MarkupOverlayProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [drawingStroke, setDrawingStroke] = useState<Stroke | null>(null)
  // Strokes the current eraser drag has crossed (hidden live; committed on up).
  const [eraseSession, setEraseSession] = useState<EraseSession | null>(null)
  // Overlay layout size in px (pre-zoom; the ancestor transform scales the
  // rendered result). perfect-freehand needs a uniform coordinate space - a
  // percent viewBox under preserveAspectRatio="none" would squash the round pen
  // nib into an ellipse on non-square pages - so we render in px and convert the
  // stored percent points at draw time. See src/lib/markup-path.ts.
  const [size, setSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 })
  const [textEditor, setTextEditor] = useState<TextEditorState | null>(null)
  // Escape commits and then the textarea's unmount fires blur, which commits
  // again from the same closure before the state has cleared. One editor
  // session commits once.
  const textEditorCommittedRef = useRef(false)
  const [selectedTextKey, setSelectedTextKey] = useState<string | null>(null)
  const [textOptionsOpen, setTextOptionsOpen] = useState(false)
  const [textAnchorEl, setTextAnchorEl] = useState<HTMLDivElement | null>(null)
  const [textDrag, setTextDrag] = useState<TextDragState | null>(null)
  // The press that may become a placement: a click places, a drag does not.
  const textPressRef = useRef<{ point: [number, number]; x: number; y: number } | null>(null)

  useLayoutEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const measure = () =>
      setSize((prev) => {
        const w = svg.clientWidth
        const h = svg.clientHeight
        return prev.w === w && prev.h === h ? prev : { w, h }
      })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(svg)
    return () => observer.disconnect()
  }, [])

  const { w, h } = size
  const ready = w > 0 && h > 0
  const erasing = isActive && mode === 'erase'
  const texting = isActive && mode === 'text'
  const drawingKind: MarkupStrokeKind = mode === 'erase' ? 'pen' : mode
  const twoPoint = TWO_POINT_KINDS.has(drawingKind)
  const canEditText = !!onTextEdit
  /** A placed box answers the pointer with Select, or with the Text tool. */
  const textInteractive = canEditText && (!isActive || texting)

  const renderableCurrentStrokes = useMemo(
    () => parseMarkupStrokes(currentStrokes) ?? [],
    [currentStrokes],
  )
  const renderableSavedMarkups = useMemo(
    () => (markupHidden ? [] : savedMarkups.flatMap((markup) => {
      const geometry = createMarkupGeometry(markup.strokes, markup.hasCaption)
      return geometry ? [{ ...markup, ...geometry }] : []
    })),
    [markupHidden, savedMarkups],
  )

  /** Every placed text box, by key, wherever it currently lives. */
  const textBoxes = useMemo(() => {
    const map = new Map<string, { target: MarkupTextTarget; stroke: Stroke }>()
    renderableCurrentStrokes.forEach((stroke, index) => {
      if (stroke.kind === 'text') map.set(textStrokeKey(stroke), { target: { markupId: null, index }, stroke })
    })
    for (const markup of renderableSavedMarkups) {
      markup.strokes.forEach((stroke, index) => {
        if (stroke.kind === 'text') map.set(textStrokeKey(stroke), { target: { markupId: markup.id, index }, stroke })
      })
    }
    return map
  }, [renderableCurrentStrokes, renderableSavedMarkups])

  // A deleted (or replaced) box simply stops resolving, which drops the
  // selection and its dropdown without a render-time state write.
  const selectedTextBox = selectedTextKey ? textBoxes.get(selectedTextKey) ?? null : null

  const savedOutlines = useMemo(
    () =>
      renderableSavedMarkups.map((markup) => ({
        id: markup.id,
        hasCaption: markup.hasCaption,
        center: markupCenter(markup.strokes),
        shapes: markup.strokes.map((stroke) => ({
          shape: strokeShape(stroke, w, h),
          highlighter: isHighlighterStroke(stroke),
          textKey: stroke.kind === 'text' ? textStrokeKey(stroke) : null,
        })),
      })),
    [renderableSavedMarkups, w, h],
  )

  const currentOutlines = useMemo(
    () =>
      renderableCurrentStrokes.map((stroke) => ({
        shape: strokeShape(stroke, w, h),
        highlighter: isHighlighterStroke(stroke),
        textKey: stroke.kind === 'text' ? textStrokeKey(stroke) : null,
      })),
    [renderableCurrentStrokes, w, h],
  )

  const renderableDrawingStroke = useMemo(
    () => drawingStroke ? parseMarkupStrokes([drawingStroke])?.[0] ?? null : null,
    [drawingStroke],
  )
  const drawingOutline = useMemo(
    () =>
      renderableDrawingStroke
        ? {
            shape: strokeShape(renderableDrawingStroke, w, h),
            highlighter: isHighlighterStroke(renderableDrawingStroke),
          }
        : null,
    [renderableDrawingStroke, w, h],
  )

  const pointFromEvent = useCallback((event: ReactPointerEvent<SVGSVGElement>): [number, number] | null => {
    const svg = svgRef.current
    if (!svg) return null
    const rect = svg.getBoundingClientRect()
    const x = ((event.clientX - rect.left) / rect.width) * 100
    const y = ((event.clientY - rect.top) / rect.height) * 100
    return [clampPercent(x), clampPercent(y)]
  }, [])

  /**
   * Replace one placed box (or remove it with `null`). The replacement becomes
   * the selection, so a size or colour change keeps the box selected.
   */
  const applyTextEdit = useCallback((target: MarkupTextTarget, next: Stroke | null) => {
    if (!onTextEdit) return
    onTextEdit(target, next)
    if (!next) {
      setSelectedTextKey(null)
      setTextOptionsOpen(false)
      return
    }
    setSelectedTextKey(textStrokeKey(parseMarkupStrokes([next])?.[0] ?? next))
  }, [onTextEdit])

  /**
   * Blur, Escape, a tool change: the editor closes. Empty text places nothing
   * and leaves an edited box as it was (Delete removes a box).
   */
  const commitTextEditor = useCallback(() => {
    const editor = textEditor
    if (!editor || textEditorCommittedRef.current) return
    textEditorCommittedRef.current = true
    setTextEditor(null)
    const text = editor.value.trim()
    if (!text) return
    const stroke: Stroke = {
      kind: 'text',
      color: editor.color,
      width: MARKUP_TEXT_STROKE_WIDTH,
      points: [editor.point],
      text,
      fontSize: editor.fontSize,
    }
    if (editor.key) {
      const box = textBoxes.get(editor.key)
      if (box) applyTextEdit(box.target, stroke)
      return
    }
    onStrokesChange([...currentStrokes, stroke])
  }, [applyTextEdit, currentStrokes, onStrokesChange, textBoxes, textEditor])

  // Held in a ref so the pointer handlers and the tool-change effect below can
  // commit the editor without taking the current value as a dependency.
  const commitTextEditorRef = useRef(commitTextEditor)
  useEffect(() => {
    commitTextEditorRef.current = commitTextEditor
  }, [commitTextEditor])

  // Choosing another tool commits what is being typed.
  useEffect(() => {
    commitTextEditorRef.current()
  }, [mode, isActive])

  // Add every stroke under `point` to the live erase session (idempotent).
  const collectHits = useCallback(
    (point: [number, number]) => {
      setEraseSession((prev) => {
        const draft = new Set(prev?.draft)
        const saved = new Map<string, Set<number>>()
        if (prev) for (const [id, set] of prev.saved) saved.set(id, new Set(set))

        renderableCurrentStrokes.forEach((stroke, idx) => {
          if (!draft.has(idx) && isStrokeHit(point, stroke, w, h)) draft.add(idx)
        })
        renderableSavedMarkups.forEach((markup) => {
          markup.strokes.forEach((stroke, idx) => {
            if (!isStrokeHit(point, stroke, w, h)) return
            const set = saved.get(markup.id) ?? new Set<number>()
            set.add(idx)
            saved.set(markup.id, set)
          })
        })
        return { draft, saved }
      })
    },
    [renderableCurrentStrokes, renderableSavedMarkups, w, h],
  )

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!isActive) return
    event.preventDefault()
    const point = pointFromEvent(event)
    if (!point) return

    if (texting) {
      // A press on the drawing deselects the current box and commits the editor;
      // the placement itself waits for the release (a drag places nothing).
      commitTextEditorRef.current()
      setSelectedTextKey(null)
      setTextOptionsOpen(false)
      textPressRef.current = { point, x: event.clientX, y: event.clientY }
      return
    }

    setSelectedTextKey(null)
    setTextOptionsOpen(false)
    svgRef.current?.setPointerCapture(event.pointerId)

    if (erasing) {
      setEraseSession({ draft: new Set(), saved: new Map() })
      collectHits(point)
      return
    }
    // A two-point kind fixes its first corner here and previews the second one
    // on every move; a freehand kind collects the whole path.
    setDrawingStroke({
      kind: drawingKind,
      color,
      width: strokeWidth,
      points: twoPoint ? [point, point] : [point],
    })
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!isActive || texting) return
    const point = pointFromEvent(event)
    if (!point) return

    if (erasing) {
      if (eraseSession) collectHits(point)
      return
    }
    if (!drawingStroke) return
    if (twoPoint) {
      setDrawingStroke((prev) => (prev ? { ...prev, points: [prev.points[0], point] } : prev))
      return
    }
    setDrawingStroke((prev) => (prev ? appendMarkupPoint(prev, point) : prev))
  }

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (texting) {
      const press = textPressRef.current
      textPressRef.current = null
      if (!press) return
      const travelled = Math.hypot(event.clientX - press.x, event.clientY - press.y)
      if (travelled > TEXT_CLICK_SLOP_PX) return
      textEditorCommittedRef.current = false
      setTextEditor({
        key: null,
        point: press.point,
        value: '',
        color: resolveMarkupColor(color),
        fontSize: textFontSize,
      })
      return
    }

    svgRef.current?.releasePointerCapture(event.pointerId)

    if (erasing) {
      if (eraseSession) {
        const draftIndices = [...eraseSession.draft]
        const saved = [...eraseSession.saved.entries()]
          .map(([markupId, set]) => ({ markupId, strokeIndices: [...set] }))
          .filter((entry) => entry.strokeIndices.length > 0)
        setEraseSession(null)
        if (draftIndices.length > 0 || saved.length > 0) onErase({ draftIndices, saved })
      }
      return
    }

    if (!drawingStroke) return
    if (twoPoint) {
      const [from, to] = drawingStroke.points
      const span = Math.hypot(to[0] - from[0], to[1] - from[1])
      if (span >= MIN_TWO_POINT_SPAN_PERCENT) onStrokesChange([...currentStrokes, drawingStroke])
    } else if (drawingStroke.points.length >= 2) {
      onStrokesChange([...currentStrokes, drawingStroke])
    }
    setDrawingStroke(null)
  }

  const handlePointerCancel = (event: ReactPointerEvent<SVGSVGElement>) => {
    svgRef.current?.releasePointerCapture(event.pointerId)
    // Abandon an in-flight gesture without committing.
    setEraseSession(null)
    setDrawingStroke(null)
    textPressRef.current = null
    setTextDrag(null)
  }

  // Click on a saved markup (only when not actively drawing/erasing)
  const handleMarkupPointerDown = (
    event: ReactPointerEvent<SVGElement>,
    id: string,
    center: { x: number; y: number },
  ) => {
    if (isActive) return
    event.stopPropagation()
    onMarkupClick?.(id, center)
  }

  const handleTextPointerDown = (event: ReactPointerEvent<HTMLDivElement>, key: string) => {
    if (!textInteractive) return
    // The drawing must not treat this as a new placement or a markup click.
    event.stopPropagation()
    commitTextEditorRef.current()
    setSelectedTextKey(key)
    setTextOptionsOpen(true)
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      // Pointer capture is unavailable (jsdom); the drag still tracks moves.
    }
    setTextDrag({ key, originX: event.clientX, originY: event.clientY, delta: [0, 0] })
  }

  const handleTextPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!textDrag) return
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return
    // Through the overlay's measured box, so a drag follows the pointer 1:1
    // however the page is zoomed.
    setTextDrag({
      ...textDrag,
      delta: [
        ((event.clientX - textDrag.originX) / rect.width) * 100,
        ((event.clientY - textDrag.originY) / rect.height) * 100,
      ],
    })
  }

  const handleTextPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!textDrag) return
    const drag = textDrag
    setTextDrag(null)
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId)
    } catch {
      // See handleTextPointerDown.
    }
    const [dx, dy] = drag.delta
    if (dx === 0 && dy === 0) return
    const box = textBoxes.get(drag.key)
    if (!box) return
    const [x, y] = box.stroke.points[0]
    applyTextEdit(box.target, {
      ...box.stroke,
      points: [[clampPercent(x + dx), clampPercent(y + dy)]],
    })
  }

  const handleTextDoubleClick = (event: ReactMouseEvent<HTMLDivElement>, key: string) => {
    if (!textInteractive) return
    event.stopPropagation()
    const box = textBoxes.get(key)
    if (!box) return
    setTextDrag(null)
    setTextOptionsOpen(false)
    textEditorCommittedRef.current = false
    setTextEditor({
      key,
      point: box.stroke.points[0],
      value: box.stroke.text ?? '',
      color: resolveMarkupColor(box.stroke.color),
      fontSize: box.stroke.fontSize ?? textFontSize,
    })
  }

  const renderTextBox = (
    shape: Extract<StrokeShape, { type: 'text' }>,
    key: string,
    nodeKey: string,
  ): ReactNode => {
    if (textEditor?.key === key) return null
    const selected = selectedTextKey === key
    const dragging = textDrag?.key === key
    const offsetX = dragging ? (textDrag.delta[0] / 100) * w : 0
    const offsetY = dragging ? (textDrag.delta[1] / 100) * h : 0
    const x = clampPercent(((shape.x + offsetX) / w) * 100) / 100 * w
    const y = clampPercent(((shape.y + offsetY) / h) * 100) / 100 * h
    return (
      <MarkupTextBox
        key={nodeKey}
        x={x}
        y={y}
        text={shape.text}
        fontSize={shape.fontSize}
        color={shape.color}
        maxWidth={shape.maxWidth}
        maxHeight={Math.max(shape.fontSize * MARKUP_TEXT_LINE_HEIGHT, h - y)}
        selected={selected}
        interactive={textInteractive}
        boxRef={selected ? setTextAnchorEl : undefined}
        onPointerDown={(event) => handleTextPointerDown(event, key)}
        onPointerMove={handleTextPointerMove}
        onPointerUp={handleTextPointerUp}
        onDoubleClick={(event) => handleTextDoubleClick(event, key)}
      />
    )
  }

  /**
   * Both ink layers render the same three sources. Highlighter ink is collected
   * into its own group so it always sits UNDER every other stroke and never
   * covers what it marks (Jimmy, 18 Sep 2026, D25-3).
   */
  const renderLayer = (highlighter: boolean): ReactNode => {
    if (!ready) return null
    const nodes: ReactNode[] = []

    for (const markup of savedOutlines) {
      const isHighlighted = highlightedMarkupId === markup.id
      const erasedSet = eraseSession?.saved.get(markup.id)
      markup.shapes.forEach((entry, idx) => {
        if (!entry.shape || entry.highlighter !== highlighter || erasedSet?.has(idx)) return
        if (entry.shape.type === 'text' && entry.textKey) {
          nodes.push(renderTextBox(entry.shape, entry.textKey, `${markup.id}-${idx}`))
          return
        }
        nodes.push(
          <StrokeShapeNode
            key={`${markup.id}-${idx}`}
            shape={entry.shape}
            style={{
              pointerEvents: isActive ? 'none' : 'visiblePainted',
              cursor: isActive ? 'crosshair' : 'pointer',
              opacity: highlighter ? 1 : isHighlighted ? 1 : markup.hasCaption ? 0.9 : 0.8,
              filter: isHighlighted ? `drop-shadow(0 0 2px ${entry.shape.color})` : undefined,
            }}
            onPointerDown={(event) => handleMarkupPointerDown(event, markup.id, markup.center)}
          />,
        )
      })
    }

    currentOutlines.forEach((entry, idx) => {
      if (!entry.shape || entry.highlighter !== highlighter || eraseSession?.draft.has(idx)) return
      if (entry.shape.type === 'text' && entry.textKey) {
        nodes.push(renderTextBox(entry.shape, entry.textKey, `cur-${idx}`))
        return
      }
      nodes.push(<StrokeShapeNode key={`cur-${idx}`} shape={entry.shape} />)
    })

    if (drawingOutline?.shape && drawingOutline.highlighter === highlighter) {
      nodes.push(<StrokeShapeNode key="drawing" shape={drawingOutline.shape} opacity={0.85} />)
    }

    return nodes
  }

  const textAnchorRef = useMemo(() => ({ current: textAnchorEl }), [textAnchorEl])
  const selectedFontSize = selectedTextBox?.stroke.fontSize ?? textFontSize
  const selectedColor = selectedTextBox ? resolveMarkupColor(selectedTextBox.stroke.color) : color

  return (
    <>
      <svg
        ref={svgRef}
        className="absolute inset-0 h-full w-full"
        viewBox={ready ? `0 0 ${w} ${h}` : '0 0 100 100'}
        preserveAspectRatio="none"
        style={{
          pointerEvents: isActive ? 'auto' : 'none',
          cursor: isActive ? (texting ? 'text' : 'crosshair') : 'default',
          touchAction: isActive ? 'none' : 'auto',
          // react-pdf textLayer sets z-index: 2, annotationLayer sets z-index: 3.
          // We must sit above both so freehand drawing captures pointer events
          // and saved strokes are clickable.
          zIndex: 5,
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        {/* Highlighter ink - always under the rest, at a fixed translucency. */}
        <g data-markup-layer="highlighter" opacity={MARKUP_HIGHLIGHTER_OPACITY}>
          {renderLayer(true)}
        </g>
        <g data-markup-layer="ink">{renderLayer(false)}</g>
        {ready && textEditor && (
          <MarkupTextEditor
            x={(textEditor.point[0] / 100) * w}
            y={(textEditor.point[1] / 100) * h}
            value={textEditor.value}
            fontSize={textEditor.fontSize}
            color={textEditor.color}
            maxWidth={w * MARKUP_TEXT_MAX_WIDTH_RATIO}
            maxHeight={Math.max(
              textEditor.fontSize * MARKUP_TEXT_LINE_HEIGHT,
              h - (textEditor.point[1] / 100) * h,
            )}
            onChange={(value) => setTextEditor((prev) => (prev ? { ...prev, value } : prev))}
            onCommit={commitTextEditor}
          />
        )}
      </svg>
      {selectedTextBox && onTextEdit && (
        <MarkupToolOptions
          tool="text"
          value={{ color: selectedColor, fontSize: selectedFontSize }}
          open={textOptionsOpen}
          onOpenChange={(open) => {
            setTextOptionsOpen(open)
            if (!open) setSelectedTextKey(null)
          }}
          anchorRef={textAnchorRef}
          onChange={(patch) => {
            applyTextEdit(selectedTextBox.target, {
              ...selectedTextBox.stroke,
              color: patch.color ?? selectedTextBox.stroke.color,
              fontSize: patch.fontSize ?? selectedFontSize,
            })
          }}
          onDelete={() => applyTextEdit(selectedTextBox.target, null)}
          onDone={() => {
            setTextOptionsOpen(false)
            setSelectedTextKey(null)
          }}
        />
      )}
    </>
  )
}

// eslint-disable-next-line react-refresh/only-export-components
export { markupCenter }
