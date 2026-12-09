import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'

import { KyumiIcon } from '@/design-system'

import type { MasterNodeTreeRevisionRoute } from '../../side-card/types'

/** One row of the hopper: a release of the node, listed newest first. */
export interface MasterNodeTreeRevisionHopperEntry {
  nodeId: string
  revisionNumber: number
  /** The release date, else the node's creation date (ISO 8601); empty when neither is known. */
  date: string
  /** The revision's note, read under its tag and searched (prototype R33). */
  note?: string | null
  isCurrent: boolean
  route: MasterNodeTreeRevisionRoute
}

/** One of the node's open drafts, listed above the revisions (10-drafts F3). */
export interface MasterNodeTreeRevisionHopperDraft {
  id: string
  /** "2 › 3", or "2 › next". */
  pair: string
  /** The draft's name, read between the pair and the standing and searched; none when unnamed (03a). */
  name: string | null
  /** "You · 2h", "Alex · Tue", or "In review". */
  standing: string
}

export interface MasterNodeTreeRevisionHopperProps {
  /** The revision the card displays; its row opens marked. */
  currentRevisionNumber: number | null
  entries: readonly MasterNodeTreeRevisionHopperEntry[]
  drafts?: readonly MasterNodeTreeRevisionHopperDraft[]
  /** The draft the card shows: its row opens marked instead. */
  shownDraftId?: string | null
  /** The rows are on their way: one quiet "Loading" row, and no count yet. */
  loading?: boolean
  id: string
  /** `closing` keeps the layer mounted through the reverse of its open transition. */
  state: 'open' | 'closing'
  /** Esc or Tab: close without committing. */
  onClose: () => void
  onCommit: (entry: MasterNodeTreeRevisionHopperEntry) => void
  onCommitDraft?: (draftId: string) => void
  /** The closing transition has run; the card unmounts the layer. */
  onExited: () => void
  /** A hovered row previews its exact revision on the card; null clears it. */
  onPreview: (entry: MasterNodeTreeRevisionHopperEntry | null) => void
}

type HopperRow =
  | { kind: 'draft'; key: string; draft: MasterNodeTreeRevisionHopperDraft; text: string }
  | { kind: 'revision'; key: string; entry: MasterNodeTreeRevisionHopperEntry; tag: string; date: string; text: string }

/** `YYYY/MM/DD` in UTC, the calendar the side card's history uses. */
function revisionDate(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${date.getUTCFullYear()}/${month}/${day}`
}

/** "3 revisions", or "1 of 3 revisions" while the search narrows them. */
function countOf(shown: number, total: number, one: string, many: string, filtered: boolean): string {
  const noun = total === 1 ? one : many
  return filtered ? `${shown} of ${total} ${noun}` : `${total} ${noun}`
}

/**
 * The head's count: "2 revisions · 2 drafts" once the node has drafts (the
 * words' head, prototype R33), else "3 revisions"; a search reads each as
 * "1 of 3 revisions".
 */
function hopperCount(
  shown: { revisions: number; drafts: number },
  total: { revisions: number; drafts: number },
  filtered: boolean,
): string {
  const revisions = countOf(shown.revisions, total.revisions, 'revision', 'revisions', filtered)
  if (total.drafts === 0) return revisions
  const drafts = countOf(shown.drafts, total.drafts, 'draft', 'drafts', filtered)
  return total.revisions > 0 ? `${revisions} · ${drafts}` : drafts
}

/** The longest transition the layer declares, so the closing state can outlive it. */
function longestTransitionMs(element: HTMLElement): number {
  const view = element.ownerDocument.defaultView
  if (!view) return 0
  return view.getComputedStyle(element).transitionDuration
    .split(',')
    .reduce((longest, value) => {
      const trimmed = value.trim()
      const number = Number.parseFloat(trimmed)
      if (Number.isNaN(number)) return longest
      return Math.max(longest, trimmed.endsWith('ms') ? number : number * 1000)
    }, 0)
}

/**
 * The rev drop-down (3C-a1 to 3C-a15; 10-drafts F3, prototype R33): every open
 * draft first, newest first, then a "Revisions · n" header when both groups
 * show, then the releases newest first, each with its note and date. The
 * search reads a draft row by its pair and starter, a revision row by its
 * tag, note and date.
 */
export function MasterNodeTreeRevisionHopper({
  currentRevisionNumber,
  entries,
  drafts = [],
  shownDraftId = null,
  loading = false,
  id,
  state,
  onClose,
  onCommit,
  onCommitDraft,
  onExited,
  onPreview,
}: MasterNodeTreeRevisionHopperProps) {
  const layerRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = `${id}-list`
  const [query, setQuery] = useState('')
  const [placement, setPlacement] = useState<'below' | 'above'>('below')
  // The mark starts on the draft or the revision the card displays, once the
  // rows are there, and moves with the arrow keys.
  const firstMark = () => (
    shownDraftId && drafts.some((draft) => draft.id === shownDraftId)
      ? `draft:${shownDraftId}`
      : entries.find((entry) => entry.revisionNumber === currentRevisionNumber)?.nodeId
        ?? (drafts[0] ? `draft:${drafts[0].id}` : entries.at(0)?.nodeId)
        ?? null
  )
  const [markedKey, setMarkedKey] = useState<string | null>(firstMark)
  if (markedKey === null && !loading && (entries.length > 0 || drafts.length > 0)) setMarkedKey(firstMark())

  const draftRows = useMemo<HopperRow[]>(() => drafts.map((draft) => ({
    kind: 'draft',
    key: `draft:${draft.id}`,
    draft,
    text: `Draft ${draft.pair} ${draft.name?.trim() ?? ''} ${draft.standing}`.toLowerCase(),
  })), [drafts])
  const revisionRows = useMemo<HopperRow[]>(() => entries.map((entry) => {
    const tag = `Rev ${entry.revisionNumber}`
    const date = revisionDate(entry.date)
    return {
      kind: 'revision',
      key: entry.nodeId,
      entry,
      tag,
      date,
      text: `${tag} ${entry.note ?? ''} ${date}`.toLowerCase(),
    }
  }), [entries])
  const needle = query.trim().toLowerCase()
  const visibleDrafts = needle ? draftRows.filter((row) => row.text.includes(needle)) : draftRows
  const visibleRevisions = needle ? revisionRows.filter((row) => row.text.includes(needle)) : revisionRows
  const visible = [...visibleDrafts, ...visibleRevisions]
  const grouped = visibleDrafts.length > 0 && visibleRevisions.length > 0
  const markedIndex = visible.findIndex((row) => row.key === markedKey)
  const activeIndex = markedIndex >= 0 ? markedIndex : visible.length > 0 ? 0 : -1
  const activeRow = activeIndex >= 0 ? visible[activeIndex] : undefined
  const optionId = (key: string) => `${listId}-${key.replace(/[^A-Za-z0-9_-]/g, '-')}`
  const groupId = `${listId}-revisions`
  // Spoken words for both groups once the node has drafts.
  const withDrafts = draftRows.length > 0

  // The field takes focus on open. The stage clips its overflow, so a plain
  // focus would scroll it to a layer running past its edge and shift every
  // card and overlay on it; only the camera moves the stage.
  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  // No room below: the layer would run past the stage's viewport, so it hangs
  // off the card's top edge instead. Measured as the layer attaches, in the
  // commit and before the first paint, so it never shows a frame below first.
  const attachLayer = useCallback((layer: HTMLDivElement | null) => {
    layerRef.current = layer
    const stage = layer?.closest('.k-mnt-stage')
    if (!layer || !stage) return
    if (layer.getBoundingClientRect().bottom > stage.getBoundingClientRect().bottom) {
      setPlacement('above')
    }
  }, [])

  // The reverse of the open transition runs on data-state="closing"; the layer
  // leaves once it has. Reduced motion declares no duration, so it leaves at once.
  useEffect(() => {
    if (state !== 'closing') return undefined
    const layer = layerRef.current
    const timer = window.setTimeout(onExited, layer ? longestTransitionMs(layer) : 0)
    return () => window.clearTimeout(timer)
  }, [onExited, state])

  const commit = (row: HopperRow) => {
    if (row.kind === 'draft') onCommitDraft?.(row.draft.id)
    else onCommit(row.entry)
  }

  const moveMark = (delta: number) => {
    if (visible.length === 0) return
    const next = Math.min(visible.length - 1, Math.max(0, activeIndex + delta))
    const row = visible[next]
    if (!row) return
    setMarkedKey(row.key)
    document.getElementById(optionId(row.key))?.scrollIntoView?.({ block: 'nearest' })
  }

  // These keys are the layer's alone: while it is open none of them may reach
  // the stage's Esc drag-cancel or any canvas shortcut.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault()
        event.stopPropagation()
        moveMark(event.key === 'ArrowDown' ? 1 : -1)
        break
      case 'Enter':
        event.preventDefault()
        event.stopPropagation()
        if (activeRow) commit(activeRow)
        break
      case 'Escape':
      case 'Tab':
        event.preventDefault()
        event.stopPropagation()
        onClose()
        break
      default:
        break
    }
  }

  const renderRow = (row: HopperRow, index: number) => (
    <div
      aria-selected={index === activeIndex}
      className="k-mnt-revision-hopper__row"
      data-kind={row.kind}
      id={optionId(row.key)}
      key={row.key}
      onClick={() => commit(row)}
      onPointerEnter={() => onPreview(row.kind === 'revision' ? row.entry : null)}
      onPointerLeave={() => onPreview(null)}
      role="option"
    >
      {row.kind === 'draft' ? (
        <>
          <span className="k-mnt-revision-hopper__tag">Draft</span>
          <span className="k-mnt-revision-hopper__pair">{row.draft.pair}</span>
          {row.draft.name?.trim() ? (
            <span className="k-mnt-revision-hopper__note" title={row.draft.name.trim()}>{row.draft.name.trim()}</span>
          ) : null}
          <span className="k-mnt-revision-hopper__standing">{row.draft.standing}</span>
        </>
      ) : (
        <>
          <span className="k-mnt-revision-hopper__tag">{row.tag}</span>
          {row.entry.note?.trim() ? (
            <span className="k-mnt-revision-hopper__note" title={row.entry.note.trim()}>{row.entry.note.trim()}</span>
          ) : null}
          {row.date ? <span className="k-mnt-revision-hopper__date">{row.date}</span> : null}
        </>
      )}
    </div>
  )

  return (
    <div
      aria-hidden={state === 'closing' || undefined}
      className="k-mnt-revision-hopper"
      data-placement={placement}
      data-state={state}
      id={id}
      inert={state === 'closing' || undefined}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => event.stopPropagation()}
      ref={attachLayer}
    >
      <div className="k-mnt-revision-hopper__head">
        <KyumiIcon className="k-mnt-revision-hopper__glyph" name="search" />
        <input
          aria-activedescendant={activeRow ? optionId(activeRow.key) : undefined}
          aria-controls={listId}
          aria-label={withDrafts ? 'Search drafts and revisions' : 'Search rev or date'}
          autoComplete="off"
          className="k-mnt-revision-hopper__field"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search rev or date"
          ref={inputRef}
          spellCheck={false}
          type="text"
          value={query}
        />
        {query ? (
          <button
            aria-label="Clear search"
            className="k-mnt-revision-hopper__clear"
            onClick={() => {
              setQuery('')
              inputRef.current?.focus({ preventScroll: true })
            }}
            type="button"
          >
            <KyumiIcon name="close" />
          </button>
        ) : null}
        <span className="k-mnt-revision-hopper__count">
          {loading ? null : hopperCount(
            { revisions: visibleRevisions.length, drafts: visibleDrafts.length },
            { revisions: revisionRows.length, drafts: draftRows.length },
            needle !== '',
          )}
        </span>
      </div>
      <div className="k-mnt-revision-hopper__scroll">
        <div
          aria-label={withDrafts ? 'Drafts and revisions' : 'Revisions'}
          className="k-mnt-revision-hopper__list"
          id={listId}
          role="listbox"
        >
          {grouped ? (
            <>
              <div aria-label="Drafts" role="group">
                {visibleDrafts.map((row, index) => renderRow(row, index))}
              </div>
              <div aria-labelledby={groupId} role="group">
                <div className="k-mnt-revision-hopper__group" id={groupId}>
                  Revisions · {visibleRevisions.length}
                </div>
                {visibleRevisions.map((row, index) => renderRow(row, visibleDrafts.length + index))}
              </div>
            </>
          ) : (
            <>
              {visibleDrafts.map((row, index) => renderRow(row, index))}
              {visibleRevisions.map((row, index) => renderRow(row, visibleDrafts.length + index))}
            </>
          )}
        </div>
        {loading ? (
          <div className="k-mnt-revision-hopper__empty" role="status">Loading</div>
        ) : visible.length === 0 ? (
          <div className="k-mnt-revision-hopper__empty">no match</div>
        ) : null}
      </div>
    </div>
  )
}
