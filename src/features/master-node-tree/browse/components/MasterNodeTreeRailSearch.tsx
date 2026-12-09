import type { ReactNode, RefObject } from 'react'
import { useLayoutEffect, useRef, useState } from 'react'

import { KyumiIcon } from '@/design-system'

import type { MasterNodeTreeSearchResult } from '../types'
import { MasterNodeTreeKindGlyph } from './MasterNodeTreeKindGlyph'

const RESULTS_ID = 'master-node-tree-search-results'
const optionId = (index: number) => `${RESULTS_ID}-option-${index}`

function resultKey(result: MasterNodeTreeSearchResult): string {
  return result.occurrence?.occurrencePath
    ?? `definition:${result.card.definition.partId}`
}

/**
 * The matched run marked in place. `<mark>` is the meaning — this text is what
 * the reader searched for — and the stylesheet takes the browser's yellow off
 * it, leaving primary colour at the emphasis weight (4b-B).
 */
function markMatch(
  text: string,
  match: MasterNodeTreeSearchResult['match'],
  field: 'name' | 'partNumber',
): ReactNode {
  if (!match || match.field !== field) return text
  return (
    <>
      {text.slice(0, match.start)}
      <mark>{text.slice(match.start, match.end)}</mark>
      {text.slice(match.end)}
    </>
  )
}

export interface MasterNodeTreeRailSearchProps {
  /** Drawn right of the field (the view adjuster, 4a-A). */
  children?: ReactNode
  /** The Surface's hand on the field, so `/` from the stage can focus it. */
  inputRef?: RefObject<HTMLInputElement | null>
  onChoose: (result: MasterNodeTreeSearchResult, focusOrigin?: HTMLElement | null) => void
  /** Down with no list open: the keyboard goes to the tree's roving row (Y12). */
  onEnterTree: () => void
  onQueryChange: (query: string) => void
  query: string
  results: readonly MasterNodeTreeSearchResult[]
}

/**
 * The rail's search field and its results, a combobox and its listbox (Y11).
 * The keyboard stays in the field: Down and Up light one result (shared with
 * the pointer), Enter takes it. Escape is one layer (Y13): with the list open
 * it closes the list and keeps the text; with it closed the key passes on,
 * unprevented, to the side card, the drawer or the focused path.
 */
export function MasterNodeTreeRailSearch({
  children,
  inputRef,
  onChoose,
  onEnterTree,
  onQueryChange,
  query,
  results,
}: MasterNodeTreeRailSearchProps) {
  // Escape closes the list and keeps the text (DNA 0.28). Holding the query it
  // was pressed on, rather than a bare boolean, is the reset: the next
  // keystroke makes the two differ and the list is back.
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null)
  const open = Boolean(query.trim()) && dismissedQuery !== query
  // The lit result, -1 for none; a new query starts with none lit.
  const [active, setActive] = useState({ query, index: -1 })
  if (active.query !== query) setActive({ query, index: -1 })
  const lit = open && active.query === query && active.index < results.length
    ? active.index
    : -1
  const light = (index: number) => setActive({ query, index })

  // A passed-on Escape (list closed) leaves the key unprevented, so the
  // native `type="search"` clear runs and fires `onChange('')` right after:
  // that one change is ignored, and the controlled field keeps its text.
  const escapeClear = useRef(false)

  // The lit result scrolls inside the list only, never the rail.
  const listRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || lit < 0) return
    const option = list.ownerDocument.getElementById(optionId(lit))
    if (!option) return
    const pad = 4
    if (option.offsetTop < list.scrollTop) {
      list.scrollTop = option.offsetTop - pad
    } else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight + pad
    }
  }, [lit])

  return (
    <div className="mnt-browse-rail__tools">
      <label className="k-field-frame mnt-browse-rail__search">
        <span className="sr-only">Search parts</span>
        <KyumiIcon name="search" />
        <input
          aria-activedescendant={lit >= 0 ? optionId(lit) : undefined}
          aria-autocomplete="list"
          aria-controls={RESULTS_ID}
          aria-expanded={open}
          onChange={(event) => {
            const value = event.currentTarget.value
            if (escapeClear.current && value === '') return
            onQueryChange(value)
          }}
          onKeyDown={(event) => {
            // Enter takes the lit result, else the first, the same act as
            // clicking it; with no match it does nothing (R341).
            if (event.key === 'Enter') {
              const pick = open ? results[lit >= 0 ? lit : 0] : undefined
              if (!pick) return
              event.preventDefault()
              onChoose(pick, event.currentTarget)
              return
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (open && results.length > 0) {
                event.preventDefault()
                light(event.key === 'ArrowDown'
                  ? Math.min(results.length - 1, lit + 1)
                  // Up from the first leaves none lit.
                  : Math.max(-1, lit - 1))
                return
              }
              if (event.key === 'ArrowDown' && !open) {
                event.preventDefault()
                onEnterTree()
              }
              return
            }
            if (event.key !== 'Escape') return
            if (open) {
              // The list is one layer: claimed, and the native clear stopped.
              event.preventDefault()
              setDismissedQuery(query)
              return
            }
            // Passed on: no preventDefault, no stopPropagation.
            escapeClear.current = true
            const input = event.currentTarget
            const done = () => {
              escapeClear.current = false
              input.removeEventListener('keyup', done)
            }
            input.addEventListener('keyup', done)
            input.ownerDocument.defaultView?.requestAnimationFrame(done)
          }}
          placeholder="Search parts"
          ref={inputRef}
          role="combobox"
          type="search"
          value={query}
        />
        {/* Decoration, and hidden: the field is already named "Search parts",
            and the label's text is where that name comes from. */}
        {query ? null : (
          <kbd aria-hidden="true" className="mnt-browse-rail__kbd">/</kbd>
        )}
      </label>

      {children}

      {open ? (
        <div
          aria-label="Search results"
          className="mnt-browse-search-results"
          id={RESULTS_ID}
          ref={listRef}
          role="listbox"
        >
          {results.length > 0 ? (
            <p className="mnt-browse-search-results__count">
              {results.length}
              {results.length === 1 ? ' match' : ' matches'}
            </p>
          ) : null}
          {results.map((result, index) => (
            <button
              aria-label={result.accessibleLabel}
              aria-selected={index === lit}
              className="mnt-browse-search-results__option"
              id={optionId(index)}
              key={resultKey(result)}
              onClick={(event) => onChoose(result, event.currentTarget)}
              // The keyboard stays in the field.
              onPointerDown={(event) => event.preventDefault()}
              onPointerMove={() => {
                if (index !== lit) light(index)
              }}
              role="option"
              tabIndex={-1}
              type="button"
            >
              <MasterNodeTreeKindGlyph kind={result.card.nodeKind} />
              <span className="mnt-browse-search-results__identity">
                <span className="mnt-browse-search-results__name">
                  {markMatch(result.card.definition.name, result.match, 'name')}
                </span>
                {result.card.definition.partNumber ? (
                  <span className="mnt-browse-search-results__number">
                    {markMatch(
                      result.card.definition.partNumber,
                      result.match,
                      'partNumber',
                    )}
                  </span>
                ) : null}
              </span>
              {result.card.definition.revisionNumber != null ? (
                <span className="mnt-browse-search-results__revision">
                  Rev {result.card.definition.revisionNumber}
                </span>
              ) : null}
            </button>
          ))}
          {results.length === 0 ? (
            <>
              <p className="mnt-browse-search-results__empty">No part matches.</p>
              <button
                className="mnt-browse-search-results__clear"
                onClick={() => onQueryChange('')}
                type="button"
              >
                Clear search
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
