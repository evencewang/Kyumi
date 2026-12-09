import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

import { KyumiIcon } from '@/design-system'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast, UNDO_TOAST_MS } from '@/features/cad-viewer-toasts'

import { masterNodeTreeCardKey } from '../../lib/canvas-cards'
import { CHILD_ORDER_TOAST_ID } from '../../lib/child-order'
import { listNodeKey } from '../../lib/layout'
import {
  childrenMenuRoom,
  placeChildrenMenu,
  placeChildrenMenuUnderCard,
  type ChildrenMenuPlacement,
  type ChildrenMenuSide,
  type PlaneBox,
} from '../lib/children-menu-place'
import { announceStageMenuOpen, isStageMenuOpener, onOtherStageMenuOpen } from '../lib/stage-menus'
import { useMenuRowReorder } from '../use-menu-row-reorder'
import type {
  MasterNodeTreeChildOrderView,
  MasterNodeTreeChildrenMenuAnchor,
} from '../browse-controller.types'
import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'
import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeCard,
  MasterNodeTreeListNode as MasterNodeTreeListNodeModel,
} from '../../types'

/**
 * The sorts the menu offers (01f-follow, round 3 look 1's sort), with the
 * shared "Custom order" first (01f-order, no divider).
 */
const SORTS = [
  ['custom', 'Custom order'],
  ['assembly', 'Assembly order'],
  ['name', 'Name A-Z'],
  ['number', 'Part number'],
  ['issues', 'Open issues first'],
] as const
type Sort = (typeof SORTS)[number][0]

/** What the filter shows, one at a time. */
const KINDS = [
  ['all', 'All children'],
  ['parts', 'Parts'],
  ['subs', 'Sub-assemblies'],
] as const
type Kind = (typeof KINDS)[number][0]

type Popup = 'sort' | 'filter' | null

/** One child as its row reads it. */
interface Row {
  key: string
  name: string
  kind: MasterNodeTreeCard['nodeKind'] | null
  partNumber: string | null
  revisionNumber: number | null
  openIssueCount: number
  shown: boolean
}

/** The six-dot hint on a row an editor can drag (01f-order), 14 px. */
function GripGlyph() {
  return (
    <svg aria-hidden="true" className="k-icon k-mnt-browse-list__grip" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      {[3.5, 8, 12.5].flatMap((cy) => [6, 10].map((cx) => (
        <circle cx={cx} cy={cy} key={`${cx}-${cy}`} r="1.2" />
      )))}
    </svg>
  )
}

/** Glyphs the house set does not draw, in the icon's own 16 px frame. */
function MenuGlyph({ name }: { name: 'sort' | 'issue' | 'dash' }) {
  const path = {
    sort: 'M4.6 1.8 1.6 5h2.2v9.2h1.6V5h2.2zM11.4 14.2l3-3.2h-2.2V1.8h-1.6V11H8.4z',
    issue: 'M8 1.2a6.8 6.8 0 1 0 0 13.6A6.8 6.8 0 0 0 8 1.2m-.8 3.2h1.6v4.8H7.2zm0 6h1.6V12H7.2z',
    dash: 'M3.5 7.2h9v1.6h-9z',
  }[name]
  return (
    <svg aria-hidden="true" className="k-icon" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path d={path} />
    </svg>
  )
}

/** The house checkbox, in its three states. */
function Checkbox({ state }: { state: boolean | 'mixed' }) {
  return (
    <span className="k-checkbox" data-checked={state ? true : undefined}>
      {state ? (
        <span className="k-checkbox__indicator">
          {state === 'mixed' ? <MenuGlyph name="dash" /> : <KyumiIcon name="check" />}
        </span>
      ) : null}
    </span>
  )
}

/** The name with the first match of the search marked. */
function highlighted(name: string, query: string): ReactNode {
  if (!query) return name
  const at = name.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return name
  return (
    <>
      {name.slice(0, at)}
      <mark>{name.slice(at, at + query.length)}</mark>
      {name.slice(at + query.length)}
    </>
  )
}

export interface MasterNodeTreeChildrenMenuProps {
  /** The menu's element id: its list node's button names it in `aria-controls`. */
  id: string
  /** Every card the canvas can draw, found by canvas key. */
  allCards: readonly MasterNodeTreeCard[]
  /** Opened by "Arrange child nodes" (01g): it hangs under the parent's card even beside a list node. */
  anchorToCard?: boolean
  /** The open parent's menu data (its list node's, where one is drawn). */
  node: MasterNodeTreeListNodeModel
  /** The camera the stage draws with: the menu sits beside the cards on screen. */
  camera: MasterNodeTreeCameraTarget
  /** The parent's shared child order (01f-order); absent, assembly order is the only order. */
  childOrder?: MasterNodeTreeChildOrderView
  /** The parent's drawn child cards on the camera plane, by canvas key. */
  childBoxes: Readonly<Record<string, PlaneBox>>
  /** Where the parent's list node sits on the camera plane, and its size; null where none is drawn. */
  listNode: PlaneBox | null
  /** The parent's own card on the camera plane: a menu opened with no list node hangs under it. */
  parentCard: PlaneBox
  /** The open issues on a child's place under this parent. */
  openIssueCountFor: (parentPartId: string, childKey: string) => number
  /** The revision a child's card shows (or would show), as "Rev N". */
  revisionNumberFor: (card: MasterNodeTreeCard) => number | null
  /** A tick; `anchor` names what the menu hangs from, which the tick holds still. */
  onChooseVisibleChild: (
    parentPartId: string,
    childPartId: string,
    selected: boolean,
    anchor: MasterNodeTreeChildrenMenuAnchor,
  ) => void
  /** The "All" box: the visible rows ticked or unticked as one change. */
  onChooseVisibleChildren: (
    parentPartId: string,
    childPartIds: readonly string[],
    selected: boolean,
    anchor: MasterNodeTreeChildrenMenuAnchor,
  ) => void
  onClose: (parentPartId: string) => void
  /**
   * A project editor's new order for the children (01f-order): child keys
   * first to last, or null for assembly order; answers its Undo. Absent for
   * a reader: no drag, no grip, no reset.
   */
  onArrangeChildren?: (
    parentPartId: string,
    childKeys: readonly string[] | null,
    anchor: MasterNodeTreeChildrenMenuAnchor,
  ) => (() => void) | null
}

/**
 * The "On the stage" menu of one open list node (01f-follow, round 3 look 2
 * with look 1's sort). It is drawn by the Stage on the camera plane beside
 * the parent's cards rather than inside the list node, so it keeps its own
 * life while the list node it belongs to re-renders. Its sort, filter and
 * search belong to this opening: closing unmounts it and they are gone.
 */
export function MasterNodeTreeChildrenMenu({
  allCards,
  anchorToCard = false,
  camera,
  childBoxes,
  childOrder,
  id,
  node,
  listNode,
  parentCard,
  openIssueCountFor,
  revisionNumberFor,
  onArrangeChildren,
  onChooseVisibleChild,
  onChooseVisibleChildren,
  onClose,
}: MasterNodeTreeChildrenMenuProps) {
  const key = listNodeKey(node.parentPartId)
  // The menu opens in the parent's shared order when it has one, else in
  // assembly order (01f-order).
  const [sort, setSort] = useState<Sort>(
    () => (childOrder?.hasCustomOrder(node.parentPartId) ? 'custom' : 'assembly'),
  )
  const [kind, setKind] = useState<Kind>('all')
  const [issuesOnly, setIssuesOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [popup, setPopup] = useState<Popup>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  // What the menu hangs from is fixed for as long as it stays open
  // (01f-follow right-click): opened from a list node, beside the cards;
  // opened for a parent with no list node (01g's "Arrange child nodes"),
  // under the parent's card, where a "+1 more" list node an untick brings
  // does not move it.
  const [anchor] = useState<MasterNodeTreeChildrenMenuAnchor>(
    () => (listNode && !anchorToCard ? 'list-node' : 'card'),
  )
  // A list node a tick takes off the stage leaves the menu where it was: its
  // last box is kept, relative to the parent's card, which the tick then
  // holds still on screen.
  const [lastListNodeFromCard, setLastListNodeFromCard] = useState<PlaneBox | null>(null)
  const listNodeFromCard = listNode ? {
    ...listNode,
    x: listNode.x - parentCard.x,
    y: listNode.y - parentCard.y,
  } : null
  if (listNodeFromCard && !samePlaneBox(listNodeFromCard, lastListNodeFromCard)) {
    setLastListNodeFromCard(listNodeFromCard)
  }
  const besideBox: PlaneBox | null = listNode ?? (lastListNodeFromCard ? {
    ...lastListNodeFromCard,
    x: parentCard.x + lastListNodeFromCard.x,
    y: parentCard.y + lastListNodeFromCard.y,
  } : null)

  const cardByKey = new Map(allCards.map((card) => [masterNodeTreeCardKey(card), card]))
  const shown = new Set(node.selectedPartIds)
  // Every child in the parent's shared order (assembly order where it has
  // none, 01f-order). A tick never reorders them: the rows keep the chosen
  // sort whatever is on the stage (01f-follow).
  const rows: Row[] = node.childPartIds.map((childKey) => {
    const card = cardByKey.get(childKey)
    return {
      key: childKey,
      name: card?.definition.name ?? 'Unknown child',
      kind: card?.nodeKind ?? null,
      partNumber: card?.definition.partNumber ?? null,
      revisionNumber: card ? revisionNumberFor(card) : null,
      openIssueCount: openIssueCountFor(node.parentPartId, childKey),
      shown: shown.has(childKey),
    }
  })
  const needle = query.trim().toLowerCase()
  // Array sorts are stable: ties keep the shared order.
  const sorted = (list: Row[]): Row[] => {
    if (sort === 'assembly' && childOrder) {
      list.sort((a, b) => (
        childOrder.assemblyRank(node.parentPartId, a.key) - childOrder.assemblyRank(node.parentPartId, b.key)
      ))
    }
    if (sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name))
    if (sort === 'number') {
      list.sort((a, b) => (a.partNumber ?? '￿').localeCompare(b.partNumber ?? '￿'))
    }
    if (sort === 'issues') list.sort((a, b) => b.openIssueCount - a.openIssueCount)
    return list
  }
  const visible = sorted(rows
    .filter((row) => kind === 'all'
      || (kind === 'parts' ? row.kind === 'part' : row.kind === 'component'))
    .filter((row) => !issuesOnly || row.openIssueCount > 0)
    .filter((row) => !needle || row.name.toLowerCase().includes(needle)))
  const visibleShown = visible.filter((row) => row.shown).length
  const allState: boolean | 'mixed' = visible.length > 0 && visibleShown === visible.length
    ? true
    : visibleShown === 0 ? false : 'mixed'
  const filterLabel = [
    kind === 'all' ? null : KINDS.find(([value]) => value === kind)![1],
    issuesOnly ? 'Has issues' : null,
  ].filter(Boolean).join(', ')

  // Beside the cards (01f-follow): the stage and the menu's own size are read
  // after every render, before the browser paints, and the menu is placed
  // there and then, so it is beside the cards on the frame it attaches and
  // follows the camera, the cards and its own rows as they change. The side
  // is chosen at the first placement and kept while the menu is open; a
  // closed menu is unmounted, so reopening chooses again.
  const rootRef = useRef<HTMLDivElement | null>(null)
  const sideRef = useRef<ChildrenMenuSide | null>(null)
  const placementRef = useRef<ChildrenMenuPlacement | null>(null)

  // Arranging (01f-order): a project editor drags a row, in any sort and
  // with a filter or search on. The drop makes the list as it reads in this
  // sort, filter and search set aside, the parent's shared order, with the
  // row moved: it lands right before the visible row below the gap, or
  // right after the last visible row; hidden rows keep their places. The
  // menu then reads in Custom order. A reset goes back to assembly order.
  // Each says so in the house undo toast, whose Undo restores the order and
  // the sort the menu was in. Ticks are never touched (4A).
  const rowsRef = useRef<HTMLDivElement | null>(null)
  const arrange = onArrangeChildren
  const hasCustomOrder = childOrder?.hasCustomOrder(node.parentPartId) ?? false
  const toastOrder = (label: string, undo: () => void, sortBefore: Sort) => {
    toast.success(label, {
      id: CHILD_ORDER_TOAST_ID,
      action: { label: 'Undo', onClick: () => {
        undo()
        setSort(sortBefore)
      } },
      duration: UNDO_TOAST_MS,
    })
  }
  // The rows as they read when the press began: the drop is resolved against
  // them, so a read of the order that lands mid-drag cannot misplace it.
  const pressedRef = useRef<{ visible: string[]; all: string[]; sort: Sort } | null>(null)
  const notePress = () => {
    pressedRef.current = {
      visible: visible.map((row) => row.key),
      all: sorted([...rows]).map((row) => row.key),
      sort,
    }
  }
  const dropRow = (childKey: string, gapIndex: number) => {
    const pressed = pressedRef.current
    pressedRef.current = null
    if (!arrange || !pressed) return
    const from = pressed.visible.indexOf(childKey)
    if (from < 0 || gapIndex === from) return
    const others = pressed.visible.filter((key) => key !== childKey)
    const rest = pressed.all.filter((key) => key !== childKey)
    const below = others[gapIndex]
    const at = below !== undefined ? rest.indexOf(below) : rest.indexOf(others.at(-1)!) + 1
    rest.splice(at, 0, childKey)
    const sortBefore = pressed.sort
    const undo = arrange(node.parentPartId, rest, anchor)
    setSort('custom')
    if (undo) toastOrder('Order changed', undo, sortBefore)
  }
  const resetOrder = () => {
    if (!arrange) return
    const sortBefore = sort
    const undo = arrange(node.parentPartId, null, anchor)
    if (!undo) return
    if (sort === 'custom') setSort('assembly')
    toastOrder('Order reset', undo, sortBefore)
  }
  const { drag, onRowPointerDown } = useMenuRowReorder({
    enabled: Boolean(arrange),
    frameRef: rootRef,
    rowsRef,
    visibleCount: visible.length,
    onPress: notePress,
    onDrop: dropRow,
  })
  const dragged = drag ? visible.find((row) => row.key === drag.key) ?? null : null
  useLayoutEffect(() => {
    const menu = rootRef.current
    if (!menu) return
    const stageBox = menu.closest('.k-mnt-stage')?.getBoundingClientRect()
    // The menu never outgrows a short stage: its height is capped to the
    // room the stage leaves, before it is measured, and its rows scroll.
    const room = stageBox ? childrenMenuRoom(stageBox.height) : null
    if (room === null) menu.style.removeProperty('--k-mnt-children-menu-room')
    else menu.style.setProperty('--k-mnt-children-menu-room', `${room}px`)
    const menuBox = menu.getBoundingClientRect()
    // The layout size, which no transform touches; a box read is the
    // fallback where there is no layout (the menu counters the zoom, so
    // they agree).
    const menuSize = {
      width: menu.offsetWidth || menuBox.width,
      height: menu.offsetHeight || menuBox.height,
    }
    const stageSize = stageBox ? { width: stageBox.width, height: stageBox.height } : null
    // The camera controls, on the stage's screen: the menu never sits under them.
    const controlsBox = stageBox
      ? menu.closest('.k-mnt-stage')?.querySelector('.mnt-browse-camera-controls')?.getBoundingClientRect()
      : undefined
    const controls = stageBox && controlsBox && controlsBox.width > 0 && controlsBox.height > 0 ? {
      x: controlsBox.left - stageBox.left,
      y: controlsBox.top - stageBox.top,
      width: controlsBox.width,
      height: controlsBox.height,
    } : null
    if (anchor === 'card' || !besideBox) {
      // Under the parent's card, like the revision list (7A).
      const placement = placeChildrenMenuUnderCard({
        camera,
        card: parentCard,
        controls,
        menu: menuSize,
        placement: placementRef.current,
        stage: stageSize,
      })
      placementRef.current = placement.placement
      menu.style.left = `${placement.left}px`
      menu.style.top = `${placement.top}px`
      menu.dataset.placement = placement.placement
      delete menu.dataset.side
      return
    }
    const placement = placeChildrenMenu({
      boxes: [besideBox, ...Object.values(childBoxes)],
      camera,
      controls,
      menu: menuSize,
      side: sideRef.current,
      stage: stageSize,
    })
    sideRef.current = placement.side
    menu.style.left = `${placement.left}px`
    menu.style.top = `${placement.top}px`
    menu.dataset.side = placement.side
  })

  // A row under the pointer (01f-follow, ref 2): a child on the stage glows
  // its card as a rail row does (G2A); a hidden child shows where its card
  // would appear. The glow is written straight onto the card, as the rail's
  // mirrored hover is, so it never re-renders the stage.
  // A row the filter or search has just taken away is no longer under the pointer.
  // A drag is not a hover: nothing glows and no marker shows while a row is lifted.
  const hoverKey = hovered !== null && !dragged && visible.some((row) => row.key === hovered)
    ? hovered
    : null
  const hoveredShown = hoverKey !== null && shown.has(hoverKey)
  useEffect(() => {
    if (!hoverKey || !hoveredShown) return undefined
    const card = rootRef.current?.closest('.k-mnt-stage')?.querySelector(
      `.k-mnt-browse-card[data-part-id="${CSS.escape(hoverKey)}"]`,
    )
    if (!card) return undefined
    card.setAttribute('data-menu-hover', 'true')
    return () => card.removeAttribute('data-menu-hover')
  }, [hoverKey, hoveredShown])
  const marker = hoverKey !== null && !hoveredShown
    ? goesHere(node.childPartIds, hoverKey, childBoxes, listNode ?? besideBox)
    : null
  const markerName = marker ? rows.find((row) => row.key === hoverKey)?.name : null

  // An outside press closes the menu and is swallowed whole (owner, 11 Sep
  // 2026): the press never reaches React's root, so no pan and no card drag
  // begins, and the click that follows it is swallowed too, so nothing
  // beneath the pointer is selected and the stage does not clear the
  // selection. The menu and its own list node are inside; the list node's
  // button closes the menu itself. The toasts are inside too, so the order's
  // Undo, pressed with the menu open, runs (01f-order). The click listener
  // is armed by that press and outlives the close it causes; it clears
  // itself when it fires, and on unmount.
  const swallowClickRef = useRef<((event: MouseEvent) => void) | null>(null)
  const onCloseRef = useRef(onClose)
  const popupRef = useRef<Popup>(popup)
  useEffect(() => {
    onCloseRef.current = onClose
    popupRef.current = popup
  }, [onClose, popup])
  useEffect(() => () => {
    if (!swallowClickRef.current) return
    document.removeEventListener('click', swallowClickRef.current, true)
    swallowClickRef.current = null
  }, [])
  useEffect(() => {
    const inside = (target: EventTarget | null) => {
      if (!(target instanceof Node)) return false
      if (rootRef.current?.contains(target)) return true
      const element = target instanceof Element ? target : target.parentElement
      if (element?.closest('[data-sonner-toaster]')) return true
      return element?.closest('.k-mnt-browse-list')?.getAttribute('data-part-id') === key
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (inside(event.target)) return
      // Only a left press closes and is swallowed (01g): a right press opens
      // its own menu, which closes this one (one menu at a time), and must
      // reach the stage to do so.
      if (event.button !== 0) return
      // A press on another menu's opener (a card's rev tag, another list
      // node) closes this menu and still reaches its control, so the next
      // menu opens in the same click (01f-follow, 7A).
      if (isStageMenuOpener(event.target)) {
        onCloseRef.current(node.parentPartId)
        return
      }
      event.stopPropagation()
      const swallow = (clickEvent: MouseEvent) => {
        clickEvent.stopPropagation()
        document.removeEventListener('click', swallow, true)
        swallowClickRef.current = null
      }
      swallowClickRef.current = swallow
      document.addEventListener('click', swallow, true)
      onCloseRef.current(node.parentPartId)
    }
    // Escape closes an open list (sort, filter) first, then the menu, where
    // the hand is not in a field (the search field keeps its Escape); it arms
    // nothing, since no press has to be swallowed. Every Escape it handles is
    // marked handled, so nothing behind the menu (the side card) closes too.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target
      if (target instanceof HTMLElement && (
        target.isContentEditable
        || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
      )) return
      event.preventDefault()
      if (popupRef.current !== null) {
        setPopup(null)
        return
      }
      onCloseRef.current(node.parentPartId)
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [key, node.parentPartId])

  // One menu at a time (01f-follow, 7A): this menu opening closes any other
  // stage menu (a card's revision list), and another one opening closes it.
  useEffect(() => {
    const owner = {}
    const stopListening = onOtherStageMenuOpen(owner, () => onCloseRef.current(node.parentPartId))
    announceStageMenuOpen(owner)
    return stopListening
  }, [node.parentPartId])

  // A menu that closes with the focus inside it (Escape, the toggle) hands
  // the focus back to its own list node's button. The cleanup runs while the
  // menu is still in the document, so the focus can still be read there.
  useLayoutEffect(() => {
    const menu = rootRef.current
    return () => {
      if (!menu?.contains(document.activeElement)) return
      menu.closest('.k-mnt-stage')
        ?.querySelector<HTMLElement>(
          `.k-mnt-browse-list[data-part-id="${CSS.escape(key)}"] .k-mnt-list-node`,
        )
        ?.focus()
    }
  }, [key])

  // A row reads: the editor's grip hint (on hover), the checkbox, the kind
  // glyph, the name, then its open issues, number and revision.
  const rowContent = (row: Row) => (
    <>
      {arrange ? <GripGlyph /> : null}
      <Checkbox state={row.shown} />
      {row.kind ? (
        <MasterNodeTreeKindGlyph className="k-mnt-browse-list__glyph" kind={row.kind} />
      ) : null}
      <span className="k-mnt-browse-list__name">{highlighted(row.name, needle)}</span>
      <span className="k-mnt-browse-list__meta">
        {row.openIssueCount > 0 ? (
          <span
            aria-label={`${row.openIssueCount} open ${row.openIssueCount === 1 ? 'issue' : 'issues'}`}
            className="k-mnt-browse-list__issues"
            role="img"
          >
            <MenuGlyph name="issue" />
            {row.openIssueCount}
          </span>
        ) : null}
        {row.partNumber ? (
          <span className="k-mnt-browse-list__number">{row.partNumber}</span>
        ) : null}
        {row.revisionNumber !== null ? (
          <span className="k-mnt-browse-list__rev">{`Rev ${row.revisionNumber}`}</span>
        ) : null}
      </span>
    </>
  )
  // While a row is lifted it leaves the list, and the others part to open a
  // full row gap where it will land.
  const listedRows: ReactNode[] = (dragged ? visible.filter((row) => row !== dragged) : visible)
    .map((row) => (
      <button
        aria-checked={row.shown}
        className="k-menu__item"
        data-row-key={row.key}
        key={row.key}
        onClick={() => onChooseVisibleChild(node.parentPartId, row.key, !row.shown, anchor)}
        onPointerDown={(event) => onRowPointerDown(event, row.key)}
        onPointerEnter={() => setHovered(row.key)}
        onPointerLeave={() => setHovered((current) => (current === row.key ? null : current))}
        role="checkbox"
        type="button"
      >
        {rowContent(row)}
      </button>
    ))
  if (dragged && drag) {
    listedRows.splice(drag.gapIndex, 0, (
      <div
        aria-hidden="true"
        className="k-mnt-browse-list__gap"
        data-testid="children-menu-gap"
        key="gap"
        style={{ height: drag.rowHeight }}
      />
    ))
  }

  const markerStyle: CSSProperties | null = marker ? {
    left: marker.x,
    top: marker.y,
    width: marker.width,
  } : null

  return (
    <>
      {/* A dialog, not a menu: it holds a search field and buttons. Its rows
          are checkboxes in a group; the sort and filter lists are menus. */}
      <div
        aria-label="On the stage"
        className="k-menu k-mnt-v1-9 k-mnt-nested-overlay k-mnt-browse-list__menu"
        data-anchor={anchor}
        data-arrange={arrange ? true : undefined}
        data-dragging={dragged ? true : undefined}
        data-parent-part-id={node.parentPartId}
        id={id}
        onPointerDown={(event) => {
          // A press in the menu outside an open list closes that list.
          if (popup && event.target instanceof Element
            && !event.target.closest('.k-mnt-browse-list__pop, [data-pop-toggle]')) setPopup(null)
        }}
        ref={rootRef}
        role="dialog"
        tabIndex={-1}
      >
        {/* The head names what the list is for and holds the sort; it is not
            a menu item and takes no hover. */}
        <div className="k-mnt-browse-list__head">
          <span className="k-mnt-browse-list__title">On the stage</span>
          {/* Each list hangs from its own button: the anchor holds both. */}
          <span className="k-mnt-browse-list__anchor k-mnt-browse-list__anchor--sort">
            <button
              aria-expanded={popup === 'sort'}
              aria-haspopup="menu"
              className="k-mnt-browse-list__select"
              data-pop-toggle
              onClick={() => setPopup(popup === 'sort' ? null : 'sort')}
              type="button"
            >
              <MenuGlyph name="sort" />
              {SORTS.find(([value]) => value === sort)![1]}
              <KyumiIcon className="k-mnt-browse-list__select-chevron" name="chevron" />
            </button>
            {popup === 'sort' ? (
              <div aria-label="Sort by" className="k-mnt-browse-list__pop" data-pop="sort" role="menu">
                <div className="k-mnt-browse-list__pop-head">Sort by</div>
                {SORTS.map(([value, label]) => (
                  <button
                    aria-checked={sort === value}
                    className="k-mnt-browse-list__pop-item"
                    data-on={sort === value ? true : undefined}
                    key={value}
                    onClick={() => {
                      setSort(value)
                      setPopup(null)
                    }}
                    role="menuitemradio"
                    type="button"
                  >
                    {label}
                    {sort === value ? <KyumiIcon className="k-mnt-browse-list__pop-tick" name="check" /> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </span>
        </div>
        <label className="k-field-frame k-mnt-browse-list__search">
          <KyumiIcon name="search" />
          <input
            aria-label="Search children"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Escape in the field clears the text, or with none hands the
              // focus back to the menu; either way nothing behind it closes.
              if (event.key !== 'Escape') return
              event.preventDefault()
              if (query) setQuery('')
              else rootRef.current?.focus()
            }}
            placeholder="Search children"
            type="text"
            value={query}
          />
        </label>
        <div className="k-mnt-browse-list__tools">
          <button
            aria-checked={allState === 'mixed' ? 'mixed' : allState}
            aria-label="All"
            className="k-mnt-browse-list__tool k-mnt-browse-list__all"
            disabled={visible.length === 0}
            onClick={() => onChooseVisibleChildren(
              node.parentPartId,
              visible.map((row) => row.key),
              allState !== true,
              anchor,
            )}
            role="checkbox"
            type="button"
          >
            <Checkbox state={allState} />
            All
          </button>
          <span className="k-mnt-browse-list__anchor">
            {/* It takes the pressed fill while a filter is set; the state is
                read from its name, so it carries no pressed role. */}
            <button
              aria-expanded={popup === 'filter'}
              aria-haspopup="menu"
              className="k-mnt-browse-list__tool k-mnt-browse-list__filter"
              data-pop-toggle
              data-pressed={filterLabel !== '' ? true : undefined}
              onClick={() => setPopup(popup === 'filter' ? null : 'filter')}
              type="button"
            >
              <KyumiIcon name="filter" />
              {filterLabel || 'Filter'}
            </button>
            {popup === 'filter' ? (
              <div aria-label="Filter" className="k-mnt-browse-list__pop" data-pop="filter" role="menu">
                <div className="k-mnt-browse-list__pop-head">Show</div>
                {KINDS.map(([value, label]) => (
                  <button
                    aria-checked={kind === value}
                    className="k-mnt-browse-list__pop-item"
                    data-on={kind === value ? true : undefined}
                    key={value}
                    onClick={() => {
                      setKind(value)
                      setPopup(null)
                    }}
                    role="menuitemradio"
                    type="button"
                  >
                    {value === 'parts' ? <MasterNodeTreeKindGlyph kind="part" /> : null}
                    {value === 'subs' ? <MasterNodeTreeKindGlyph kind="component" /> : null}
                    {label}
                    {kind === value ? <KyumiIcon className="k-mnt-browse-list__pop-tick" name="check" /> : null}
                  </button>
                ))}
                <div className="k-mnt-browse-list__pop-separator" role="separator" />
                <button
                  aria-checked={issuesOnly}
                  className="k-mnt-browse-list__pop-item"
                  data-on={issuesOnly ? true : undefined}
                  onClick={() => {
                    setIssuesOnly(!issuesOnly)
                    setPopup(null)
                  }}
                  role="menuitemcheckbox"
                  type="button"
                >
                  <MenuGlyph name="issue" />
                  Has open issues
                  {issuesOnly ? <KyumiIcon className="k-mnt-browse-list__pop-tick" name="check" /> : null}
                </button>
              </div>
            ) : null}
          </span>
        </div>
        <div aria-label="Children" className="k-mnt-browse-list__rows" ref={rowsRef} role="group">
          {visible.length > 0 ? listedRows : (
            <div className="k-mnt-browse-list__empty">No children match</div>
          )}
        </div>
        {/* The lifted row rides over the list, from under the pointer; it
            belongs to the menu so its shadow is not cut by the list. */}
        {dragged && drag ? (
          <div
            aria-hidden="true"
            className="k-menu__item k-mnt-browse-list__lift"
            style={{ top: drag.liftTop }}
          >
            {rowContent(dragged)}
          </div>
        ) : null}
        {/* The foot counts the children on the stage, whatever the filter or
            search shows; an editor's reset sits at its left (6A). */}
        <div className="k-mnt-browse-list__foot">
          {arrange && hasCustomOrder ? (
            <button className="k-mnt-browse-list__reset" onClick={resetOrder} type="button">
              Reset to assembly order
            </button>
          ) : null}
          <span className="k-mnt-browse-list__count">
            {`Showing ${node.selectedPartIds.length} of ${node.childPartIds.length}`}
          </span>
        </div>

      </div>
      {markerStyle && markerName ? (
        <div aria-hidden="true" className="k-mnt-browse-list__goes-here" style={markerStyle}>
          <span className="k-mnt-browse-list__goes-here-label">{`${markerName} goes here`}</span>
        </div>
      ) : null}
    </>
  )
}

function samePlaneBox(a: PlaneBox, b: PlaneBox | null): boolean {
  return b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

/**
 * Where a hidden child's card would appear (01f-follow, ref 2), on the camera
 * plane: the line sits above the next drawn sibling in assembly order, half
 * way into the gap above it, or just above the list node when none follows.
 */
function goesHere(
  childKeys: readonly string[],
  hidden: string,
  boxes: Readonly<Record<string, PlaneBox>>,
  listNode: PlaneBox | null,
): { x: number; y: number; width: number } | null {
  const index = childKeys.indexOf(hidden)
  if (index < 0) return null
  const next = childKeys.slice(index + 1).map((childKey) => boxes[childKey]).find(Boolean)
  const before = childKeys.slice(0, index).map((childKey) => boxes[childKey]).filter(Boolean).at(-1)
  // With no list node and no sibling after it, the line sits just under the
  // last drawn sibling.
  if (!next && !listNode) {
    return before ? { x: before.x, y: before.y + before.height + 8, width: before.width } : null
  }
  const target = (next ?? listNode)!
  const y = before && before.y + before.height < target.y
    ? (before.y + before.height + target.y) / 2
    : target.y - 8
  return { x: target.x, y, width: listNode?.width ?? target.width }
}
