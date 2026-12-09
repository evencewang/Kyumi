import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { SlidersHorizontal } from 'lucide-react'

import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import { KyumiMntMenuContent, KyumiMntTooltipContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  KyumiMenu,
  KyumiMenuCheckboxItem,
  KyumiMenuItem,
  KyumiMenuSeparator,
  KyumiMenuTrigger,
  KyumiTooltip,
  KyumiTooltipTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiIcon } from '@/design-system'

import type { MasterNodeTreeIssueBucket, MasterNodeTreeIssueCounts } from '../side-card/issue-collaboration'
import { ArchiveGlyph } from '../side-card/components/SideCardGlyphs'
import { rovingIndex } from '../side-card/lib/roving'
import {
  capitalize,
  clearedIssueListFilters,
  ISSUE_LIST_TITLE_MAX,
  issueListFiltered,
  issueListNarrowed,
  issueListTitleQuery,
  SORTS,
  toggle,
  type IssueListFilters,
  type IssuePinScope,
} from './issue-list-options'
import { KINDS, SEVERITIES } from './issue-tag-options'
// The stylesheets these classes live in, in the order the cards load them:
// the side card's rung, then the list's controls. The canvas no longer
// relies on the viewer takeover's import to bring the second (CF9).
import '../side-card/side-card.css'
import '../snapshot-collaboration/components/viewer-takeover.css'

/**
 * The Issue list's head and filters, written once for both cards (LIST-02,
 * 21 "The region head and the list", E1): the Open · Closed switch with each
 * bucket's count and the Archived glyph, search with one Filter menu beside
 * it (Sort, Kind, Severity and, on the canvas, Pins), the chips, and the
 * no-match line with Clear filters. Each card keeps its own list, tiles and
 * empties.
 */

/** The switch's two radios, in the order the arrows walk them (E1). */
const BUCKETS = [
  ['open', 'Open'],
  ['closed', 'Closed'],
] as const satisfies readonly (readonly [MasterNodeTreeIssueBucket, string])[]

const PIN_SCOPES = [
  { value: 'all', label: 'All' },
  { value: 'pinned', label: 'Pinned' },
  { value: 'unpinned', label: 'Unpinned' },
] as const satisfies readonly { value: IssuePinScope; label: string }[]

/**
 * Open · Closed with each bucket's count, then at the row's right end the
 * archive glyph and the host's own verbs (E1). Open and Closed filter one
 * list, so they are a radio group (21-issues-tasks G4 fix 13):
 * `aria-checked`, one tab stop, the arrows moving and choosing. Archived
 * left the switch for a toggle named "Archived issues": pressed, it takes
 * the app's plain pressed look and neither radio shows checked; pressing it
 * again, or Open or Closed, leaves it. A count waits for the list's answer
 * rather than reading 0.
 */
export function IssueListSwitch({ bucket, className, counts, onBucketChange, slot }: {
  bucket: MasterNodeTreeIssueBucket
  /** The host's own class for where the switch sits. */
  className?: string
  counts?: MasterNodeTreeIssueCounts | null
  onBucketChange: (bucket: MasterNodeTreeIssueBucket) => void
  /** Verbs at the row's right end ("New issue with a pin" on the canvas). */
  slot?: ReactNode
}) {
  const archived = bucket === 'archived'
  return <>
    <span
      aria-label="Issues shown"
      className={`k-mnt-side-card__preview-switcher k-mnt-side-card__switcher--inline k-mnt-side-card__issue-buckets${className ? ` ${className}` : ''}`}
      role="radiogroup"
    >
      {BUCKETS.map(([value, label], index) => (
        <KyumiButton
          aria-checked={bucket === value}
          className="k-mnt-side-card__preview-tab"
          key={value}
          onClick={() => onBucketChange(value)}
          onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
            const next = rovingIndex(event, index, BUCKETS.length)
            if (next === null) return
            onBucketChange(BUCKETS[next]![0])
            event.currentTarget.parentElement
              ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]
              ?.focus()
          }}
          role="radio"
          // While Archived is on neither radio is checked; Open keeps the
          // group's one tab stop.
          tabIndex={bucket === value || (archived && value === 'open') ? 0 : -1}
          variant="ghost"
        >
          {label}{counts ? ` ${counts[value]}` : ''}
        </KyumiButton>
      ))}
    </span>
    <span className="k-mnt-side-card__region-meta mnt-viewer-issue-list__head-verbs">
      <KyumiTooltip>
        <KyumiTooltipTrigger render={<KyumiIconButton
          aria-pressed={archived}
          className="mnt-viewer-issue-list__archived"
          label="Archived issues"
          onClick={() => onBucketChange(archived ? 'open' : 'archived')}
        ><ArchiveGlyph /></KyumiIconButton>} />
        <KyumiMntTooltipContent side="bottom">Archived issues</KyumiMntTooltipContent>
      </KyumiTooltip>
      {slot}
    </span>
  </>
}

type FilterView = 'rows' | 'sort' | 'kind' | 'severity' | 'pins'

const VIEW_LABELS: Record<Exclude<FilterView, 'rows'>, string> = {
  sort: 'Sort', kind: 'Kind', severity: 'Severity', pins: 'Pins',
}

/** A row's value: "All", the one choice, or "N selected". */
function manyValue(labels: readonly string[]) {
  return labels.length === 0 ? 'All' : labels.length === 1 ? labels[0]! : `${labels.length} selected`
}

/** The menu's rows and choices are menu items, never selectable text (E1 known crash). */
const ITEM_CLASS = 'mnt-viewer-issue-list__filter-item'

/**
 * One row of the Filter menu's first page: its name, its value (teal once
 * set) and the chevron. Enter, a press or → opens its page in place.
 */
function FilterRow({ label, onOpen, set, value }: {
  label: string
  onOpen: () => void
  set: boolean
  value: string
}) {
  return <KyumiMenuItem
    aria-label={`${label}: ${value}`}
    className={ITEM_CLASS}
    closeOnClick={false}
    data-filter-row={label}
    onClick={onOpen}
    onKeyDown={(event) => {
      if (event.key !== 'ArrowRight') return
      event.preventDefault()
      onOpen()
    }}
  >
    <span>{label}</span>
    <span className="mnt-viewer-issue-list__filter-value" data-set={set ? 'true' : undefined}>{value}</span>
    <KyumiIcon aria-hidden="true" className="mnt-viewer-issue-list__filter-chevron" name="chevron" />
  </KyumiMenuItem>
}

/**
 * Search, then one Filter button, then the chips (E1). The Filter menu
 * holds Sort, Kind, Severity and (on the canvas) Pins as rows, and Clear
 * filters; opening a row replaces the menu's contents in place with that
 * row's choices. Kind and Severity are checkboxes that stay open for several
 * ticks; Sort and Pins are one choice that returns to the rows. ↑↓ move,
 * Enter or → opens a row, ← or Escape goes back, a second Escape closes the
 * menu and the focus returns to Filter. Escape in a search empties it and
 * stops there.
 */
export function IssueListControls({
  filters,
  onFiltersChange,
  onPinScopeChange,
  pinScope = 'all',
  searchRef,
}: {
  filters: IssueListFilters
  onFiltersChange: (filters: IssueListFilters) => void
  onPinScopeChange?: (scope: IssuePinScope) => void
  pinScope?: IssuePinScope
  /** The search field, which the card's Clear filters gives the focus to. */
  searchRef?: RefObject<HTMLInputElement | null>
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<FilterView>('rows')
  // The row a page was opened from, which takes the focus back on ← (E1).
  const [focusTarget, setFocusTarget] = useState<string | null>(null)
  const [bounds, setBounds] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const ownSearchRef = useRef<HTMLInputElement>(null)
  const rowRef = useRef<HTMLDivElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  // Clear filters closes the menu and hands the focus to the search field.
  const focusSearchOnClose = useRef(false)
  // A page change moves the focus; opening the menu leaves it to the menu.
  const pageChanged = useRef(false)
  const search = searchRef ?? ownSearchRef
  const change = (patch: Partial<IssueListFilters>) => onFiltersChange({ ...filters, ...patch })
  const openView = (next: FilterView, from?: string) => {
    pageChanged.current = true
    setView(next)
    setFocusTarget(next === 'rows' ? from ?? null : null)
  }
  const openPage = (next: Exclude<FilterView, 'rows'>) => openView(next)
  // The page on show, read by the Escape listener without re-binding it (EF-E12).
  const viewRef = useRef(view)
  useLayoutEffect(() => { viewRef.current = view }, [view])
  const back = () => {
    const current = viewRef.current
    openView('rows', current === 'rows' ? undefined : VIEW_LABELS[current])
  }
  // The search row's width is the menu's bounds; it is measured on opening
  // and again while the menu is open and the card or window changes size
  // (EF-E13).
  const measureBounds = () => {
    const rect = rowRef.current?.getBoundingClientRect()
    setBounds(rect && rect.width > 0
      ? { x: rect.left, y: 0, width: rect.width, height: window.innerHeight }
      : null)
  }
  const measureRef = useRef(measureBounds)
  useLayoutEffect(() => { measureRef.current = measureBounds })
  useEffect(() => {
    if (!open) return
    const measureNow = () => measureRef.current()
    window.addEventListener('resize', measureNow)
    const row = rowRef.current
    const observer = row && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureNow) : null
    if (row) observer?.observe(row)
    return () => {
      window.removeEventListener('resize', measureNow)
      observer?.disconnect()
    }
  }, [open])
  // A page opened, or the rows came back: the focus goes to the page's first
  // item, or back to the row the page was opened from.
  // The move waits a frame, for the menu to have counted its new items, so
  // its own highlight (and the one item Tab stops on) follows the focus.
  useEffect(() => {
    if (!open || !pageChanged.current) return
    pageChanged.current = false
    const frame = requestAnimationFrame(() => {
      const popup = popupRef.current
      if (!popup) return
      const target = focusTarget
        ? popup.querySelector<HTMLElement>(`[data-filter-row="${focusTarget}"]`)
        : popup.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')
      target?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [focusTarget, open, view])
  // Escape goes back a page, then closes the menu (E1); held here ahead of
  // the menu and the card, so the card stays open either way.
  const backRef = useRef(back)
  useLayoutEffect(() => { backRef.current = back })
  useEffect(() => {
    if (!open) return
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (viewRef.current !== 'rows') backRef.current()
      else setOpen(false)
    }
    document.addEventListener('keydown', onEscape, true)
    return () => document.removeEventListener('keydown', onEscape, true)
  }, [open])
  // A chip's × takes its own button away: the focus goes to the search
  // field rather than to the page (CF7).
  const dropChip = (patch: Partial<IssueListFilters>) => {
    change(patch)
    search.current?.focus()
  }
  const kindLabels = KINDS.filter((item) => filters.kinds.includes(item.value)).map((item) => item.label)
  const severityLabels = SEVERITIES.filter((item) => filters.severities.includes(item.value)).map((item) => item.label)
  const sortLabel = SORTS.find((item) => item.value === filters.sort)?.label ?? filters.sort
  const pinLabel = PIN_SCOPES.find((item) => item.value === pinScope)?.label ?? 'All'
  const pins = Boolean(onPinScopeChange)
  // Kind, Severity or Pins turns Filter teal; Sort alone does not (E1).
  const filterOn = filters.kinds.length > 0 || filters.severities.length > 0 || (pins && pinScope !== 'all')
  const anyOn = issueListFiltered(filters, pins ? pinScope : 'all')
  const narrowed = issueListNarrowed(filters)
  const titleQuery = issueListTitleQuery(filters)
  const clearAll = () => {
    onFiltersChange(clearedIssueListFilters(filters))
    if (pins && pinScope !== 'all') onPinScopeChange?.('all')
  }
  const choiceCheck = <KyumiIcon aria-hidden="true" className="mnt-viewer-issue-list__filter-check" name="check" />
  const page = view === 'rows' ? <>
    <FilterRow label="Sort" onOpen={() => openPage('sort')} set={filters.sort !== 'default'} value={sortLabel} />
    <KyumiMenuSeparator className="mnt-viewer-issue-list__filter-sep" />
    <FilterRow label="Kind" onOpen={() => openPage('kind')} set={kindLabels.length > 0}
      value={manyValue(kindLabels)} />
    <FilterRow label="Severity" onOpen={() => openPage('severity')} set={severityLabels.length > 0}
      value={manyValue(severityLabels)} />
    {pins ? <FilterRow label="Pins" onOpen={() => openPage('pins')} set={pinScope !== 'all'} value={pinLabel} /> : null}
    <KyumiMenuSeparator className="mnt-viewer-issue-list__filter-sep" />
    <KyumiMenuItem className={ITEM_CLASS} closeOnClick={false} disabled={!anyOn}
      onClick={() => {
        clearAll()
        focusSearchOnClose.current = true
        setOpen(false)
      }}>Clear filters</KyumiMenuItem>
  </> : <>
    <KyumiMenuItem aria-label={`Back from ${VIEW_LABELS[view]}`} className={`${ITEM_CLASS} mnt-viewer-issue-list__filter-back`}
      closeOnClick={false} onClick={back}>
      <KyumiIcon aria-hidden="true" className="mnt-viewer-issue-list__filter-back-glyph" name="chevron" />
      <span>{VIEW_LABELS[view]}</span>
    </KyumiMenuItem>
    <KyumiMenuSeparator className="mnt-viewer-issue-list__filter-sep" />
    {view === 'sort' || view === 'pins' ? <MenuPrimitive.RadioGroup
      value={view === 'sort' ? filters.sort : pinScope}>
      {/* A pick, the current one included, returns to the rows (EF-E13). */}
      {(view === 'sort' ? SORTS : PIN_SCOPES).map((item) => <MenuPrimitive.RadioItem
        className={`k-menu__item ${ITEM_CLASS}`} closeOnClick={false} key={item.value}
        onClick={() => {
          if (view === 'sort') {
            if (item.value !== filters.sort) change({ sort: item.value as IssueListFilters['sort'] })
          } else if (item.value !== pinScope) onPinScopeChange?.(item.value as IssuePinScope)
          back()
        }}
        value={item.value}>
        <span>{item.label}</span>
        <MenuPrimitive.RadioItemIndicator className="mnt-viewer-issue-list__filter-indicator">
          {choiceCheck}
        </MenuPrimitive.RadioItemIndicator>
      </MenuPrimitive.RadioItem>)}
    </MenuPrimitive.RadioGroup> : <>
      {(view === 'kind' ? KINDS : SEVERITIES).map((item) => {
        const chosen: readonly string[] = view === 'kind' ? filters.kinds : filters.severities
        return <KyumiMenuCheckboxItem
          checked={chosen.includes(item.value)}
          className={ITEM_CLASS}
          key={item.value}
          onCheckedChange={() => view === 'kind'
            ? change({ kinds: toggle(filters.kinds, item.value as IssueListFilters['kinds'][number]) })
            : change({ severities: toggle(filters.severities, item.value as IssueListFilters['severities'][number]) })}
        >
          <span aria-hidden="true" className="mnt-viewer-issue-list__filter-box" />
          <span>{item.label}</span>
        </KyumiMenuCheckboxItem>
      })}
      <KyumiMenuSeparator className="mnt-viewer-issue-list__filter-sep" />
      <KyumiMenuItem className={`${ITEM_CLASS} mnt-viewer-issue-list__filter-clear`} closeOnClick={false}
        disabled={view === 'kind' ? !filters.kinds.length : !filters.severities.length}
        onClick={() => change(view === 'kind' ? { kinds: [] } : { severities: [] })}>
        {`Clear ${VIEW_LABELS[view]}`}
      </KyumiMenuItem>
    </>}
  </>
  return <>
    <div className="mnt-viewer-issue-list__search-row" ref={rowRef}>
      <label className="mnt-viewer-issue-list__search">
        <span className="sr-only">Search titles</span>
        <KyumiIcon className="mnt-viewer-issue-list__search-glyph" name="search" />
        <input
          className="k-input"
          // The server takes a search of up to 200 characters.
          maxLength={ISSUE_LIST_TITLE_MAX}
          onChange={(event) => change({ title: event.target.value })}
          onKeyDown={(event) => {
            // Escape empties a search and stops there (CF3); an empty field
            // lets it through to the card, as before.
            if (event.key !== 'Escape' || !filters.title) return
            event.preventDefault()
            event.stopPropagation()
            change({ title: '' })
          }}
          placeholder="Search issue titles"
          ref={search}
          type="search"
          value={filters.title}
        />
      </label>
      <KyumiMenu
        onOpenChange={(next) => {
          if (next) {
            // The menu never leaves the card: it may use the search row's
            // width and no more, so at narrow widths it spans the card.
            measureBounds()
            setView('rows')
            setFocusTarget(null)
            pageChanged.current = false
            focusSearchOnClose.current = false
          }
          setOpen(next)
        }}
        open={open}
      >
        <KyumiMenuTrigger
          className="k-button k-button--secondary mnt-viewer-issue-list__filter"
          // While on it tells a screen reader so, as the teal tells the eye (EF-E6).
          aria-description={filterOn ? 'Filters on' : undefined}
          data-on={filterOn ? 'true' : undefined}
          type="button"
        >
          <SlidersHorizontal aria-hidden="true" className="mnt-viewer-issue-list__filter-glyph" />
          Filter
        </KyumiMenuTrigger>
        <KyumiMntMenuContent
          align="end"
          className="mnt-viewer-issue-list__filter-menu"
          collisionBoundary={bounds ?? undefined}
          collisionPadding={0}
          finalFocus={() => focusSearchOnClose.current ? search.current : true}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' || view === 'rows') return
            event.preventDefault()
            back()
          }}
          ref={popupRef}
        >
          {page}
        </KyumiMntMenuContent>
      </KyumiMenu>
    </div>
    {narrowed || (pins && pinScope !== 'all')
      ? <div aria-label="Active filters" className="mnt-viewer-issue-list__chips" role="group">
        {titleQuery ? <button onClick={() => dropChip({ title: '' })} title={`Title: ${titleQuery}`} type="button">
          <span className="mnt-viewer-issue-list__chip-label">Title: {titleQuery}</span>{' ×'}
        </button> : null}
        {filters.kinds.map((kind) => <button key={kind}
          onClick={() => dropChip({ kinds: filters.kinds.filter((value) => value !== kind) })} type="button">
          <span className="mnt-viewer-issue-list__chip-label">{capitalize(kind)}</span>{' ×'}</button>)}
        {filters.severities.map((severity) => <button key={severity}
          onClick={() => dropChip({ severities: filters.severities.filter((value) => value !== severity) })}
          type="button"><span className="mnt-viewer-issue-list__chip-label">
            {SEVERITIES.find((item) => item.value === severity)?.label}</span>{' ×'}</button>)}
        {pins && pinScope !== 'all' ? <button onClick={() => {
          onPinScopeChange?.('all')
          search.current?.focus()
        }} type="button"><span className="mnt-viewer-issue-list__chip-label">{pinLabel}</span>{' ×'}</button> : null}
      </div> : null}
  </>
}

/**
 * Search or a filter hides every Issue: the line that says so, and the way
 * back. Clear filters takes its own button away, so it hands the focus to
 * the search field (CF7).
 */
export function IssueListNoMatch({ onClear, searchRef }: {
  onClear: () => void
  searchRef: RefObject<HTMLInputElement | null>
}) {
  return <div className="mnt-viewer-issue-list__state" role="status">
    No issues match these filters.
    <button className="k-button k-button--secondary" onClick={() => {
      onClear()
      searchRef.current?.focus()
    }} type="button">Clear filters</button>
  </div>
}
