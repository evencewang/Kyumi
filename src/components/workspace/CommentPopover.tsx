import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, SyntheticEvent } from 'react'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { CommentPopoverUserSizedContext } from '@/components/workspace/comment-popover-context'

interface CommentPopoverProps {
  pinX: number
  pinY: number
  /** Omit to render headerless — the child provides its own chrome and close control. */
  headerLeft?: ReactNode
  headerRight?: ReactNode
  onClose: () => void
  closeDisabled?: boolean
  children: ReactNode
  zoom?: number
  width?: number
  /**
   * Half-size of the anchored marker in on-screen px. When set, the popover is
   * placed clear of the marker's box and the arrow points at the nearest edge
   * instead of the center - needed for wide markers like GD&T frames. Defaults
   * to 0 (point anchor), which is byte-identical to the prior behavior.
   */
  anchorHalfWidth?: number
  anchorHalfHeight?: number
  markerEdgeGap?: number
  /**
   * Renders drag handles on all four sides and corners so the user can grow
   * the popover. The default rendered size is the floor - the popover can
   * only be sized up - and growth is clamped to the positioning container.
   */
  resizable?: boolean
}

type PopoverSide = 'left' | 'right' | 'top' | 'bottom'

interface PopoverPosition {
  x: number
  y: number
  side: PopoverSide
  arrowOffset: number
  maxHeight: number
}

type ResizeAxisSign = -1 | 0 | 1

interface ResizeHandleSpec {
  handle: string
  signX: ResizeAxisSign
  signY: ResizeAxisSign
  className: string
}

interface ResizeDragState {
  pointerId: number
  startX: number
  startY: number
  startWidth: number
  startHeight: number
  signX: ResizeAxisSign
  signY: ResizeAxisSign
  minWidth: number
  minHeight: number
  maxWidth: number
  maxHeight: number
}

// Edge hit areas are inset from the corners so the corner squares (listed
// after them, larger and on top in DOM order) win at the intersections.
const RESIZE_HANDLES: ResizeHandleSpec[] = [
  { handle: 'top', signX: 0, signY: -1, className: '-top-1 left-3 right-3 h-2 cursor-ns-resize' },
  { handle: 'bottom', signX: 0, signY: 1, className: '-bottom-1 left-3 right-3 h-2 cursor-ns-resize' },
  { handle: 'left', signX: -1, signY: 0, className: '-left-1 top-3 bottom-3 w-2 cursor-ew-resize' },
  { handle: 'right', signX: 1, signY: 0, className: '-right-1 top-3 bottom-3 w-2 cursor-ew-resize' },
  { handle: 'top-left', signX: -1, signY: -1, className: '-top-1 -left-1 h-3 w-3 cursor-nwse-resize' },
  { handle: 'top-right', signX: 1, signY: -1, className: '-top-1 -right-1 h-3 w-3 cursor-nesw-resize' },
  { handle: 'bottom-left', signX: -1, signY: 1, className: '-bottom-1 -left-1 h-3 w-3 cursor-nesw-resize' },
  { handle: 'bottom-right', signX: 1, signY: 1, className: '-bottom-1 -right-1 h-3 w-3 cursor-nwse-resize' },
]

const EDGE_MARGIN = 8
const PIN_GAP = 22
// Tighter gap when anchoring to a marker's edge (e.g. a GD&T frame) rather than
// to a point. A point-anchored balloon keeps PIN_GAP from its center (~11px from
// its own edge); this makes an edge-anchored frame sit a similar small margin
// from its edge instead of a full PIN_GAP.
export const COMMENT_POPOVER_MARKER_EDGE_GAP = 11
const ARROW_SAFE_OFFSET = 14
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

let mountedCommentPopoverCount = 0

const clamp = (value: number, min: number, max: number) => {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

const samePosition = (a: PopoverPosition | null, b: PopoverPosition) => (
  a?.side === b.side
  && Math.abs(a.x - b.x) < 0.5
  && Math.abs(a.y - b.y) < 0.5
  && Math.abs(a.arrowOffset - b.arrowOffset) < 0.5
  && Math.abs(a.maxHeight - b.maxHeight) < 0.5
)

/**
 * Shared positional popover shell for DFM threads and annotation captions.
 * Anchors to a pin at (pinX, pinY) given as percentages. Placement is measured
 * against the containing drawing so the panel can flip around viewport edges
 * while the arrow is computed from the real anchor point instead of a fixed
 * percentage.
 */
export function CommentPopover({
  pinX,
  pinY,
  headerLeft,
  headerRight,
  onClose,
  closeDisabled = false,
  children,
  zoom,
  width = 300,
  anchorHalfWidth = 0,
  anchorHalfHeight = 0,
  markerEdgeGap = COMMENT_POPOVER_MARKER_EDGE_GAP,
  resizable = false,
}: CommentPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const lastPositionRef = useRef<PopoverPosition | null>(null)
  const [position, setPosition] = useState<PopoverPosition | null>(null)
  const [userSize, setUserSize] = useState<{ width: number; height: number } | null>(null)
  const [isResizing, setIsResizing] = useState(false)
  const resizeDragRef = useRef<ResizeDragState | null>(null)
  const defaultHeightRef = useRef<number | null>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null | undefined>(undefined)
  const focusedDescendantRef = useRef<HTMLElement | null>(null)
  if (previouslyFocusedRef.current === undefined) {
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  }
  const counterScale = zoom ? 100 / zoom : 1

  useEffect(() => {
    mountedCommentPopoverCount += 1
    if (import.meta.env.DEV && mountedCommentPopoverCount > 1) {
      console.error(
        `[workspace invariant] ${mountedCommentPopoverCount} CommentPopover instances are mounted; the workspace permits at most one.`,
      )
    }
    return () => {
      mountedCommentPopoverCount -= 1
    }
  }, [])

  useLayoutEffect(() => {
    const node = popoverRef.current
    if (!node) return undefined

    // Whether the popover held focus at the last focus transition. Removing a
    // focused element fires NO focusout, so this stays true across exactly the
    // removals the repair below exists for — and goes false when the user
    // deliberately moves focus elsewhere (including clicks that land on body).
    let containsFocus = false

    const focusFirstControl = () => {
      const active = document.activeElement
      if (active instanceof HTMLElement && node.contains(active)) {
        focusedDescendantRef.current = active
        containsFocus = true
        return
      }
      // React 19 focuses `autoFocus` imperatively and never writes the DOM
      // attribute, so the repair keys on an explicit data-autofocus instead.
      const target = node.querySelector<HTMLElement>('[data-autofocus]')
        ?? node.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
        ?? node
      target.focus({ preventScroll: true })
      focusedDescendantRef.current = target
      containsFocus = true
    }
    focusFirstControl()

    const handleFocusIn = (event: FocusEvent) => {
      containsFocus = true
      if (event.target instanceof HTMLElement) focusedDescendantRef.current = event.target
    }
    const handleFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget
      if (!(next instanceof Node) || !node.contains(next)) containsFocus = false
    }
    node.addEventListener('focusin', handleFocusIn)
    node.addEventListener('focusout', handleFocusOut)

    const observer = new MutationObserver(() => {
      // Repair only when focus was inside the popover at the moment of the
      // removal — never steal focus back from a user who already left.
      if (!containsFocus) return
      const focusedDescendant = focusedDescendantRef.current
      if (!focusedDescendant || focusedDescendant.isConnected) return
      focusedDescendantRef.current = null
      queueMicrotask(() => {
        if (!node.isConnected) return
        const active = document.activeElement
        if (active instanceof HTMLElement && active !== document.body) return
        focusFirstControl()
      })
    })
    observer.observe(node, { childList: true, subtree: true })

    return () => {
      observer.disconnect()
      node.removeEventListener('focusin', handleFocusIn)
      node.removeEventListener('focusout', handleFocusOut)
      const previous = previouslyFocusedRef.current
      const active = document.activeElement
      if (
        previous?.isConnected
        && (!active || active === document.body || node.contains(active))
      ) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [])

  const startResize = (event: ReactPointerEvent<HTMLDivElement>, signX: ResizeAxisSign, signY: ResizeAxisSign) => {
    const node = popoverRef.current
    const parent = node?.offsetParent as HTMLElement | null
    if (!node || !parent) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    // The first drag captures the natural rendered height as the floor: the
    // popover can grow from its default size but never shrink below it.
    defaultHeightRef.current ??= node.offsetHeight
    resizeDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWidth: node.offsetWidth,
      startHeight: node.offsetHeight,
      signX,
      signY,
      minWidth: width,
      minHeight: defaultHeightRef.current,
      maxWidth: parent.clientWidth - EDGE_MARGIN * 2,
      maxHeight: parent.clientHeight - EDGE_MARGIN * 2,
    }
    setIsResizing(true)
  }

  const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current
    if (!drag || event.pointerId !== drag.pointerId) return
    // Pointer deltas are in screen px; the popover may be counter-scaled
    // against the drawing zoom, so convert into its own px to track 1:1.
    const dx = (event.clientX - drag.startX) / counterScale
    const dy = (event.clientY - drag.startY) / counterScale
    setUserSize((current) => ({
      width: drag.signX === 0
        ? (current?.width ?? drag.startWidth)
        : Math.round(clamp(drag.startWidth + drag.signX * dx, drag.minWidth, drag.maxWidth)),
      height: drag.signY === 0
        ? (current?.height ?? drag.startHeight)
        : Math.round(clamp(drag.startHeight + drag.signY * dy, drag.minHeight, drag.maxHeight)),
    }))
  }

  const endResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (resizeDragRef.current?.pointerId !== event.pointerId) return
    resizeDragRef.current = null
    setIsResizing(false)
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || closeDisabled) return
      // A confirmation or other portal dialog may be open above this popover.
      // Its focused control owns Escape; letting the window listener also
      // close the composer would enqueue a second discard confirmation.
      if (
        event.target instanceof Element
        && event.target.closest('[data-slot="dialog-content"]')
      ) return
      onClose()
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [closeDisabled, onClose])

  useLayoutEffect(() => {
    const node = popoverRef.current
    const parent = node?.offsetParent as HTMLElement | null
    if (!node || !parent) return undefined

    const updatePosition = () => {
      const parentWidth = parent.clientWidth
      const parentHeight = parent.clientHeight
      if (!parentWidth || !parentHeight) return

      // The popover may never exceed its positioning container: taller content
      // is clamped to maxHeight and scrolls internally (the container clips
      // overflow, so anything past its edge would be unreachable). Clamping the
      // measured height here keeps the placement math correct in the same pass,
      // instead of positioning for the natural height and re-running after the
      // style takes effect.
      const maxHeight = parentHeight - EDGE_MARGIN * 2
      const popoverWidth = node.offsetWidth || width
      const popoverHeight = Math.min(node.offsetHeight || 240, maxHeight)
      const anchorX = (pinX / 100) * parentWidth
      const anchorY = (pinY / 100) * parentHeight
      // Edges of the marker's box; for a point anchor (half-extents 0) these
      // collapse back to the anchor point.
      const leftEdge = anchorX - anchorHalfWidth
      const rightEdge = anchorX + anchorHalfWidth
      const topEdge = anchorY - anchorHalfHeight
      const bottomEdge = anchorY + anchorHalfHeight
      // Edge-anchored markers (GD&T frames) get the tighter gap; point anchors
      // (DFM balloons) keep PIN_GAP so they look exactly as before.
      const gap = (anchorHalfWidth > 0 || anchorHalfHeight > 0) ? markerEdgeGap : PIN_GAP
      const canFitAbove = topEdge >= popoverHeight + gap + EDGE_MARGIN
      const canFitBelow = parentHeight - bottomEdge >= popoverHeight + gap + EDGE_MARGIN
      const canFitLeft = leftEdge >= popoverWidth + gap + EDGE_MARGIN
      const canFitRight = parentWidth - rightEdge >= popoverWidth + gap + EDGE_MARGIN

      let side: PopoverSide
      if (pinY > 72 && canFitAbove) side = 'top'
      else if (pinY < 28 && canFitBelow) side = 'bottom'
      else if (pinX > 60 && canFitLeft) side = 'left'
      else if (canFitRight) side = 'right'
      else if (canFitLeft) side = 'left'
      else if (canFitAbove) side = 'top'
      else side = 'bottom'

      const maxX = parentWidth - popoverWidth - EDGE_MARGIN
      const maxY = parentHeight - popoverHeight - EDGE_MARGIN
      let x: number
      let y: number
      let arrowOffset: number

      if (side === 'left' || side === 'right') {
        x = side === 'left'
          ? leftEdge - popoverWidth - gap
          : rightEdge + gap
        x = clamp(x, EDGE_MARGIN, maxX)
        y = clamp(anchorY - popoverHeight / 2, EDGE_MARGIN, maxY)
        arrowOffset = clamp(anchorY - y, ARROW_SAFE_OFFSET, popoverHeight - ARROW_SAFE_OFFSET)
      } else {
        x = clamp(anchorX - popoverWidth / 2, EDGE_MARGIN, maxX)
        y = side === 'top'
          ? topEdge - popoverHeight - gap
          : bottomEdge + gap
        y = clamp(y, EDGE_MARGIN, maxY)
        arrowOffset = clamp(anchorX - x, ARROW_SAFE_OFFSET, popoverWidth - ARROW_SAFE_OFFSET)
      }

      const next = { x, y, side, arrowOffset, maxHeight }
      if (samePosition(lastPositionRef.current, next)) return
      lastPositionRef.current = next
      setPosition(next)
    }

    let scheduledFrame: number | null = null
    const scheduleUpdatePosition = () => {
      if (scheduledFrame !== null) window.cancelAnimationFrame(scheduledFrame)
      scheduledFrame = window.requestAnimationFrame(() => {
        scheduledFrame = null
        updatePosition()
      })
    }

    updatePosition()
    window.addEventListener('resize', scheduleUpdatePosition)
    const observer = new ResizeObserver(scheduleUpdatePosition)
    observer.observe(parent)
    observer.observe(node)

    return () => {
      window.removeEventListener('resize', scheduleUpdatePosition)
      if (scheduledFrame !== null) window.cancelAnimationFrame(scheduledFrame)
      observer.disconnect()
    }
  }, [anchorHalfHeight, anchorHalfWidth, markerEdgeGap, pinX, pinY, userSize?.height, userSize?.width, width])

  const side = position?.side ?? 'right'
  const arrowOffset = position?.arrowOffset ?? 120
  const transformOrigin = side === 'right'
    ? `left ${arrowOffset}px`
    : side === 'left'
      ? `right ${arrowOffset}px`
      : side === 'top'
        ? `${arrowOffset}px bottom`
        : `${arrowOffset}px top`

  const arrowBaseStyle: CSSProperties = {
    width: 0,
    height: 0,
  }

  const borderArrowStyle: CSSProperties = side === 'right'
    ? { ...arrowBaseStyle, left: -6, top: arrowOffset, borderRight: '6px solid var(--k-border-default)', borderTop: '6px solid transparent', borderBottom: '6px solid transparent' }
    : side === 'left'
      ? { ...arrowBaseStyle, right: -6, top: arrowOffset, borderLeft: '6px solid var(--k-border-default)', borderTop: '6px solid transparent', borderBottom: '6px solid transparent' }
      : side === 'top'
        ? { ...arrowBaseStyle, left: arrowOffset, bottom: -6, borderTop: '6px solid var(--k-border-default)', borderLeft: '6px solid transparent', borderRight: '6px solid transparent' }
        : { ...arrowBaseStyle, left: arrowOffset, top: -6, borderBottom: '6px solid var(--k-border-default)', borderLeft: '6px solid transparent', borderRight: '6px solid transparent' }

  const fillArrowStyle: CSSProperties = side === 'right'
    ? { ...arrowBaseStyle, left: -5, top: arrowOffset, borderRight: '6px solid var(--k-bg-surface)', borderTop: '6px solid transparent', borderBottom: '6px solid transparent' }
    : side === 'left'
      ? { ...arrowBaseStyle, right: -5, top: arrowOffset, borderLeft: '6px solid var(--k-bg-surface)', borderTop: '6px solid transparent', borderBottom: '6px solid transparent' }
      : side === 'top'
        ? { ...arrowBaseStyle, left: arrowOffset, bottom: -5, borderTop: '6px solid var(--k-bg-surface)', borderLeft: '6px solid transparent', borderRight: '6px solid transparent' }
        : { ...arrowBaseStyle, left: arrowOffset, top: -5, borderBottom: '6px solid var(--k-bg-surface)', borderLeft: '6px solid transparent', borderRight: '6px solid transparent' }

  const arrowClassName = side === 'left' || side === 'right'
    ? 'absolute -translate-y-1/2'
    : 'absolute -translate-x-1/2'

  const stopPopoverGesture = (event: SyntheticEvent) => {
    event.stopPropagation()
  }

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Comment popover"
      tabIndex={-1}
      data-kyumi-popover="true"
      className={cn(
        'animate-popover-in-150 absolute flex flex-col rounded-[10px] border border-border bg-background shadow-lg',
        isResizing && 'select-none',
      )}
      onClick={stopPopoverGesture}
      onDoubleClick={stopPopoverGesture}
      onPointerDown={stopPopoverGesture}
      onPointerMove={stopPopoverGesture}
      onPointerUp={stopPopoverGesture}
      onWheel={stopPopoverGesture}
      onTouchStart={stopPopoverGesture}
      onTouchMove={stopPopoverGesture}
      style={{
        width: userSize?.width ?? width,
        height: userSize?.height,
        // Once user-sized, the drag math clamps to the container instead of
        // the static cap, so the popover can grow past the default cap. The
        // cap honors a wider requested width (e.g. the DFM composer card).
        maxWidth: userSize ? undefined : `min(${Math.max(360, width)}px, 90vw)`,
        maxHeight: position?.maxHeight,
        left: position?.x ?? `${pinX}%`,
        top: position?.y ?? `${pinY}%`,
        transform: counterScale !== 1 ? `scale(${counterScale})` : undefined,
        transformOrigin,
        opacity: position ? 1 : 0,
        zIndex: 50,
      }}
    >
      {/* Arrow pointing toward pin - border layer */}
      <div
        className={arrowClassName}
        style={borderArrowStyle}
      />
      {/* Arrow - fill layer */}
      <div
        className={arrowClassName}
        style={fillArrowStyle}
      />

      {/* Header (headerless when the child supplies its own chrome + close) */}
      {headerLeft !== undefined && (
        <div className="flex shrink-0 items-center justify-between border-b border-border px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-1.5">{headerLeft}</div>
          <div className="flex shrink-0 items-center gap-1">
            {headerRight}
            <button
              type="button"
              onClick={onClose}
              disabled={closeDisabled}
              aria-label="Close"
              className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Body scrolls when maxHeight clamps the popover, so every control stays
          reachable on short viewports; the header stays pinned above it. When
          user-sized it becomes a flex column filling the explicit height, so
          thread content can flex-grow into the added space. */}
      <div className={cn('min-h-0 overflow-y-auto rounded-b-[10px]', userSize && 'flex flex-1 flex-col')}>
        <CommentPopoverUserSizedContext.Provider value={userSize !== null}>
          {children}
        </CommentPopoverUserSizedContext.Provider>
      </div>

      {resizable && RESIZE_HANDLES.map(({ handle, signX, signY, className }) => (
        <div
          key={handle}
          data-resize-handle={handle}
          aria-hidden="true"
          className={cn('absolute z-10', className)}
          style={{ touchAction: 'none' }}
          onPointerDown={(event) => startResize(event, signX, signY)}
          onPointerMove={moveResize}
          onPointerUp={endResize}
          onPointerCancel={endResize}
        />
      ))}
    </div>
  )
}
