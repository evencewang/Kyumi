import {
  useEffect,
  useState,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'

import { Dialog } from '@/components/ui/dialog'
import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import { KyumiSkeleton } from '@/components/ui/kyumi-content'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiDialogDescription, KyumiDialogTitle } from '@/components/ui/kyumi-overlays'
import { KyumiIcon, type KyumiGlyphName } from '@/design-system'
import { cn } from '@/lib/utils'

import type { UprevReadStatus } from './lib/read-status'

import './uprev.css'

/**
 * The info box's ringed "i", the prototype's own path. The design system has
 * no such glyph and the sheet is locked, so the notice draws it here on the
 * attributes KyumiIcon renders.
 */
const INFO_RING = (
  <svg aria-hidden="true" className="k-icon" fill="currentColor" focusable="false" viewBox="0 0 16 16">
    <path
      d="M8 1.6a6.4 6.4 0 1 0 0 12.8A6.4 6.4 0 0 0 8 1.6zm0 1.6a4.8 4.8 0 1 1 0 9.6 4.8 4.8 0 0 1 0-9.6zM7.2 6.4h1.6v4.8H7.2zM7.2 4.4h1.6V6H7.2z"
      fillRule="evenodd"
    />
  </svg>
)

/**
 * The sheet's info `.alert`: the glyph, then the sentence. Every window and
 * the dock read their notice through it, so the box opens the same way.
 */
export function UprevNotice({ atFoot = false, children }: { atFoot?: boolean; children: ReactNode }) {
  return (
    <p
      className={atFoot ? 'k-uprev-window__notice k-uprev-window__foot-field' : 'k-uprev-window__notice'}
      role="status"
    >
      {INFO_RING}
      <span>{children}</span>
    </p>
  )
}

/**
 * A line in the foot's row: a refusal, a notice the press raised, or the
 * quiet sentence of an ask that ended under the window.
 */
export interface UprevFootLine {
  tone: 'error' | 'info' | 'quiet'
  text: string
}

/** Where a moved window sits, from the centre it opens at. */
interface WindowOffset {
  x: number
  y: number
}

const CENTRED: WindowOffset = { x: 0, y: 0 }
/** On the page root while a window is dragged: one grabbing cursor, nothing selects. */
const DRAGGING_CLASS = 'k-window-dragging'

/**
 * The offset that keeps the window fully on screen. The frame centres the
 * window, so its centred place is read from its layout size (a transform in
 * flight, such as the opening zoom, does not change it).
 */
function clampOffset(windowBox: HTMLElement, wanted: WindowOffset): WindowOffset {
  const clamp = (value: number, size: number, room: number) => {
    const centredStart = (room - size) / 2
    const lowest = -centredStart
    const highest = room - size - centredStart
    // A window larger than the screen keeps its start edge on screen.
    return highest < lowest ? lowest : Math.min(Math.max(value, lowest), highest)
  }
  return {
    x: clamp(wanted.x, windowBox.offsetWidth, window.innerWidth),
    y: clamp(wanted.y, windowBox.offsetHeight, window.innerHeight),
  }
}

const sameOffset = (a: WindowOffset, b: WindowOffset) => a.x === b.x && a.y === b.y

/**
 * A window the user moves by its head (01d): a pointer drag on the head,
 * buttons excepted, moves it, held fully inside the viewport while dragging,
 * on a resize and when the window grows. It opens centred each time, since the
 * offset lives with the window.
 */
function useMovableWindow(enabled: boolean) {
  // The head is held in state, so the listeners start once the portalled
  // window is really in the page.
  const [head, setHead] = useState<HTMLElement | null>(null)
  const [offset, setOffset] = useState<WindowOffset>(CENTRED)
  const windowBox = head?.closest<HTMLElement>('[data-slot="dialog-content"]') ?? null

  useEffect(() => {
    if (!enabled || !windowBox) return
    const keepOnScreen = () => setOffset((current) => {
      const next = clampOffset(windowBox, current)
      return sameOffset(next, current) ? current : next
    })
    window.addEventListener('resize', keepOnScreen)
    const grows = new ResizeObserver(keepOnScreen)
    grows.observe(windowBox)
    return () => {
      window.removeEventListener('resize', keepOnScreen)
      grows.disconnect()
    }
  }, [enabled, windowBox])

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !windowBox) return
    if (event.target instanceof Element && event.target.closest('button')) return
    // No text selection, and the drag never takes focus.
    event.preventDefault()
    const start = { x: event.clientX, y: event.clientY, from: offset }
    const root = document.documentElement
    root.classList.add(DRAGGING_CLASS)
    const move = (moved: PointerEvent) => {
      const next = clampOffset(windowBox, {
        x: start.from.x + moved.clientX - start.x,
        y: start.from.y + moved.clientY - start.y,
      })
      setOffset((current) => (sameOffset(next, current) ? current : next))
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      root.classList.remove(DRAGGING_CLASS)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }

  const moved = !sameOffset(offset, CENTRED)
  return {
    attachHead: setHead,
    onHeadPointerDown: enabled ? onPointerDown : undefined,
    // Placed from the centre it opens at, so the frame's centring stands.
    movedStyle: enabled && moved
      ? { left: `calc(50% + ${offset.x}px)`, top: `calc(50% + ${offset.y}px)` }
      : undefined,
  }
}

/** The window's own drag-and-drop handlers, for a window that takes a drop anywhere on it. */
export type UprevWindowDropHandlers = Pick<
  ComponentProps<'div'>,
  'onDragEnter' | 'onDragLeave' | 'onDragOver' | 'onDrop'
>

/**
 * The up-rev windows' one frame (R278; the prototype's 720 × 360 window on
 * the `k-mnt-uprev-dialog` recipe): the head with the up-rev glyph, the
 * node's name and number and the recipe's pair "REV 2 › REV 3"; the rail,
 * each step ticked once passed; the body; the foot. One fixed height, which
 * only a step that asks for it grows past. A window that answers presses
 * gives `footLine`: it sits in the foot's own row, between Cancel and the
 * buttons, so a refusal lands beside the button that raised it and grows
 * nothing (R83).
 *
 * The create window shares it (R333): its own glyph, free head words in place
 * of the node name and number, one starting revision mark in place of the
 * pair, a close at the head's far right on Cancel's own path, and a step that
 * may pass with no tick.
 */
export function UprevWindowFrame({
  nodeName,
  partNumber,
  fromRevision,
  toRevision,
  revision,
  glyph = 'up-rev',
  title,
  subtitle,
  className,
  closeLabel,
  steps,
  stepsLabel = 'Steps',
  current,
  passedWithoutCheck = [],
  doors = [],
  onStep,
  onStepBack,
  grow = false,
  onDismiss,
  foot,
  footLine,
  children,
  overlays,
  dropHandlers,
  movable = false,
  windowRef,
  rail = true,
  initialFocus,
  finalFocus,
  onKeyDown,
}: {
  /** The node's name in the head; a window with free words gives `title` instead. */
  nodeName?: string
  partNumber?: string | null
  fromRevision: number | null
  toRevision: number | null
  /** One starting revision mark, "REV 1", where there is no pair to draw. */
  revision?: number | null
  /** The head's glyph; the create window passes the sheet's plus. */
  glyph?: KyumiGlyphName
  /** Free head words, in place of the node name and the part number. */
  title?: string
  subtitle?: string | null
  /** The window's own class, for a caller carrying feature CSS of its own. */
  className?: string
  /** A close at the head's far right, on the same path as Cancel. */
  closeLabel?: string
  steps: readonly string[]
  stepsLabel?: string
  /** The step on show; the ones before it read as passed. */
  current: number
  /** Passed steps that read with no tick (a Model step nothing was added to). */
  passedWithoutCheck?: readonly number[]
  /** Steps that open a view of their own (the Pending window's Approvers door). */
  doors?: readonly number[]
  onStep?: (index: number) => void
  /** Given, every finished step is a button that jumps back to it (the commit window, 4A). */
  onStepBack?: (index: number) => void
  grow?: boolean
  /** Escape, the backdrop or a close the dialog asks for; the window decides. */
  onDismiss: () => void
  foot: ReactNode
  /** The foot row's line; undefined when the window carries none. */
  footLine?: UprevFootLine | null
  children: ReactNode
  /** A confirm raised over the window (the guard, Withdraw). */
  overlays?: ReactNode
  /** Drag-and-drop on the whole window (the create window's related files). */
  dropHandlers?: UprevWindowDropHandlers
  /** The head moves the window (the create window); the others stay put. */
  movable?: boolean
  /**
   * The window box itself: given, the window opens with focus on itself
   * rather than on its first control (the create window, so its drop zone is
   * never drawn focused on open), and the caller can return focus to it.
   */
  windowRef?: RefObject<HTMLDivElement | null>
  /**
   * False draws one step with no rail, one column (the New draft window, 03b
   * S1); its size is the caller's own CSS.
   */
  rail?: boolean
  /** The control that takes focus on open, in place of the window or its first control. */
  initialFocus?: RefObject<HTMLElement | null>
  /** Where focus goes when the window goes (the New draft window lands on the draft's card). */
  finalFocus?: () => HTMLElement | null | boolean
  /** Keys on the window box (the commit window's Enter while the box itself holds focus). */
  onKeyDown?: ComponentProps<'div'>['onKeyDown']
}) {
  const { attachHead, onHeadPointerDown, movedStyle } = useMovableWindow(movable)
  // The confirm is portalled to the body, so the frame lays its own scrim
  // over the box: the dim reads over the window alone, as the prototype
  // draws it, and never over the page behind it.
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onDismiss() }}>
      <KyumiMntDialogContent
        className={cn('k-mnt-uprev-dialog k-uprev-window', className)}
        data-grow={grow || undefined}
        data-movable={movable || undefined}
        data-one-step={!rail || undefined}
        finalFocus={finalFocus}
        initialFocus={initialFocus ?? windowRef ?? true}
        ref={windowRef}
        showCloseButton={false}
        onKeyDown={onKeyDown}
        style={movedStyle}
        {...dropHandlers}
      >
        <header className="k-mnt-uprev-dialog__header" onPointerDown={onHeadPointerDown} ref={attachHead}>
          <KyumiIcon aria-hidden="true" className="k-uprev-window__glyph" name={glyph} />
          <div className="k-mnt-uprev-dialog__identity">
            <KyumiDialogTitle>{title ?? nodeName}</KyumiDialogTitle>
            {(subtitle ?? partNumber) ? (
              <KyumiDialogDescription className="k-mnt-uprev-dialog__part-number">
                {subtitle ?? partNumber}
              </KyumiDialogDescription>
            ) : null}
          </div>
          {fromRevision === null && revision !== null && revision !== undefined ? (
            <span aria-label={`Rev ${revision}`} className="k-mnt-uprev-dialog__revision-pair">
              <strong>REV {revision}</strong>
            </span>
          ) : null}
          {fromRevision !== null ? (
            <span
              aria-label={`Rev ${fromRevision} to ${toRevision !== null ? `Rev ${toRevision}` : 'the next revision'}`}
              className="k-mnt-uprev-dialog__revision-pair"
            >
              <span>REV {fromRevision}</span>
              <span aria-hidden="true">›</span>
              <strong>{toRevision !== null ? `REV ${toRevision}` : 'NEXT'}</strong>
            </span>
          ) : null}
          {closeLabel ? (
            <KyumiIconButton label={closeLabel} onClick={onDismiss}>
              <KyumiIcon aria-hidden="true" name="close" />
            </KyumiIconButton>
          ) : null}
        </header>

        <div className="k-mnt-uprev-dialog__layout">
          {rail ? (
            <ol aria-label={stepsLabel} className="k-mnt-uprev-dialog__steps">
              {steps.map((label, index) => {
                const mark = (
                  <span aria-hidden="true">
                    {index < current && !passedWithoutCheck.includes(index) ? <KyumiIcon name="check" /> : null}
                  </span>
                )
                const shared = {
                  'aria-current': index === current ? 'step' as const : undefined,
                  className: 'k-mnt-uprev-dialog__step k-uprev-window__step',
                  'data-done': index < current || undefined,
                }
                return (
                  <li key={label}>
                    {doors.includes(index) && onStep ? (
                      <button {...shared} onClick={() => onStep(index)} type="button">
                        {mark}
                        {label}
                      </button>
                    ) : index < current && onStepBack ? (
                      <button {...shared} onClick={() => onStepBack(index)} type="button">
                        {mark}
                        {label}
                      </button>
                    ) : (
                      <span {...shared}>
                        {mark}
                        {label}
                      </span>
                    )}
                  </li>
                )
              })}
            </ol>
          ) : null}
          <div className="k-mnt-uprev-dialog__body">
            <div className="k-mnt-uprev-dialog__fields">{children}</div>
          </div>
        </div>

        <footer className="k-mnt-uprev-dialog__footer">
          {footLine !== undefined ? (
            <div aria-live="polite" className="k-uprev-window__foot-line" data-tone={footLine?.tone}>
              {footLine?.text ?? null}
            </div>
          ) : null}
          {foot}
        </footer>
        {overlays ? <div aria-hidden="true" className="k-uprev-window__scrim" /> : null}
        {overlays}
      </KyumiMntDialogContent>
    </Dialog>
  )
}

const READ_FAILED = 'Couldn’t read this up-rev. Try again.'

/**
 * The body while a read is out or refused (principle 13): the sheet's
 * skeleton rows in the fixed frame, or one line with Retry calling the read
 * again, or the sentence for a draft or ask that is gone, with Close live in
 * the foot.
 */
export function UprevReadState({
  status,
  goneLine,
  onRetry,
}: {
  status: Exclude<UprevReadStatus, 'ready'>
  goneLine: string
  onRetry: () => void
}) {
  if (status === 'loading') {
    return (
      <div aria-busy="true" aria-label="Loading" className="k-uprev-window__loading" role="status">
        <KyumiSkeleton className="k-uprev-window__skeleton-label" />
        <KyumiSkeleton />
        <KyumiSkeleton />
      </div>
    )
  }
  if (status === 'gone') return <p className="k-uprev-window__text" role="alert">{goneLine}</p>
  return (
    <div className="k-uprev-window__retry" role="alert">
      <span>{READ_FAILED}</span>
      <KyumiButton onClick={onRetry} variant="ghost">Retry</KyumiButton>
    </div>
  )
}

/**
 * A person's row (the sheet's `.row` with the square avatar): initials, name,
 * meta. `data-person` marks it off the file row, which stands shorter.
 */
export function UprevPersonRow({
  initials,
  name,
  meta,
  action,
}: {
  initials: string
  name: string
  meta?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="k-mnt-uprev-dialog__file-row k-uprev-window__row" data-person="">
      <span aria-hidden="true" className="k-uprev-window__avatar">{initials}</span>
      <span className="k-uprev-window__row-label">{name}</span>
      {meta ? <span className="k-uprev-window__row-meta">{meta}</span> : null}
      {action}
    </div>
  )
}

/**
 * A file's row: the file glyph, its name, and its meta ("model", "kept from
 * Rev 2"), if any. A caller that reads the glyph from the file itself passes
 * its own; without one the row wears the sheet glyph it has always worn.
 */
export function UprevFileRow({ name, meta, glyph }: {
  name: string
  meta?: string | null
  glyph?: ReactNode
}) {
  return (
    <div className="k-mnt-uprev-dialog__file-row k-uprev-window__row">
      {glyph ?? <KyumiIcon aria-hidden="true" className="k-uprev-window__row-glyph" name="drawing" />}
      <span className="k-uprev-window__row-label">{name}</span>
      {meta ? <span className="k-uprev-window__row-meta">{meta}</span> : null}
    </div>
  )
}
