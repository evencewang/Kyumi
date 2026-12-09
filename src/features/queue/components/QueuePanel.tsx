import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { KyumiButton, KyumiRow } from '@/components/ui/kyumi-actions'
import { KyumiEmptyState, KyumiSkeleton } from '@/components/ui/kyumi-content'
import { KyumiIcon } from '@/design-system'

import { queueRowWords } from '../lib/queue-row'
import type { QueueRow, QueueTabKey } from '../queue-runtime-client'
import { useQueue, type QueueTabView } from '../use-queue'

import '../queue.css'

/**
 * The Queue page: two labelled panels and their rows, and nothing else. No
 * panel menu, no full view, no Create, no scope or display menu (R57, R58).
 * Mentions are not here: they live in the Activity Inbox. The press is
 * 30-queue F4's.
 */

const PANELS: ReadonlyArray<{ key: QueueTabKey; label: string }> = [
  { key: 'waiting_on_me', label: 'Waiting on me' },
  { key: 'i_asked_for', label: 'I asked for' },
]

/** The tab's own quiet line when it is empty beside a full one (R96, R98). */
const EMPTY_LINE: Record<QueueTabKey, string> = {
  i_asked_for: 'Nothing you asked for.',
  waiting_on_me: 'Nothing waiting on you.',
}

/**
 * A legacy tab link now targets its corresponding visible panel. A link to
 * the mentions tab names no panel any more, so it focuses none.
 */
const URL_TAB: Record<QueueTabKey, string> = {
  i_asked_for: 'asked',
  waiting_on_me: 'waiting',
}

const PANEL_FOR_URL = new Map(PANELS.map(({ key }) => [URL_TAB[key], key]))

const SKELETON_ROWS = [0, 1]

function panelClass(key: QueueTabKey) {
  return `k-queue-panel k-queue-panel--${key}`
}

function QueueEmptyLine({ children }: { children: string }) {
  return <p className="k-queue-empty-line">{children}</p>
}

/**
 * The prototype's row skeleton at the real row's height: the real row's
 * leading glyph slot held empty, then the words' bar, the avatar and the
 * trailing time, so nothing moves when the rows land.
 */
function QueueSkeletonRows() {
  return (
    <div aria-busy="true" className="k-queue-rows">
      {SKELETON_ROWS.map((n) => (
        <div className="k-queue-skeleton-row" key={n}>
          {/* The glyph slot at its own width, drawn empty: the words' bar
              starts where the row's title will (smoothness 16). */}
          <span aria-hidden="true" className="k-queue-skeleton-glyph" />
          <KyumiSkeleton className="k-queue-skeleton-lines" />
          <KyumiSkeleton className="k-queue-skeleton-avatar" />
          <KyumiSkeleton className="k-queue-skeleton-time" />
        </div>
      ))}
    </div>
  )
}

/**
 * A loading panel keeps the final heading and list geometry in place. The
 * two instances still share the one Queue request.
 */
function QueueLoadingPanel({ panelKey, label }: { panelKey: QueueTabKey; label: string }) {
  const headingId = `queue-panel-${panelKey}-heading`
  return (
    <section
      aria-busy="true"
      aria-labelledby={headingId}
      className={panelClass(panelKey)}
    >
      <h2 className="k-queue-panel-heading" id={headingId}>{label}</h2>
      <div className="k-queue-panel-scroll">
        <QueueSkeletonRows />
      </div>
    </section>
  )
}

/**
 * The prototype's leading glyph on every row, each one an ask: the
 * revision stack of `approval-row.html`. It is not in the shipped v1.9 set
 * and the set is locked, so it stays local to the Queue the way the side
 * card keeps its own (`side-card/components/SideCardGlyphs.tsx`).
 */
function QueueStackGlyph() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path d="M6.27 2.21Q7.99 1.35 9.7 2.21L13.95 4.33Q15.67 5.19 13.95 6.05L9.7 8.17Q7.99 9.03 6.27 8.17L2.02 6.05Q0.31 5.19 2.02 4.33z" />
      <path d="M2 6.8 7.37 9.49Q8 9.8 8.63 9.49L14 6.8a.85.85 0 0 1 0 1.7L9.07 10.96Q8 11.5 6.93 10.96L2 8.5a.85.85 0 0 1 0-1.7z" />
      <path d="M2 9.4 7.37 12.09Q8 12.4 8.63 12.09L14 9.4a.85.85 0 0 1 0 1.7L9.07 13.56Q8 14.1 6.93 13.56L2 11.1a.85.85 0 0 1 0-1.7z" />
    </svg>
  )
}

function QueueRowButton({
  busy,
  onPress,
  row,
}: {
  busy: boolean
  onPress?: (row: QueueRow) => void
  row: QueueRow
}) {
  const words = queueRowWords(row)
  return (
    // The pressed row waits in the app's own busy rung, and a second press on
    // it turns back where the person can see why (smoothness 1, code 10).
    <KyumiRow
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      aria-label={words.name}
      className="k-queue-row"
      onClick={() => {
        if (busy) return
        onPress?.(row)
      }}
    >
      {/* The prototype's glyph leads every row: each one is an ask. */}
      <span aria-hidden="true" className="k-queue-row-glyph">
        <QueueStackGlyph />
      </span>
      <span className="k-queue-row-lines">
        {/* Both lines cut at the ellipsis, so both carry what they cut
            (smoothness 17). No new words: the row's own. */}
        <span className="k-queue-row-title" title={words.title}>{words.title}</span>
        {words.subLine === null ? null : (
          <span className="k-queue-row-sub" title={words.subLine}>{words.subLine}</span>
        )}
      </span>
      {words.tag === null ? null : <span className="k-queue-row-tag">{words.tag}</span>}
      <span aria-hidden="true" className="k-queue-row-avatar" title={words.personName}>
        {words.avatarLetters}
      </span>
      {/* The slot holds its width whatever the unit, so the avatar column
          does not move between rows or panels (smoothness 16). */}
      <span aria-hidden="true" className="k-queue-row-time">{words.time}</span>
    </KyumiRow>
  )
}

/** A place in the list: the row that stands there, or the gap it left. */
type QueueSlot = { id: string; row: QueueRow | null }

function slotsOf(rows: readonly QueueRow[]): QueueSlot[] {
  return rows.map((row) => ({ id: row.id, row }))
}

function heldSlots(
  current: readonly QueueSlot[],
  rows: readonly QueueRow[],
): readonly QueueSlot[] {
  const fresh = slotsOf(rows)
  const byId = new Map(rows.map((row) => [row.id, row] as const))
  const known = new Set(current.map((slot) => slot.id))
  return [
    ...current.map((slot) => ({ id: slot.id, row: byId.get(slot.id) ?? null })),
    ...fresh.filter((slot) => !known.has(slot.id)),
  ]
}

/**
 * The list as it is drawn (smoothness 10). While the pointer is over it a
 * row that goes leaves its space behind, so the rows below do not slide up
 * under the cursor and the next press lands on the ask it was aimed at. The
 * pointer leaving is what ends the hold, so there is no timer to tune and
 * nothing for reduced motion to answer for.
 */
function useQueueSlots(rows: readonly QueueRow[], hold: boolean): readonly QueueSlot[] {
  // The served rows' identity in one string, so the effect runs when the
  // list really changed and not on every render of a fresh array.
  const served = rows.map((row) => row.id).join('\n')
  // The rows as served, kept where the effect below can read them without
  // running again on each fresh array the view builds.
  const latest = useRef(rows)
  useEffect(() => { latest.current = rows })
  const [slots, setSlots] = useState<readonly QueueSlot[]>(() => slotsOf(rows))
  useEffect(() => {
    setSlots((current) => {
      const fresh = slotsOf(latest.current)
      const same = current.length === fresh.length
        && current.every((slot, at) => slot.id === fresh[at]!.id && slot.row === fresh[at]!.row)
      if (same) return current
      if (!hold) return fresh
      return heldSlots(current, latest.current)
    })
  }, [hold, served])
  // The served rows participate in this render even during a pointer hold,
  // so a restored page exists before the parent layout effect applies its
  // saved scroll place. The held slots still retain gaps for rows that left.
  return hold ? heldSlots(slots, rows) : slotsOf(rows)
}

function QueueTabRows({
  empty,
  loadingMore,
  onPress,
  onShowMore,
  pressingRowId,
  view,
}: {
  empty: string | null
  loadingMore: boolean
  onPress?: (row: QueueRow) => void
  onShowMore: () => void
  pressingRowId: string | null
  view: QueueTabView
}) {
  const [under, setUnder] = useState(false)
  const slots = useQueueSlots(view.rows, under)
  // Empty is the served total, not the rows loaded.
  if (empty !== null) return <QueueEmptyLine>{empty}</QueueEmptyLine>
  return (
    <div
      className="k-queue-rows"
      onPointerEnter={() => { setUnder(true) }}
      onPointerLeave={() => { setUnder(false) }}
    >
      {slots.map((slot) => (slot.row === null ? (
        <span aria-hidden="true" className="k-queue-row-gap" key={slot.id} />
      ) : (
        <QueueRowButton
          busy={slot.id === pressingRowId}
          key={slot.id}
          onPress={onPress}
          row={slot.row}
        />
      )))}
      {view.nextCursor === null ? null : (
        <KyumiButton
          aria-busy={loadingMore || undefined}
          className="k-queue-more"
          disabled={loadingMore}
          onClick={onShowMore}
          variant="ghost"
        >
          Show more
        </KyumiButton>
      )}
    </div>
  )
}

export function QueuePanel({
  onPress,
  pressingRowId = null,
}: {
  onPress?: (row: QueueRow) => void
  pressingRowId?: string | null
}) {
  const queue = useQueue()
  const [params] = useSearchParams()
  const asked = params.get('tab')
  const target = asked === null ? undefined : PANEL_FOR_URL.get(asked)

  const sections = useRef<Partial<Record<QueueTabKey, HTMLElement | null>>>({})
  const scrollers = useRef<Partial<Record<QueueTabKey, HTMLDivElement | null>>>({})
  const restoredVersion = useRef<Partial<Record<QueueTabKey, number>>>({})
  const restoredScope = useRef(queue.restoration.scope)
  const focusedTarget = useRef<QueueTabKey | null>(null)

  const rowCounts = PANELS.map(({ key }) => queue.tabs[key].rows.length).join(':')
  useLayoutEffect(() => {
    if (restoredScope.current !== queue.restoration.scope) {
      restoredScope.current = queue.restoration.scope
      restoredVersion.current = {}
    }
    if (queue.counts === null) return
    for (const { key } of PANELS) {
      const restoration = queue.restoration.panels[key]
      if (!restoration.ready || restoredVersion.current[key] === restoration.version) continue
      const panel = scrollers.current[key]
      if (!panel) continue
      panel.scrollTop = restoration.scroll
      restoredVersion.current[key] = restoration.version
    }
  }, [queue.counts, queue.restoration, rowCounts])

  useLayoutEffect(() => {
    if (queue.counts === null) return
    if (target === undefined) {
      focusedTarget.current = null
      return
    }
    if (focusedTarget.current === target) return
    const section = sections.current[target]
    if (!section) return
    focusedTarget.current = target
    section.focus({ preventScroll: true })
  }, [queue.counts, target])

  const counts = queue.counts

  if (counts === null) {
    // The error page is for a read with nothing to show: a background refetch
    // that fails while rows are already up keeps the rows. A Retry is shown
    // on the button itself, with the page it failed on still standing.
    if (queue.isError) {
      return (
        <div className="k-queue k-queue--failed">
          <KyumiEmptyState
            action={
              <KyumiButton
                aria-busy={queue.isFetching || undefined}
                disabled={queue.isFetching}
                onClick={() => { void queue.retry() }}
                variant="primary"
              >
                Retry
              </KyumiButton>
            }
            description="We couldn’t reach it. That is not the same as having nothing to do."
            icon={<KyumiIcon name="queue" />}
            title="Couldn’t load your queue"
          />
        </div>
      )
    }
    // No count is known yet, so both final panel shapes stand in place with
    // no counts and two row skeletons apiece.
    return (
      <div className="k-queue">
        <div className="k-queue-panels">
          {PANELS.map(({ key, label }) => (
            <QueueLoadingPanel key={key} label={label} panelKey={key} />
          ))}
        </div>
      </div>
    )
  }

  const countFor = (key: QueueTabKey) => (
    key === 'waiting_on_me' ? counts.waitingOnMe : counts.iAskedFor
  )

  return (
    <div className="k-queue">
      <div className="k-queue-panels">
        {PANELS.map(({ key, label }) => {
          const count = countFor(key)
          const headingId = `queue-panel-${key}-heading`
          return (
            <section
              aria-labelledby={headingId}
              className={panelClass(key)}
              data-queue-panel={key}
              key={key}
              ref={(node) => { sections.current[key] = node }}
              tabIndex={-1}
            >
              <h2
                aria-label={count === 0 ? label : `${label} ${count}`}
                className="k-queue-panel-heading"
                id={headingId}
              >
                {label}
                <span className="k-queue-panel-count">{count === 0 ? null : count}</span>
              </h2>
              <div
                className="k-queue-panel-scroll"
                onScroll={(event) => {
                  const restoration = queue.restoration.panels[key]
                  // History/browser scroll events can arrive while this
                  // panel is still rebuilding. They are not a new chosen
                  // place and must not replace the saved target before it is
                  // applied to the complete list.
                  if (!restoration.ready
                    || restoredVersion.current[key] !== restoration.version) return
                  queue.rememberScroll(key, event.currentTarget.scrollTop)
                }}
                ref={(node) => { scrollers.current[key] = node }}
              >
                <QueueTabRows
                  empty={count === 0 ? EMPTY_LINE[key] : null}
                  loadingMore={queue.loadingMore[key]}
                  onPress={onPress}
                  onShowMore={() => { void queue.loadMore(key) }}
                  pressingRowId={pressingRowId}
                  view={queue.tabs[key]}
                />
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
