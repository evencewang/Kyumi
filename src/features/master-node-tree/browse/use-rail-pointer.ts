import type { RefObject } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'

import type { MasterNodeTreeRailRow } from './types'

const ROW = '.mnt-browse-rail-row'
const PIECE = '.mnt-browse-rail-row__guide'
/** The guard after the last `scroll` (or after `scrollend`). */
const SCROLL_GUARD_MS = 150
/** How long a closed menu's row keeps its trail: past the 100ms fade. */
const MENU_TRAIL_MS = 250

interface RailPointerState {
  /** The row under the pointer. */
  current: Element | null
  /** The row the pointer just left; the only row whose tint fades (Y4). */
  trail: Element | null
  /** The parent whose line is under the pointer (line click A). */
  hotOwner: string | null
  /** The pointer type of the last press, so a touch tap on a line does nothing. */
  lastPress: string | null
  scrollTimer: ReturnType<typeof setTimeout> | null
  snapFrame: number | null
}

export interface UseRailPointerOptions {
  rows: readonly MasterNodeTreeRailRow[]
  /** A click (not a touch tap) on a line: collapse that line's owner. */
  onLineClick: (ownerPath: string) => void
}

function rowFor(tree: HTMLElement, path: string): HTMLElement | null {
  for (const row of tree.querySelectorAll<HTMLElement>(ROW)) {
    if (row.dataset.occurrencePath === path) return row
  }
  return null
}

/** A rail menu is open (the right-click target or an open ⋯), or any menu. */
function menuOpen(tree: HTMLElement): boolean {
  return Boolean(
    tree.querySelector('[data-menu-target], .mnt-browse-rail-row__actions[data-popup-open]')
      ?? tree.ownerDocument.querySelector('[role="menu"]'),
  )
}

/**
 * The rail's pointer looks (H2 with Y4, line click A): the hover trail, the
 * hot line, touch, the scroll guard and the selection snap. Everything is a
 * DOM attribute written here, never rendered by React, so pointer movement
 * causes no rail render:
 * - `data-trail` on the one row the pointer just left (its tint fades 100ms);
 * - `data-hot` on every piece of the line under the pointer, `data-hot-parent`
 *   on its owner row, `data-hot-owner` on the tree;
 * - `data-input="touch"` on the tree after a touch press, until a mouse moves;
 * - `data-scrolling` while the tree scrolls, `data-snap` for two frames after
 *   the selection changes.
 * Mouse events, not pointer events, drive the hover: Firefox fires only mouse
 * events after a scroll.
 */
export function useRailPointer(
  treeRef: RefObject<HTMLElement | null>,
  { rows, onLineClick }: UseRailPointerOptions,
): void {
  const state = useRef<RailPointerState>({
    current: null,
    hotOwner: null,
    lastPress: null,
    scrollTimer: null,
    snapFrame: null,
    trail: null,
  })
  /** The mounted listeners' own hot setter, for the commit sync below. */
  const hotRef = useRef<((owner: string | null) => void) | null>(null)
  const lineClick = useRef(onLineClick)
  useLayoutEffect(() => {
    lineClick.current = onLineClick
  })

  useEffect(() => {
    const tree = treeRef.current
    if (!tree) return undefined
    const s = state.current
    const view = tree.ownerDocument.defaultView

    const setHot = (owner: string | null) => {
      if (owner === s.hotOwner) return
      tree.querySelectorAll('[data-hot]').forEach((element) => element.removeAttribute('data-hot'))
      tree.querySelectorAll('[data-hot-parent]').forEach((element) => element.removeAttribute('data-hot-parent'))
      s.hotOwner = owner
      if (!owner) {
        tree.removeAttribute('data-hot-owner')
        return
      }
      tree.setAttribute('data-hot-owner', owner)
      tree.querySelectorAll<HTMLElement>(PIECE).forEach((piece) => {
        if (piece.dataset.owner === owner) piece.setAttribute('data-hot', 'true')
      })
      rowFor(tree, owner)?.setAttribute('data-hot-parent', '')
    }
    hotRef.current = setHot

    const leaveRow = () => {
      // The selected row never fades, so leaving it keeps the older trail's
      // fade running.
      if (s.current?.getAttribute('aria-selected') === 'true') return
      s.trail?.removeAttribute('data-trail')
      s.trail = null
      if (s.current?.isConnected) {
        s.current.setAttribute('data-trail', '')
        s.trail = s.current
      }
    }

    const onMouseOver = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const row = target?.closest(ROW) ?? null
      if (row !== s.current) {
        leaveRow()
        s.current = row
      }
      const piece = target?.closest<HTMLElement>(PIECE)
      // Never while the tree scrolls: the pointer lands on lines it never
      // moved to.
      const lights = piece?.dataset.owner
        && !tree.hasAttribute('data-scrolling')
        && tree.getAttribute('data-input') !== 'touch'
        && !menuOpen(tree)
      setHot(lights ? piece.dataset.owner! : null)
    }
    const onMouseLeave = () => {
      leaveRow()
      s.current = null
      setHot(null)
    }
    const onPointerDown = (event: PointerEvent) => {
      s.lastPress = event.pointerType
      if (event.pointerType === 'touch') {
        tree.setAttribute('data-input', 'touch')
        setHot(null)
      }
    }
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && tree.hasAttribute('data-input')) {
        tree.removeAttribute('data-input')
      }
    }
    // A press on a line never takes the keyboard (line click A).
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      if (event.target instanceof Element && event.target.closest(PIECE)) event.preventDefault()
    }
    // A line's click is its own: the row under it never selects. Native, on
    // the tree, so it runs before React's root listener sees the click.
    const onClick = (event: MouseEvent) => {
      const piece = event.target instanceof Element
        ? event.target.closest<HTMLElement>(PIECE)
        : null
      if (!piece) return
      event.stopPropagation()
      // On touch only the chevron toggles (Jimmy 10 Oct, 3A).
      if (s.lastPress === 'touch') return
      const owner = piece.dataset.owner
      setHot(null)
      if (owner) lineClick.current(owner)
    }
    const onContextMenu = () => setHot(null)
    const releaseScroll = () => {
      if (s.scrollTimer) clearTimeout(s.scrollTimer)
      s.scrollTimer = setTimeout(() => {
        s.scrollTimer = null
        tree.removeAttribute('data-scrolling')
      }, SCROLL_GUARD_MS)
    }
    const onScroll = () => {
      if (!tree.hasAttribute('data-scrolling')) setHot(null)
      tree.setAttribute('data-scrolling', '')
      releaseScroll()
    }
    // The browser moves :hover a moment after the scroll stops; keep the
    // guard on until then.
    const onScrollEnd = () => releaseScroll()

    // Any rail menu opening (right-click target, an open ⋯) clears the line,
    // whatever opened it (fix 2.1-7). Any rail menu closing hands the trail to
    // its row (Y6), so that row's tint fades over 100ms even when the pointer
    // crossed other rows on its way to the menu.
    // The handed-off trail is the menu's, not the pointer's: the pointer lands
    // on another row as the menu goes, and that must not cut this fade short.
    // It is dropped once the fade has run.
    const handTrail = (row: Element) => {
      if (!row.isConnected) return
      if (row === s.trail) s.trail = null
      row.setAttribute('data-trail', '')
      view?.setTimeout(() => {
        if (row !== s.trail) row.removeAttribute('data-trail')
      }, MENU_TRAIL_MS)
    }
    const observer = view?.MutationObserver
      ? new view.MutationObserver((records) => {
        let opened = false
        for (const record of records) {
          if (!(record.target instanceof Element) || !record.attributeName) continue
          if (record.target.hasAttribute(record.attributeName)) {
            opened = true
            continue
          }
          const row = record.target.closest(ROW)
          if (row) handTrail(row)
        }
        if (opened) setHot(null)
      })
      : null
    observer?.observe(tree, {
      attributeFilter: ['data-menu-target', 'data-popup-open'],
      attributes: true,
      subtree: true,
    })

    tree.addEventListener('mouseover', onMouseOver)
    tree.addEventListener('mouseleave', onMouseLeave)
    tree.addEventListener('pointerdown', onPointerDown)
    tree.addEventListener('pointermove', onPointerMove)
    tree.addEventListener('mousedown', onMouseDown)
    tree.addEventListener('click', onClick)
    tree.addEventListener('contextmenu', onContextMenu, true)
    tree.addEventListener('scroll', onScroll, { passive: true })
    tree.addEventListener('scrollend', onScrollEnd)
    return () => {
      observer?.disconnect()
      tree.removeEventListener('mouseover', onMouseOver)
      tree.removeEventListener('mouseleave', onMouseLeave)
      tree.removeEventListener('pointerdown', onPointerDown)
      tree.removeEventListener('pointermove', onPointerMove)
      tree.removeEventListener('mousedown', onMouseDown)
      tree.removeEventListener('click', onClick)
      tree.removeEventListener('contextmenu', onContextMenu, true)
      tree.removeEventListener('scroll', onScroll)
      tree.removeEventListener('scrollend', onScrollEnd)
      if (s.scrollTimer) clearTimeout(s.scrollTimer)
      if (s.snapFrame !== null) view?.cancelAnimationFrame(s.snapFrame)
      hotRef.current = null
    }
  }, [treeRef])

  // After every commit: forget rows that left, clear a line whose owner closed
  // or left (collapse), and put the hot flags back on pieces that remounted.
  useLayoutEffect(() => {
    const tree = treeRef.current
    const s = state.current
    if (!tree) return
    if (s.trail && !s.trail.isConnected) s.trail = null
    if (s.current && !s.current.isConnected) s.current = null
    const owner = s.hotOwner
    if (!owner) return
    const ownerRow = rowFor(tree, owner)
    if (!ownerRow || ownerRow.getAttribute('aria-expanded') !== 'true') {
      hotRef.current?.(null)
      return
    }
    ownerRow.setAttribute('data-hot-parent', '')
    tree.querySelectorAll<HTMLElement>(PIECE).forEach((piece) => {
      if (piece.dataset.owner === owner && !piece.hasAttribute('data-hot')) {
        piece.setAttribute('data-hot', 'true')
      }
    })
  })

  // A selection change snaps: no fill fades for two frames.
  const selectedPath = useMemo(
    () => rows.find((row) => row.selected)?.occurrence.occurrencePath ?? null,
    [rows],
  )
  const seenSelection = useRef<string | null | undefined>(undefined)
  useLayoutEffect(() => {
    const tree = treeRef.current
    const previous = seenSelection.current
    seenSelection.current = selectedPath
    if (!tree || previous === undefined || previous === selectedPath) return
    const view = tree.ownerDocument.defaultView
    if (!view) return
    const s = state.current
    tree.setAttribute('data-snap', '')
    if (s.snapFrame !== null) view.cancelAnimationFrame(s.snapFrame)
    s.snapFrame = view.requestAnimationFrame(() => {
      s.snapFrame = view.requestAnimationFrame(() => {
        s.snapFrame = null
        tree.removeAttribute('data-snap')
      })
    })
  }, [selectedPath, treeRef])
}
