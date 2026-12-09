import type { ReactNode } from 'react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { CursorTooltip } from '@/components/ui/cursor-tooltip'
import { KyumiMntTooltipContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  KyumiTooltip,
  KyumiTooltipProvider,
  KyumiTooltipTrigger,
} from '@/components/ui/kyumi-overlays'

import {
  CONTEXT_MENU_Z,
  isContextMenuSeparator as isSeparator,
  visibleContextMenuEntries,
  type ContextMenuEntry,
  type ContextMenuItem,
} from '../lib/context-menu-entries'
import { MENU_VIEWPORT_MARGIN, menuPlacement } from '../lib/menu-placement'
import './context-menu.css'

/** An inactive row's reason (03d): the app tooltip right of the menu, 300 ms after hover or keyboard focus. */
const INACTIVE_TIP_DELAY = 300
/** From the row's right edge: past the menu's padding and border, a small gap beyond the menu. */
const INACTIVE_TIP_OFFSET = 10


export interface ContextMenuProps {
  /** Names the menu for a screen reader — "Actions for Gearbox housing". */
  label: string
  /** The viewer menu's small heading above the rows ("Canvas"), or a node's name; not an item. */
  heading?: string
  /**
   * A glyph before the heading (a node's kind glyph): the heading then reads
   * as the node's name in item ink, the glyph in the items' glyph column.
   * Passed in, since `_shared` cannot draw a feature's glyphs.
   */
  headingGlyph?: ReactNode
  /** The heading's `title`; defaults to `heading` ("Part · Camera Body" for a node). */
  headingTitle?: string
  /**
   * An element whose wheel and touch scrolling is held while the menu is open
   * (a rail row's menu holds its tree, so the menu stays at its row).
   */
  lockScroll?: HTMLElement | null
  /** Close when the window loses focus or is resized. */
  closeOnWindowBlur?: boolean
  items: readonly ContextMenuEntry[]
  /**
   * Rows that do not apply are hidden rather than greyed (01g, 5B): a row
   * with a `disabledReason` is dropped, and with it any rule left dangling.
   */
  hideDisabled?: boolean
  /** Where it was asked for: a pointer, or the row's own rect for a key press. */
  x: number
  y: number
  /**
   * What to flip above when opening downwards would overflow. Defaults to `y`.
   * A button must pass its **top**, or the flipped menu lands on the button.
   */
  flipAboveY?: number
  onClose: () => void
  /** The row it was opened from. Focus goes back here when it closes. */
  returnFocusTo?: HTMLElement | null
  /**
   * A control that toggles this menu, exempt from outside-dismissal.
   *
   * Without it a toggle is impossible, and not for want of trying: this
   * component's dismissal listener is a **window capture** `pointerdown`, so it
   * runs before any React handler on the trigger — and React 19 flushes that
   * discrete update synchronously. By the time the trigger's own handler runs
   * the menu is already gone, so it can only ever re-open. Measured: four
   * consecutive clicks left the menu open all four times, `aria-expanded` stuck
   * at "true", with an unmount/remount flicker each time.
   */
  toggledBy?: HTMLElement | null
}

/**
 * A menu of actions at a point, portalled to `body`.
 *
 * Extracted from `ModelStructureContextMenu`, which had the four things worth
 * keeping — a portal, fixed positioning, capture-phase dismissal and Escape —
 * and rendered a hardcoded command registry for its body. This takes `items`,
 * so the menu is a menu and the commands belong to whoever opened it.
 *
 * It deliberately does **not** inherit that component's `ASSEMBLY_VIEW_ENABLED`
 * flag; the flag gates the model-structure POC, not the idea of a menu. The
 * kernel-boundary ESLint rule backs that up — but only for `@/features/*`
 * paths, so a relative `'../../model-structure/flag'` would slip past it. The
 * rule is a guardrail here, not a proof.
 *
 * What the original lacked, and what a menu is unusable without: it never
 * flipped at an edge (raw client coordinates hang a menu off a 352px rail),
 * never took focus, had no arrow keys, and never gave focus back — so it was
 * reachable by right-click and by nothing else. A right-click alone also fails
 * on trackpads configured without a secondary click, which is why the keyboard
 * path is a requirement rather than a courtesy.
 *
 * It draws in the 3D viewer's right-click look (01g): an optional heading, a
 * glyph slot on each row, key hints at the end, rules between groups, all on
 * the `--k` tokens so light and dark both hold (`context-menu.css`).
 */
export function ContextMenu({
  label,
  heading,
  headingGlyph,
  headingTitle,
  items,
  hideDisabled = false,
  x,
  y,
  flipAboveY,
  onClose,
  returnFocusTo,
  toggledBy,
  lockScroll,
  closeOnWindowBlur = false,
}: ContextMenuProps) {
  const entries = useMemo(() => visibleContextMenuEntries(items, hideDisabled), [hideDisabled, items])
  const rows = useMemo(
    () => entries.filter((entry): entry is ContextMenuItem => !isSeparator(entry)),
    [entries],
  )
  const menuRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const reasonIdBase = useId()
  /**
   * The first pass, before the menu has a size — and it must not constrain the
   * height, which is the subtle part.
   *
   * `menuPlacement` derives `maxHeight` from `top`, so an unflipped first pass
   * yields exactly the space below the pointer. Applied to the node, that caps
   * it — and then the measurement below reads back **the cap**, not the menu's
   * natural height. Substituting: the flip asks whether `y + (vh - 8 - y)` is
   * greater than `vh - 8`, which is never true at any `y`. A fixed point at the
   * wrong answer, so re-running it changes nothing: a menu opened near the
   * bottom of the window collapsed to a sliver — one item of six at y=840 —
   * and no amount of measuring could recover.
   *
   * So the first pass gets the whole viewport allowance. The menu reaches its
   * real height, the measurement is of the menu rather than of a previous
   * guess, and the second pass computes the flip from something true.
   */
  const [placement, setPlacement] = useState(() => ({
    ...menuPlacement({
      x, y, flipAboveY, menuWidth: 0, menuHeight: 0,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }),
    maxHeight: window.innerHeight - 2 * MENU_VIEWPORT_MARGIN,
  }))

  // Measured, not guessed: the flip depends on how big the menu actually is,
  // which is not known until its items have rendered. A layout effect so the
  // correction lands before the browser paints and nothing is seen to jump.
  //
  // This is the one shape the "no setState in an effect" rule does not cover —
  // a measurement that cannot be taken before the thing exists. It settles in
  // exactly one extra pass rather than cascading, because the deps are the
  // coordinates the menu was opened at, not anything this render produces.
  // Writing `left`/`top` straight onto the node would avoid the pass, and was
  // rejected: React re-applies the `style` prop from its own last-rendered
  // value, so the position would silently snap back on the next render of any
  // ancestor.
  useLayoutEffect(() => {
    const rect = menuRef.current?.getBoundingClientRect()
    if (!rect) return
    setPlacement(menuPlacement({
      x, y, flipAboveY,
      menuWidth: rect.width,
      menuHeight: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    }))
  }, [x, y, flipAboveY, entries.length])

  // Focus lands inside the menu, or the keyboard is still on the row behind it:
  // arrows would move the tree, and the items would be pointer-only.
  useLayoutEffect(() => {
    itemRefs.current[activeIndex]?.focus({ preventScroll: true })
  }, [activeIndex])

  // Focus goes back to the row on the way out — but only if the menu still has
  // it. Closing because something else was clicked means focus is already
  // somewhere deliberate, and restoring it then drags the user back. The row
  // takes it without scrolling: a rail row or a card on a camera plane must not
  // move under the hand that just used its menu (01g).
  useLayoutEffect(() => {
    const menu = menuRef.current
    return () => {
      if (!returnFocusTo) return
      const active = document.activeElement
      if (active && active !== document.body && !menu?.contains(active)) return
      returnFocusTo.focus({ preventScroll: true })
    }
  }, [returnFocusTo])

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (menuRef.current?.contains(target)) return
      // The trigger closes this itself, on the click that follows. Dismissing
      // here instead would destroy the menu before that handler can see it.
      if (toggledBy?.contains(target)) return
      onClose()
    }
    // On `window`, so Escape closes it from wherever focus has ended up. In the
    // capture phase, and claimed: Escape closes one layer per press (01g), so
    // the menu takes it before anything behind it (a docked side card, a
    // focused path) sees it.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [onClose, toggledBy])

  // Opt-in holds (Y7): the locked element does not scroll under the menu, and
  // a blur or resize closes it rather than leaving it hanging off a moved row.
  useEffect(() => {
    if (!lockScroll) return undefined
    const hold = (event: Event) => event.preventDefault()
    lockScroll.addEventListener('wheel', hold, { passive: false })
    lockScroll.addEventListener('touchmove', hold, { passive: false })
    return () => {
      lockScroll.removeEventListener('wheel', hold)
      lockScroll.removeEventListener('touchmove', hold)
    }
  }, [lockScroll])
  useEffect(() => {
    if (!closeOnWindowBlur) return undefined
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [closeOnWindowBlur, onClose])

  const handleMenuKeyDown = useCallback((event: React.KeyboardEvent) => {
    const last = rows.length - 1
    if (event.key === 'ArrowDown') setActiveIndex((index) => (index >= last ? 0 : index + 1))
    else if (event.key === 'ArrowUp') setActiveIndex((index) => (index <= 0 ? last : index - 1))
    else if (event.key === 'Home') setActiveIndex(0)
    else if (event.key === 'End') setActiveIndex(last)
    // A menu is not part of the page's tab ring: Tab closes it rather than
    // walking its items. `preventDefault` with it, or the browser *also* moves
    // focus to whatever follows the menu item, racing the focus-return — which
    // landed the user on the ⋯ button instead of the row, the one place this
    // component's own docstring says not to leave them.
    else if (event.key === 'Tab') onClose()
    else return
    event.preventDefault()
  }, [rows.length, onClose])

  if (rows.length === 0) return null

  let rowIndex = -1
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={handleMenuKeyDown}
      style={{
        position: 'fixed',
        left: placement.left,
        top: placement.top,
        // Flipping cannot save a menu taller than the window, and the failure
        // is silent — the items past the edge are simply not reachable.
        maxHeight: placement.maxHeight,
        overflowY: 'auto',
        zIndex: CONTEXT_MENU_Z,
      }}
      className="k-context-menu"
    >
      {heading && headingGlyph ? (
        <div
          aria-hidden="true"
          className="k-context-menu__heading k-context-menu__heading--glyph"
          title={headingTitle ?? heading}
        >
          <span className="k-context-menu__glyph">{headingGlyph}</span>
          <span className="k-context-menu__heading--node">{heading}</span>
        </div>
      ) : heading ? (
        <div aria-hidden="true" className="k-context-menu__heading" title={headingTitle ?? heading}>{heading}</div>
      ) : null}
      {entries.map((entry) => {
        if (isSeparator(entry)) {
          return <div aria-hidden="true" className="k-context-menu__separator" key={entry.id} role="separator" />
        }
        const item = entry
        const index = ++rowIndex
        const inactiveReason = item.disabledReason ? undefined : item.inactiveReason
        const reasonId = inactiveReason ? `${reasonIdBase}-${item.id}` : undefined
        const menuItem = (
          <button
            key={item.id}
            ref={(element) => { itemRefs.current[index] = element }}
            type="button"
            role="menuitem"
            // `aria-disabled`, not `disabled`. A disabled button leaves the arrow
            // walk and the tab order, so the reason it carries — the only thing
            // it is there for — becomes unreachable without a pointer.
            aria-disabled={item.disabledReason || inactiveReason ? true : undefined}
            aria-describedby={reasonId}
            aria-keyshortcuts={item.keys?.length ? item.keys.join(' ') : undefined}
            data-tone={item.tone}
            tabIndex={index === activeIndex ? 0 : -1}
            className="k-context-menu__row"
            onFocus={() => setActiveIndex(index)}
            onClick={() => {
              if (item.disabledReason) return
              item.onSelect()
              onClose()
            }}
          >
            {item.glyph ? (
              <span aria-hidden="true" className="k-context-menu__glyph">{item.glyph}</span>
            ) : null}
            <span className="k-context-menu__label">{item.label}</span>
            {item.keys?.length ? (
              <span aria-hidden="true" className="k-context-menu__keys">
                {item.keys.map((key) => <kbd className="k-context-menu__kbd" key={key}>{key}</kbd>)}
              </span>
            ) : null}
            {/* Hidden: read as the row's description, never as part of its name. */}
            {inactiveReason ? <span hidden id={reasonId}>{inactiveReason}</span> : null}
          </button>
        )

        if (inactiveReason) {
          // Its own delay group: the app's provider (delay 0) would otherwise open it at once.
          // The card's and the bar's look (KyumiMntTooltipContent): the positioner sits on the tooltip layer, over the menu.
          return (
            <KyumiTooltipProvider delay={INACTIVE_TIP_DELAY} key={item.id}>
              <KyumiTooltip>
                <KyumiTooltipTrigger delay={INACTIVE_TIP_DELAY} render={menuItem} />
                <KyumiMntTooltipContent role="tooltip" side="right" sideOffset={INACTIVE_TIP_OFFSET}>
                  {inactiveReason}
                </KyumiMntTooltipContent>
              </KyumiTooltip>
            </KyumiTooltipProvider>
          )
        }

        return item.disabledReason ? (
          <CursorTooltip key={item.id} content={item.disabledReason}>
            {menuItem}
          </CursorTooltip>
        ) : menuItem
      })}
    </div>,
    document.body,
  )
}
