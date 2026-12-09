import type { RefObject } from 'react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { KyumiMntTooltipContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiTooltip, KyumiTooltipTrigger } from '@/components/ui/kyumi-overlays'

import { onOtherStageMenuOpen } from '../lib/stage-menus'
import type { MasterNodeTreeRailRow } from '../types'

/** Y18: how long a clipped row is held before its full name shows. */
export const RAIL_NAME_TIP_DELAY_MS = 500
/** The tooltip's gap to the right of the rail. */
const TIP_GAP = 8

const ROW = '.mnt-browse-rail-row'

interface ShownTip {
  name: string
  detail: string
  /** The rail's right edge and the row's band, in viewport pixels. */
  left: number
  top: number
  height: number
}

/** Measured every time, never cached: a name is clipped when it overflows its box. */
function clipped(element: Element | null): boolean {
  return element instanceof HTMLElement && element.scrollWidth > element.clientWidth
}

function focusVisible(element: Element): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return true
  }
}

export interface MasterNodeTreeRailNameTipProps {
  /** The rail (or the drawer's panel): the tooltip sits 8px right of it. */
  panelRef: RefObject<HTMLElement | null>
  rows: readonly MasterNodeTreeRailRow[]
  treeRef: RefObject<HTMLElement | null>
}

/**
 * Y18: a rail row whose name or part number is clipped shows them in full,
 * 8px right of the rail and centred on the row, after 500ms under the pointer
 * or with keyboard focus. The rail itself never renders for it: the listeners
 * here read the DOM, and only this component holds the shown state. Scrolling,
 * leaving the tree, blur and any menu opening hide it; Escape closes it first
 * of every layer, and only while it shows.
 */
export function MasterNodeTreeRailNameTip({ panelRef, rows, treeRef }: MasterNodeTreeRailNameTipProps) {
  const tipId = useId()
  const anchorId = `${tipId}-anchor`
  const [tip, setTip] = useState<ShownTip | null>(null)
  const byPath = useRef(new Map<string, MasterNodeTreeRailRow>())
  useLayoutEffect(() => {
    byPath.current = new Map(rows.map((row) => [row.occurrence.occurrencePath, row]))
  }, [rows])

  // The row the tooltip is for (pending or shown), and the row under the pointer.
  const target = useRef<HTMLElement | null>(null)
  const hovered = useRef<HTMLElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [control] = useState(() => {
    const hide = () => {
      if (timer.current !== null) clearTimeout(timer.current)
      timer.current = null
      target.current?.removeAttribute('aria-describedby')
      target.current = null
      setTip(null)
    }
    const schedule = (row: HTMLElement) => {
      hide()
      target.current = row
      timer.current = setTimeout(() => {
        timer.current = null
        const doc = row.ownerDocument
        // Measured when it would show, never in the pointer's own event: a
        // layout there would flush the hover-out before its fade is set (Y4).
        const name = row.querySelector('.mnt-browse-rail-row__name')
        const number = row.querySelector('.mnt-browse-rail-row__number')
        if (!row.isConnected
          || (hovered.current !== row && doc.activeElement !== row)
          || doc.querySelector('[role="menu"]')
          || (!clipped(name) && !clipped(number))) {
          target.current = null
          return
        }
        const data = byPath.current.get(row.dataset.occurrencePath ?? '')
        const panel = panelRef.current
        if (!data || !panel) {
          target.current = null
          return
        }
        const rail = panel.getBoundingClientRect()
        const box = row.getBoundingClientRect()
        setTip({
          name: data.definition.name,
          detail: [
            data.definition.partNumber,
            data.revisionNumber != null ? `Rev ${data.revisionNumber}` : null,
          ].filter(Boolean).join(' · '),
          left: rail.right,
          top: box.top,
          height: box.height,
        })
      }, RAIL_NAME_TIP_DELAY_MS)
    }
    return { hide, schedule }
  })

  useEffect(() => {
    const tree = treeRef.current
    if (!tree) return undefined
    const { hide, schedule } = control
    const rowOf = (node: EventTarget | null) => (
      node instanceof Element ? node.closest<HTMLElement>(ROW) : null
    )
    const over = (event: MouseEvent) => {
      // Y18 on touch: a tap's compatibility mouseover is no hover, and no
      // leave would follow to take the tip down.
      if (tree.getAttribute('data-input') === 'touch') {
        hovered.current = null
        return
      }
      const row = rowOf(event.target)
      if (row === hovered.current) return
      hovered.current = row
      if (row) schedule(row)
      else if (target.current && target.current !== tree.ownerDocument.activeElement) hide()
    }
    const leave = () => {
      hovered.current = null
      hide()
    }
    const focusIn = (event: FocusEvent) => {
      const row = rowOf(event.target)
      if (row && event.target === row && focusVisible(row)) schedule(row)
    }
    const focusOut = (event: FocusEvent) => {
      if (event.target === target.current) hide()
    }
    tree.addEventListener('mouseover', over)
    tree.addEventListener('mouseleave', leave)
    tree.addEventListener('focusin', focusIn)
    tree.addEventListener('focusout', focusOut)
    // A press (a click, the ⋯) or a right-click is a menu or a pick: away.
    tree.addEventListener('pointerdown', hide)
    tree.addEventListener('contextmenu', hide)
    tree.addEventListener('scroll', hide, { passive: true })
    const stopMenus = onOtherStageMenuOpen(control, hide)
    return () => {
      tree.removeEventListener('mouseover', over)
      tree.removeEventListener('mouseleave', leave)
      tree.removeEventListener('focusin', focusIn)
      tree.removeEventListener('focusout', focusOut)
      tree.removeEventListener('pointerdown', hide)
      tree.removeEventListener('contextmenu', hide)
      tree.removeEventListener('scroll', hide)
      stopMenus()
      hide()
    }
  }, [control, treeRef])

  // The row names its tooltip while it shows.
  useEffect(() => {
    if (!tip) return undefined
    const row = target.current
    row?.setAttribute('aria-describedby', tipId)
    // Escape: the first layer, only while shown; a key another layer took is left alone.
    const view = row?.ownerDocument.defaultView ?? window
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      control.hide()
    }
    view.addEventListener('keydown', escape, true)
    return () => {
      view.removeEventListener('keydown', escape, true)
      row?.removeAttribute('aria-describedby')
    }
  }, [control, tip, tipId])

  if (!tip) return null
  return (
    <KyumiTooltip
      onOpenChange={(open) => {
        if (!open) control.hide()
      }}
      open
      triggerId={anchorId}
    >
      {createPortal(
        <KyumiTooltipTrigger
          aria-hidden="true"
          id={anchorId}
          render={(
            <span
              style={{
                height: tip.height,
                left: tip.left,
                pointerEvents: 'none',
                position: 'fixed',
                top: tip.top,
                width: 0,
              }}
            />
          )}
          tabIndex={-1}
        />,
        document.body,
      )}
      <KyumiMntTooltipContent
        // The app's tooltip look, without its arrow, on two lines. The full
        // name is the point, so the nested overlay's menu-width cap is lifted.
        className="block [&>:last-child]:hidden"
        id={tipId}
        role="tooltip"
        side="right"
        sideOffset={TIP_GAP}
        style={{ maxWidth: 'none' }}
      >
        {tip.name}
        {tip.detail ? (
          <span
            style={{
              color: 'var(--k-text-tertiary)',
              display: 'block',
              fontWeight: 'var(--k-weight-base)',
            }}
          >
            {tip.detail}
          </span>
        ) : null}
      </KyumiMntTooltipContent>
    </KyumiTooltip>
  )
}
