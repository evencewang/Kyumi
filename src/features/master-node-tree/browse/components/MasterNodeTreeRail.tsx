import type { ReactNode, RefObject } from 'react'
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'
import {
  masterNodeTreeShownActions,
  type MasterNodeTreeActionCapability,
  type MasterNodeTreeActionId,
} from '../../structure-actions'

import type {
  MasterNodeTreeRailRow as RailRowData,
  MasterNodeTreeScope,
  MasterNodeTreeSearchResult,
  MasterNodeTreeSubAssembly,
} from '../types'
import type {
  MasterNodeTreeProjectIntake,
  MasterNodeTreeRootRevisionControl,
} from '../../MasterNodeTreeBrowseSurface.types'
import { buildRailGuides } from '../lib/rail-guides'
import {
  railAnchors,
  railAnchorScrollTop,
  revealRailRow,
  setRailScroll,
  type RailAnchors,
} from '../lib/rail-reveal'
import { useRailPointer } from '../use-rail-pointer'
import { MasterNodeTreeRailProjectActions } from './MasterNodeTreeProjectIntake'
import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'
import { MasterNodeTreeRailNameTip } from './MasterNodeTreeRailNameTip'
import { MasterNodeTreeRailSearch } from './MasterNodeTreeRailSearch'
import {
  MasterNodeTreeRailRow,
  type MasterNodeTreeRailRowHandlers,
} from './MasterNodeTreeRailRow'
import { isContextMenuKey, menuAnchorFor, swallowContextMenuKeyEcho } from '../lib/stage-menus'

const NO_ACTIONS: readonly MasterNodeTreeActionCapability[] = []

/** M2: a branch the person opens grows when it adds this many rows or fewer. */
const GROW_CAP = 40
/** A growth that never started fires no transitionend; its flags go after this. */
const ENTER_CLEAR_MS = 400
const NO_ENTERING: ReadonlySet<string> = new Set()

interface RailGrowth {
  /** The rows and the swap the last decision saw. */
  keys: ReadonlySet<string>
  swap: string
  /**
   * The row the person opened by hand (chevron, ArrowRight on a closed row),
   * read by the next rows commit only, which grows only when it adds rows
   * under it: an open that added nothing never lends its intent to a later
   * pick (3a).
   */
  intent: string | null
  motion: 'on' | 'off'
  /** Rows still growing, rendered as `data-entering`. */
  entering: ReadonlySet<string>
  /** Counts the commits that started a growth (the 400ms clear keys on it). */
  grew: number
}

/**
 * M2 (design.md 1), decided for the commit and rendered: rows grow only when
 * the person opened the branch by hand and it adds 40 rows or fewer. Any other
 * commit that adds rows (menu Expand, stage, search, Show in rail, disclosure
 * sync, stored presentation) and every swap (scope, Rev, density, glyphs,
 * revisions) is instant and snaps a running growth, and so is an open by hand
 * whose rows arrive after another rows commit took its intent. A commit that
 * adds no rows leaves a running growth alone. The first commit is "off" (initial state).
 */
function nextRailGrowth(
  previous: RailGrowth,
  keys: ReadonlySet<string>,
  parents: ReadonlyMap<string, string | null>,
  swap: string,
  bulk = false,
): RailGrowth {
  const added = [...keys].filter((key) => !previous.keys.has(key))
  // This rows commit reads the intent and clears it, whatever it adds.
  const opened = previous.intent
  const underOpened = (path: string) => {
    for (let parent = parents.get(path); parent; parent = parents.get(parent)) {
      if (parent === opened) return true
    }
    return false
  }
  // `bulk`: the rows change by Collapse all, a swap like the others (Y15).
  if (previous.swap !== swap
    || bulk
    || (added.length > 0 && (
      opened === null
      || added.length > GROW_CAP
      // The open landed when rows arrive under the opened row; a reused
      // part opens its other places in the same commit, and they grow too.
      || !added.some(underOpened)
    ))) {
    return { ...previous, keys, swap, intent: null, motion: 'off', entering: NO_ENTERING }
  }
  const still = [...previous.entering].filter((key) => keys.has(key))
  const entering = added.length === 0 && still.length === previous.entering.size
    ? previous.entering
    : still.length + added.length === 0
      ? NO_ENTERING
      : new Set([...still, ...added])
  return {
    ...previous,
    keys,
    swap,
    intent: null,
    motion: 'on',
    entering,
    grew: added.length > 0 ? previous.grew + 1 : previous.grew,
  }
}

/**
 * Development only (file 1 5.2): the selected ring lives on each row's
 * `::after` in the tree's one stacking context, so a row or a guides span
 * that becomes a stacking context cuts it. Warn once per element.
 */
const reportedStacking = new WeakSet<Element>()
function warnRailStackingContexts(tree: HTMLElement | null) {
  if (!tree) return
  const view = tree.ownerDocument.defaultView
  if (!view) return
  // An empty value is an engine that does not compute the property (jsdom).
  const differs = (value: string | undefined, rest: string) => Boolean(value) && value !== rest
  const bad = [...tree.querySelectorAll(
    '[role="treeitem"], [role="treeitem"] > .mnt-browse-rail-row__guides',
  )].filter((element) => {
    if (reportedStacking.has(element)) return false
    const style = view.getComputedStyle(element)
    return style.isolation === 'isolate'
      || differs(style.zIndex, 'auto')
      || differs(style.opacity, '1')
      || differs(style.transform, 'none')
      || differs(style.translate, 'none')
      || differs(style.scale, 'none')
      || differs(style.rotate, 'none')
      || differs(style.filter, 'none')
      || differs(style.willChange, 'auto')
      || differs(style.contain, 'none')
      || style.contentVisibility === 'auto'
      || differs(style.mixBlendMode, 'normal')
      || differs(style.clipPath, 'none')
  })
  if (bad.length === 0) return
  bad.forEach((element) => reportedStacking.add(element))
  console.warn('rail rows became stacking contexts; the selected ring will be cut', bad)
}

/** A swap the rail scrolls after (Y15, design.md 4). */
type RailSwapKind = 'scope-in' | 'scope-swap' | 'scope-back' | 'rev' | 'view' | 'collapse-all'

interface RailPendingSwap {
  kind: RailSwapKind
  /** The anchor record from before the swap. */
  anchors: RailAnchors
  /** The rows the swap saw: a scope or Rev swap applies once they differ. */
  rows: readonly RailRowData[]
}

export interface MasterNodeTreeRailProps {
  activeOccurrencePath: string | null
  authoritativeFocus?: { rowKey: string; requestKey: number } | null
  /**
   * A row an explicit "go to the tree" action sends the keyboard to (the side
   * card's "Focus in graph"); a new request key asks again (01f review).
   */
  directedFocus?: { rowKey: string; requestKey: number } | null
  className?: string
  /**
   * Set by the view menu's Collapse all just before it collapses (design.md
   * 4): the rail reads it to make that commit a swap (no motion, reveal the
   * selection) and clears it.
   */
  collapseAllRef?: RefObject<boolean>
  /** Baseline is two lines with plain metadata; compact is one line with text "Rev N". */
  density?: 'baseline' | 'compact'
  focusOccurrencePath?: string | null
  /**
   * The selected row, scrolled into view only as far as needed whenever the
   * selection changes and its row is drawn (01f, 1B); never centred, and the
   * keyboard focus is left where it is.
   */
  revealOccurrencePath?: string | null
  /** The master's own name: what the head reads unscoped, and the way back. */
  masterName?: string
  mode?: 'drawer' | 'rail'
  projectIntake?: MasterNodeTreeProjectIntake
  rootRevision?: Omit<MasterNodeTreeRootRevisionControl, 'onSelect'> & {
    onSelect: (route: MasterNodeTreeRootRevisionControl['options'][number]['route']) => unknown
  }
  createAction?: MasterNodeTreeActionCapability
  onCreateAction?: (kind: 'part' | 'assembly') => void
  /** The stack's third tile, Use existing component (R216, R219). */
  useExistingAction?: MasterNodeTreeActionCapability
  onUseExistingAction?: () => void
  getStructureActions?: (row: RailRowData) => {
    actions: readonly MasterNodeTreeActionCapability[]
    onAction: (action: MasterNodeTreeActionId) => void
  }
  onClearScope?: () => void
  onRovingChange: (row: RailRowData) => void
  onScope?: (occurrencePath: string) => void
  onAuthoritativeFocusHandled?: (requestKey: number) => void
  onRowSelect: (
    row: RailRowData,
    focusOrigin?: HTMLElement | null,
  ) => void
  onRowToggle: (row: RailRowData) => void
  /**
   * A row's right-click menu (01g): a right-click, or the menu key / Shift+F10
   * on the focused row. It never selects; `origin` takes the focus back.
   */
  onOpenRowMenu?: (
    row: RailRowData,
    anchor: { x: number; y: number; flipAboveY?: number },
    origin: HTMLElement,
  ) => void
  onSearchChange: (query: string) => void
  onSearchResultChoose: (
    result: MasterNodeTreeSearchResult,
    focusOrigin?: HTMLElement | null,
  ) => void
  rows: readonly RailRowData[]
  /** The occurrence the rail is focused on, or null for the whole tree. */
  scope?: MasterNodeTreeScope | null
  /** The Surface's hand on the field, so `/` from the stage can focus it. */
  searchInputRef?: RefObject<HTMLInputElement | null>
  searchQuery: string
  searchResults: readonly MasterNodeTreeSearchResult[]
  showKindGlyphs?: boolean
  showRevisions?: boolean
  /** Every sub-assembly the head's focus menu offers (3c-B). */
  subAssemblies?: readonly MasterNodeTreeSubAssembly[]
  /** The adjuster the Surface builds, drawn right of the search field (4a-A). */
  viewOptions?: ReactNode
}

export function MasterNodeTreeRail({
  activeOccurrencePath,
  authoritativeFocus,
  directedFocus = null,
  className,
  collapseAllRef,
  density = 'baseline',
  focusOccurrencePath = null,
  revealOccurrencePath = null,
  getStructureActions,
  masterName = '',
  mode = 'rail',
  projectIntake,
  rootRevision,
  createAction,
  useExistingAction,
  onUseExistingAction,
  onClearScope,
  onCreateAction,
  onRovingChange,
  onScope,
  onAuthoritativeFocusHandled,
  onRowSelect,
  onRowToggle,
  onOpenRowMenu,
  onSearchChange,
  onSearchResultChoose,
  rows,
  scope = null,
  searchInputRef,
  searchQuery,
  searchResults,
  showKindGlyphs = true,
  showRevisions = true,
  subAssemblies = [],
  viewOptions,
}: MasterNodeTreeRailProps) {
  // The head, the bar and the foot all answer one question — where am I, and
  // where would a new component land — so they read one name (4c-Y, 4d-A).
  const destinationName = scope?.name ?? masterName
  const rootRevisionIsSingle = rootRevision?.status === 'success'
    && rootRevision.options.length <= 1
  const rowElements = useRef(new Map<string, HTMLDivElement>())
  const handledFocusRequest = useRef<string | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  // Whether the last hand on the page (a press or a key) was in the rail: a
  // search result chosen there closes its list, so the keyboard is briefly
  // nowhere when the row's focus request arrives.
  const pickedInRail = useRef(false)
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return undefined
    const doc = panel.ownerDocument
    const note = (event: Event) => {
      pickedInRail.current = event.target instanceof Node && panel.contains(event.target)
    }
    doc.addEventListener('pointerdown', note, true)
    doc.addEventListener('keydown', note, true)
    return () => {
      doc.removeEventListener('pointerdown', note, true)
      doc.removeEventListener('keydown', note, true)
    }
  }, [])
  const handledAuthoritativeRequest = useRef<number | null>(null)
  const activePath = useMemo(() => {
    if (rows.some((row) => row.occurrence.occurrencePath === activeOccurrencePath)) {
      return activeOccurrencePath
    }
    return rows[0]?.occurrence.occurrencePath ?? null
  }, [activeOccurrencePath, rows])

  const treeRef = useRef<HTMLDivElement | null>(null)
  // F1: every keyboard move takes the focus without the browser's own scroll
  // (it would also scroll the rail around the tree) and reveals the row at
  // the nearest edge once any growth has its height.
  const moveFocus = (index: number) => {
    const next = rows[index]
    if (!next) return
    onRovingChange(next)
    const element = rowElements.current.get(next.occurrence.occurrencePath)
    element?.focus({ preventScroll: true })
    void revealRailRow(treeRef.current, element, { afterGrowth: true })
  }

  // Y12: Down from the search field with no list open takes the keyboard to
  // the tree's roving row (the selected row by default, else the first).
  const enterTree = () => {
    const path = activePath ?? rows[0]?.occurrence.occurrencePath
    const element = path ? rowElements.current.get(path) : undefined
    if (!element) return
    element.focus({ preventScroll: true })
    void revealRailRow(treeRef.current, element)
  }

  // Guide pieces, position in group and the lit column, once per rows.
  const guides = useMemo(() => buildRailGuides(rows), [rows])
  const indexByPath = useMemo(
    () => new Map(rows.map((row, index) => [row.occurrence.occurrencePath, index])),
    [rows],
  )

  // M2 growth, kept as state so the decision is rendered at its commit
  // (React's "information from previous renders" pattern): when the rows or a
  // swap setting differ from what the last decision saw, decide again before
  // this render commits.
  const rowKeys = useMemo(
    () => new Set(rows.map((row) => row.occurrence.occurrencePath)),
    [rows],
  )
  const rowParents = useMemo(
    () => new Map(rows.map((row) => [
      row.occurrence.occurrencePath,
      row.occurrence.parentOccurrencePath ?? null,
    ])),
    [rows],
  )
  const swapKey = [
    mode,
    density,
    showKindGlyphs,
    showRevisions,
    scope?.occurrencePath ?? '',
    rootRevision?.activeId ?? '',
  ].join('|')
  const [growth, setGrowth] = useState<RailGrowth>(() => ({
    keys: rowKeys,
    swap: swapKey,
    intent: null,
    motion: 'off',
    entering: NO_ENTERING,
    grew: 0,
  }))
  if (growth.keys !== rowKeys || growth.swap !== swapKey) {
    // Read only, never written here: the swap layout effect clears it.
    // eslint-disable-next-line react-hooks/refs
    const collapsingAll = collapseAllRef?.current === true
    setGrowth(nextRailGrowth(growth, rowKeys, rowParents, swapKey, collapsingAll))
  }
  const markGrowIntent = (path: string) => setGrowth((current) => (
    current.intent === path ? current : { ...current, intent: path }
  ))
  const clearEntering = (path: string | null) => setGrowth((current) => {
    if (path === null) {
      return current.entering.size === 0 ? current : { ...current, entering: NO_ENTERING }
    }
    if (!current.entering.has(path)) return current
    const entering = new Set(current.entering)
    entering.delete(path)
    return { ...current, entering }
  })
  // A growth that never started fires no transitionend: 400ms at most.
  useEffect(() => {
    if (growth.grew === 0) return undefined
    const timer = setTimeout(() => clearEntering(null), ENTER_CLEAR_MS)
    return () => clearTimeout(timer)
  }, [growth.grew])
  // A growing row's own height transition ending (or cancelled) clears it.
  useEffect(() => {
    const tree = treeRef.current
    if (!tree) return undefined
    const done = (event: Event) => {
      if ((event as TransitionEvent).propertyName !== 'height') return
      const row = event.target
      if (!(row instanceof HTMLElement) || !row.hasAttribute('data-entering')) return
      const path = row.dataset.occurrencePath
      if (path) clearEntering(path)
    }
    tree.addEventListener('transitionend', done)
    tree.addEventListener('transitioncancel', done)
    return () => {
      tree.removeEventListener('transitionend', done)
      tree.removeEventListener('transitioncancel', done)
    }
  }, [])

  // The rows' handlers read the latest props through this ref, so the one
  // handlers object never changes and a memo row re-renders only for its own
  // fields (file 1 2.5).
  const latest = useRef({
    getStructureActions,
    indexByPath,
    moveFocus,
    onOpenRowMenu,
    onRovingChange,
    onRowSelect,
    onRowToggle,
    rows,
  })
  useLayoutEffect(() => {
    latest.current = {
      getStructureActions,
      indexByPath,
      moveFocus,
      onOpenRowMenu,
      onRovingChange,
      onRowSelect,
      onRowToggle,
      rows,
    }
  })
  // A row menu the rail opened takes the keyboard out of the tree and gives
  // it back on close, so that focusout keeps the roving row (final.js 446-451).
  const rowMenuOpening = useRef(false)
  // 4.1: Tab back into the tree lands on the selected row. When the keyboard
  // leaves the tree (not into a menu), the roving row returns to the
  // selected row; nothing moves the focus.
  useEffect(() => {
    const tree = treeRef.current
    if (!tree) return undefined
    const enter = () => { rowMenuOpening.current = false }
    const leave = (event: FocusEvent) => {
      const next = event.relatedTarget
      if (next instanceof Node && tree.contains(next)) return
      if (rowMenuOpening.current) {
        rowMenuOpening.current = false
        return
      }
      if (next instanceof Element && next.closest('[role="menu"]')) return
      const selected = latest.current.rows.find((row) => row.selected)
      if (selected) latest.current.onRovingChange(selected)
    }
    tree.addEventListener('focusin', enter)
    tree.addEventListener('focusout', leave)
    return () => {
      tree.removeEventListener('focusin', enter)
      tree.removeEventListener('focusout', leave)
    }
  }, [])
  const [rowHandlers] = useState<MasterNodeTreeRailRowHandlers>(() => {
    const rowAt = (path: string) => {
      const { indexByPath: byPath, rows: current } = latest.current
      const index = byPath.get(path)
      return index === undefined ? undefined : { index, row: current[index]! }
    }
    return {
      contextMenu: (path, anchor, origin) => {
        const found = rowAt(path)
        if (!found || !latest.current.onOpenRowMenu) return
        rowMenuOpening.current = true
        latest.current.onOpenRowMenu(found.row, anchor, origin)
      },
      focus: (path) => {
        const found = rowAt(path)
        if (found) latest.current.onRovingChange(found.row)
      },
      keyDown: (path, event) => {
        if (event.target !== event.currentTarget) return
        const found = rowAt(path)
        if (!found) return
        const { row, index } = found
        const {
          moveFocus: move,
          onOpenRowMenu: openMenu,
          onRowSelect: select,
          onRowToggle: toggle,
          rows: current,
        } = latest.current

        if (isContextMenuKey(event) && openMenu) {
          event.preventDefault()
          swallowContextMenuKeyEcho(event.currentTarget)
          rowMenuOpening.current = true
          openMenu(row, menuAnchorFor(event.currentTarget), event.currentTarget)
          return
        }

        if (event.key === 'ArrowDown') {
          event.preventDefault()
          move(Math.min(current.length - 1, index + 1))
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          move(Math.max(0, index - 1))
          return
        }
        if (event.key === 'Home') {
          event.preventDefault()
          move(0)
          return
        }
        if (event.key === 'End') {
          event.preventDefault()
          move(current.length - 1)
          return
        }
        if (event.key === 'ArrowRight' && row.hasChildren) {
          event.preventDefault()
          if (!row.expanded) {
            markGrowIntent(path)
            toggle(row)
            return
          }
          const child = current[index + 1]
          if (child && child.level > row.level) move(index + 1)
          return
        }
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          if (row.hasChildren && row.expanded) {
            toggle(row)
            return
          }
          const parentIndex = current.findLastIndex(
            (candidate, candidateIndex) => (
              candidateIndex < index && candidate.level < row.level
            ),
          )
          if (parentIndex >= 0) move(parentIndex)
          return
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          select(row, event.currentTarget)
        }
      },
      register: (path, element) => {
        if (element) rowElements.current.set(path, element)
        else rowElements.current.delete(path)
      },
      runAction: (path, action: MasterNodeTreeActionId) => {
        const found = rowAt(path)
        if (found) latest.current.getStructureActions?.(found.row).onAction(action)
      },
      select: (path, origin) => {
        const found = rowAt(path)
        if (found) latest.current.onRowSelect(found.row, origin)
      },
      toggle: (path) => {
        const found = rowAt(path)
        if (!found) return
        // The chevron: an open by hand grows (M2); a close is instant.
        if (!found.row.expanded) markGrowIntent(path)
        latest.current.onRowToggle(found.row)
      },
    }
  })

  useLayoutEffect(() => {
    if (import.meta.env.DEV) warnRailStackingContexts(treeRef.current)
  })

  // Y15 (design.md 4): the anchor record, kept from known geometry after
  // every commit and on scroll, so a swap always reads the one from before it.
  const anchorRef = useRef<RailAnchors>({ first: null, selected: null, scrollTop: 0 })
  // The master's scroll from before a scope, put back on the way out.
  const scopeScrollRef = useRef<number | null>(null)
  const swapSeen = useRef({
    scope: scope?.occurrencePath ?? null,
    rev: rootRevision?.activeId ?? null,
    density,
    showKindGlyphs,
    showRevisions,
  })
  const seenRows = useRef(rows)
  const pendingSwap = useRef<RailPendingSwap | null>(null)
  // A line click's owner, revealed once its collapse commits (line click A).
  const lineRevealRef = useRef<string | null>(null)
  const anchorInput = useRef({ rows, selectedPath: revealOccurrencePath })
  const [recordAnchors] = useState(() => () => {
    const tree = treeRef.current
    if (!tree) return
    const { rows: current, selectedPath } = anchorInput.current
    anchorRef.current = railAnchors(
      current.map((row) => row.occurrence.occurrencePath),
      selectedPath,
      {
        scrollTop: tree.scrollTop,
        clientHeight: tree.clientHeight,
        density: tree.dataset.density,
      },
    )
  })
  useEffect(() => {
    const tree = treeRef.current
    if (!tree) return undefined
    tree.addEventListener('scroll', recordAnchors, { passive: true })
    return () => tree.removeEventListener('scroll', recordAnchors)
  }, [recordAnchors])
  useLayoutEffect(() => {
    anchorInput.current = { rows, selectedPath: revealOccurrencePath }
    const tree = treeRef.current
    if (!tree) return
    const seen = swapSeen.current
    const now = {
      scope: scope?.occurrencePath ?? null,
      rev: rootRevision?.activeId ?? null,
      density,
      showKindGlyphs,
      showRevisions,
    }
    const collapsingAll = collapseAllRef?.current === true
    if (collapseAllRef && collapsingAll) collapseAllRef.current = false
    let kind: RailSwapKind | null = null
    if (seen.scope !== now.scope) {
      kind = now.scope === null ? 'scope-back' : seen.scope === null ? 'scope-in' : 'scope-swap'
    } else if (seen.rev !== now.rev) {
      kind = 'rev'
    } else if (seen.density !== now.density
      || seen.showKindGlyphs !== now.showKindGlyphs
      || seen.showRevisions !== now.showRevisions) {
      kind = 'view'
    } else if (collapsingAll) {
      kind = 'collapse-all'
    }
    swapSeen.current = now
    if (kind) {
      if (kind === 'scope-in') scopeScrollRef.current = anchorRef.current.scrollTop
      pendingSwap.current = { kind, anchors: anchorRef.current, rows: seenRows.current }
    }

    const paths = rows.map((row) => row.occurrence.occurrencePath)
    const revealSelection = () => {
      if (revealOccurrencePath) revealRailRow(tree, rowElements.current.get(revealOccurrencePath))
    }
    const pending = pendingSwap.current
    // A scope or Rev swap lands with its rows, which may load later; the
    // view switches and Collapse all land in their own commit.
    const waits = pending?.kind !== 'view' && pending?.kind !== 'collapse-all'
    if (pending && (!waits || rows !== pending.rows)) {
      pendingSwap.current = null
      const density = tree.dataset.density
      switch (pending.kind) {
        case 'scope-in':
        case 'scope-swap':
          setRailScroll(tree, 0)
          revealSelection()
          break
        case 'scope-back':
          setRailScroll(tree, scopeScrollRef.current ?? 0)
          scopeScrollRef.current = null
          revealSelection()
          break
        case 'rev': {
          // The first fully visible row keeps its offset; gone, the browser's clamp stands.
          const to = railAnchorScrollTop(paths, pending.anchors.first, density)
          if (to !== null) setRailScroll(tree, to)
          break
        }
        case 'view': {
          const to = railAnchorScrollTop(
            paths,
            pending.anchors.selected ?? pending.anchors.first,
            density,
          )
          if (to !== null) setRailScroll(tree, to)
          break
        }
        case 'collapse-all':
          revealSelection()
          break
      }
    }

    const owner = lineRevealRef.current
    if (owner && rows !== seenRows.current) {
      lineRevealRef.current = null
      revealRailRow(tree, rowElements.current.get(owner))
    }
    seenRows.current = rows
    recordAnchors()
  })

  // Hover trail, hot line, touch, scroll guard and selection snap: DOM
  // attributes only, so pointer movement never renders the rail. A click on a
  // line is a chevron collapse of its owner (line click A).
  useRailPointer(treeRef, {
    onLineClick: (ownerPath) => {
      const { indexByPath: byPath, onRowToggle: toggle, rows: current } = latest.current
      const index = byPath.get(ownerPath)
      const owner = index === undefined ? undefined : current[index]
      if (!owner?.hasChildren || !owner.expanded) return
      // The press was in the rail, but a line takes no keyboard: when the
      // collapse moves the selection out, its focus request must not pull the
      // keyboard into the tree.
      pickedInRail.current = false
      // The parent stays in view: revealed once the collapse commits.
      lineRevealRef.current = ownerPath
      toggle(owner)
    },
    rows,
  })

  useEffect(() => {
    if (!focusOccurrencePath) {
      handledFocusRequest.current = null
      return
    }
    if (handledFocusRequest.current === focusOccurrencePath) return
    const row = rows.find(
      (candidate) => candidate.occurrence.occurrencePath === focusOccurrencePath,
    )
    if (!row) return
    handledFocusRequest.current = focusOccurrencePath
    onRovingChange(row)
    const element = rowElements.current.get(focusOccurrencePath)
    // The keyboard moves with the row only for a pick made in the rail (its
    // rows, its search). A pick made anywhere else (the canvas, a breadcrumb,
    // a deep link) makes this row the one Tab lands on, but leaves the
    // keyboard where it is (01f, 1B).
    const panel = panelRef.current
    const active = element?.ownerDocument.activeElement
    if (pickedInRail.current || (panel && active && panel.contains(active))) {
      element?.focus({ preventScroll: true })
    }
    void revealRailRow(treeRef.current, element, { afterGrowth: true })
  }, [focusOccurrencePath, onRovingChange, rows])

  const handledRevealRequest = useRef<string | null>(null)
  useEffect(() => {
    if (!revealOccurrencePath) {
      handledRevealRequest.current = null
      return
    }
    if (handledRevealRequest.current === revealOccurrencePath) return
    const element = rowElements.current.get(revealOccurrencePath)
    if (!element) return
    handledRevealRequest.current = revealOccurrencePath
    void revealRailRow(treeRef.current, element, { afterGrowth: true })
  }, [revealOccurrencePath, rows])

  useEffect(() => {
    if (!authoritativeFocus
      || handledAuthoritativeRequest.current === authoritativeFocus.requestKey) return
    const row = rows.find(
      (candidate) => candidate.occurrence.occurrencePath === authoritativeFocus.rowKey,
    )
    if (!row) return
    handledAuthoritativeRequest.current = authoritativeFocus.requestKey
    onRovingChange(row)
    const element = rowElements.current.get(authoritativeFocus.rowKey)
    element?.focus({ preventScroll: true })
    void revealRailRow(treeRef.current, element, { afterGrowth: true })
    onAuthoritativeFocusHandled?.(authoritativeFocus.requestKey)
  }, [
    authoritativeFocus,
    onAuthoritativeFocusHandled,
    onRovingChange,
    rows,
  ])

  const handledDirectedRequest = useRef<number | null>(null)
  useEffect(() => {
    if (!directedFocus || handledDirectedRequest.current === directedFocus.requestKey) return
    const row = rows.find(
      (candidate) => candidate.occurrence.occurrencePath === directedFocus.rowKey,
    )
    if (!row) return
    handledDirectedRequest.current = directedFocus.requestKey
    onRovingChange(row)
    const element = rowElements.current.get(directedFocus.rowKey)
    void revealRailRow(treeRef.current, element, { afterGrowth: true })
    // After a closing menu's own focus return (queued in the same commit),
    // so the action's menu does not take the keyboard back.
    queueMicrotask(() => {
      if (element?.isConnected) element.focus({ preventScroll: true })
    })
  }, [directedFocus, onRovingChange, rows])

  return (
    <aside
      aria-label="Project structure panel"
      ref={panelRef}
      className={cn(
        mode === 'rail' ? 'k-mnt-rail' : 'mnt-browse-rail--drawer',
        'mnt-browse-rail',
        className,
      )}
    >
      <MasterNodeTreeRailSearch
        inputRef={searchInputRef}
        onChoose={onSearchResultChoose}
        onEnterTree={enterTree}
        onQueryChange={onSearchChange}
        query={searchQuery}
        results={searchResults}
      >
        {viewOptions}
      </MasterNodeTreeRailSearch>

      <div className="mnt-browse-rail__head">
        <div className="mnt-browse-rail__head-controls">
          <KyumiMenu>
            <KyumiMenuTrigger
              aria-label="Focus on sub-assembly"
              disabled={subAssemblies.length === 0}
              render={<KyumiButton className="mnt-browse-rail__switcher" variant="secondary" />}
            >
              {destinationName}
              <KyumiIcon
                className="mnt-browse-rail__switcher-chevron"
                name="chevron"
              />
            </KyumiMenuTrigger>
            <KyumiMntMenuContent
              align="start"
              className="mnt-browse-rail__focus-menu"
              side="bottom"
            >
              <p className="mnt-browse-rail__menu-label">Focus on sub-assembly</p>
              {subAssemblies.map((item) => (
                <KyumiMenuItem
                  aria-label={item.accessibleLabel}
                  key={item.occurrencePath}
                  onClick={() => onScope?.(item.occurrencePath)}
                >
                  <MasterNodeTreeKindGlyph kind="component" />
                  {item.name}
                  {item.detail ? (
                    <span className="mnt-browse-rail__focus-detail">
                      {item.detail}
                    </span>
                  ) : null}
                </KyumiMenuItem>
              ))}
            </KyumiMntMenuContent>
          </KyumiMenu>

          {rootRevision ? (
            <KyumiMenu>
              <KyumiMenuTrigger
                aria-busy={rootRevision.status === 'pending' || undefined}
                aria-label={`${rootRevision.targetName ? `${rootRevision.targetName} revision` : 'Project revision'}, currently ${rootRevision.label}${
                  rootRevisionIsSingle ? ', no other revisions' : ''
                }`}
                disabled={rootRevisionIsSingle}
                render={(
                  <KyumiButton
                    className="mnt-browse-rail__revision-trigger"
                    variant="secondary"
                  />
                )}
              >
                {rootRevision.label}
                <KyumiIcon
                  className="mnt-browse-rail__revision-chevron"
                  name="chevron"
                />
              </KyumiMenuTrigger>
              <KyumiMntMenuContent
                align="end"
                aria-label={rootRevision.targetName ? `${rootRevision.targetName} revisions` : 'Project revisions'}
                className="mnt-browse-rail__revision-menu"
                side="bottom"
              >
                {rootRevision.status === 'pending' ? (
                  <KyumiMenuItem disabled>Loading revision history…</KyumiMenuItem>
                ) : rootRevision.status === 'error' ? (
                  <>
                    <KyumiMenuItem disabled>Revision history unavailable</KyumiMenuItem>
                    <KyumiMenuItem onClick={() => rootRevision.onRetry?.()}>
                      Retry revision history
                    </KyumiMenuItem>
                  </>
                ) : rootRevision.options.map((option) => {
                  const viewed = option.id === rootRevision.activeId
                  const accessibleMetadata = option.id === 'current'
                    ? 'current view'
                    : option.metadata
                      ? `saved ${option.metadata}`
                      : 'saved revision'
                  return (
                    <KyumiMenuItem
                      aria-current={viewed ? 'page' : undefined}
                      aria-label={`${option.label}, ${accessibleMetadata}`}
                      className={cn(
                        'mnt-browse-rail__revision-option',
                        viewed && 'is-viewed',
                      )}
                      data-viewed={viewed || undefined}
                      key={option.id}
                      onClick={() => rootRevision.onSelect(option.route)}
                    >
                      <span
                        aria-hidden="true"
                        className="mnt-browse-rail__revision-check"
                      >
                        {viewed ? <KyumiIcon name="check" /> : null}
                      </span>
                      <span className="mnt-browse-rail__revision-label">
                        {option.label}
                      </span>
                      {option.metadata ? (
                        <span className="mnt-browse-rail__revision-meta">
                          {option.metadata}
                        </span>
                      ) : null}
                    </KyumiMenuItem>
                  )
                })}
              </KyumiMntMenuContent>
            </KyumiMenu>
          ) : null}
        </div>

        {scope ? (
          <button
            className="mnt-browse-rail__scope-bar"
            onClick={onClearScope}
            type="button"
          >
            <KyumiIcon name="chevron" />
            Back to {masterName}
          </button>
        ) : null}
      </div>

      <div
        aria-label="Project structure"
        className="mnt-browse-rail__tree"
        data-density={density}
        data-motion={growth.motion}
        data-show-glyphs={showKindGlyphs}
        data-show-revisions={showRevisions}
        ref={treeRef}
        role="tree"
      >
        {rows.map((row, index) => {
          const path = row.occurrence.occurrencePath
          const structureActions = getStructureActions?.(row)
          // A row with nothing it can do draws no ⋯ and opens no menu (R142):
          // only rows the menu will show count (01g review).
          const shown = structureActions
            ? masterNodeTreeShownActions(structureActions.actions)
            : []
          return (
            <MasterNodeTreeRailRow
              actions={structureActions?.actions ?? NO_ACTIONS}
              actionsKey={shown.length > 0
                ? shown.map((action) => `${action.id}:${action.label}`).join('|')
                : null}
              density={density}
              entering={growth.entering.has(path)}
              guide={guides[index]!}
              handlers={rowHandlers}
              key={path}
              row={row}
              showKindGlyphs={showKindGlyphs}
              showRevisions={showRevisions}
              tabStop={path === activePath}
            />
          )
        })}
      </div>
      <MasterNodeTreeRailNameTip panelRef={panelRef} rows={rows} treeRef={treeRef} />

      {projectIntake ? (
        <MasterNodeTreeRailProjectActions
          createAction={createAction}
          onCreate={onCreateAction}
          onUseExisting={onUseExistingAction}
          useExistingAction={useExistingAction}
        />
      ) : null}

    </aside>
  )
}
