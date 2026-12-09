import { useLayoutEffect, useRef } from 'react'

import type { CadIssueListState } from '@/features/cad-viewer-pins'

import { KyumiIcon } from '@/design-system'

import { focusListReturn } from '../../issue-detail/issue-focus'
import { viewerIssueTile } from '../lib/viewer-issue-tile'
import { capitalize, clearedIssueListFilters, issueListFiltered } from '../../issue-detail/issue-list-options'
import { SEVERITIES } from '../../issue-detail/issue-tag-options'
import { IssueListControls, IssueListNoMatch, IssueListSwitch } from '../../issue-detail/IssueListControls'
import type { ViewerIssueListSession } from '../use-viewer-issue-list'
import type { ViewerIssueDiscussionSession } from '../../issue-detail/use-selected-issue'
import type { ViewerPinMutationController } from '../use-viewer-pin-mutations'
import { bareRelativeTime, bareShortName } from '../../side-card/lib/collaborators'
import { issueIsUnread, issuePin } from '../../side-card/lib/issue-mark'
import { IssueTileGlyph } from '../../side-card/components/IssueKindGlyph'
import { issueSeverityLabel } from '../../side-card/lib/severity'
import type { LabRaisedFrom } from '../../issue-detail/use-lab-raised-from'
import { ViewerIssueDetail } from './ViewerIssueDetail'

type ViewerIssueRow = ViewerIssueListSession['issues'][number]

/** The tile's pin mark, after the title, as on the canvas (EF1). */
function ViewerIssueRowPin({ issue }: { issue: ViewerIssueRow }) {
  if (!issuePin(issue)) return null
  return <span aria-hidden="true" className="k-mnt-side-card__tile-mark" data-mark="pin">
    <svg fill="currentColor" focusable="false" viewBox="0 0 16 16">
      <path fillRule="evenodd" d="M8 1.4a4.3 4.3 0 0 0-4.3 4.3c0 3.1 4.3 8.9 4.3 8.9s4.3-5.8 4.3-8.9A4.3 4.3 0 0 0 8 1.4zm0 2.5a1.85 1.85 0 1 1 0 3.7 1.85 1.85 0 0 1 0-3.7z" />
    </svg>
  </span>
}

/**
 * An unread tile's word for its name; the tile shows it with its teal rim
 * and tint (G5c, d 4, 1C), with no dot.
 */
function ViewerIssueRowUnread({ issue }: { issue: ViewerIssueRow }) {
  if (!issueIsUnread(issue)) return null
  return <span className="sr-only">Unread</span>
}

/** "Kind · Author · time", the author a bare short name as the canvas tile has it. */
function viewerIssueByline(issue: ViewerIssueRow) {
  const name = (issue.author?.full_name ?? issue.author_display_name ?? '').trim()
  const raised = bareRelativeTime(issue.created_at)
  return [capitalize(issue.thread_type), name ? bareShortName(name) : 'Someone', raised]
    .filter(Boolean).join(' · ')
}

/** "N replies · N tasks", each part only when it is not zero. */
function viewerIssueCounts(issue: ViewerIssueRow) {
  const replies = issue.message_count ?? 0
  const tasks = (issue.task_counts?.open ?? 0) + (issue.task_counts?.completed ?? 0)
    + (issue.task_counts?.scrapped ?? 0)
  return [
    replies ? `${replies} ${replies === 1 ? 'reply' : 'replies'}` : null,
    tasks ? `${tasks} ${tasks === 1 ? 'task' : 'tasks'}` : null,
  ].filter(Boolean).join(' · ')
}

/**
 * The lab viewer's own 3D list on a 3D screen (the pin wiring 5.11; D7 "The 3D issue list", 14.1): the lab's IT1
 * tiles, "Pinned on rev N" and the "Not pinned" fold drawn by the package's `renderIssueList` into the element given
 * to `mount`, under the app's bucket tabs and filters, which drive it.
 */
export interface ViewerLabIssueList {
  /** Stable: the list draws into this element; null takes it away. */
  mount(el: HTMLElement | null): void
  /** The list as last read: its tab counts (every Issue per bucket, 39 X1A) and whether a search hides all. */
  state: CadIssueListState | null
  /** Card 5.31 (R6-2): the failed frame's Retry: the list and the model's pins read again. */
  retry?: () => void
}

/** The lab's list drawn into its own box, mounted with it and taken away with it. */
function LabIssueListSlot({ hidden = false, mount }: { hidden?: boolean; mount: ViewerLabIssueList['mount'] }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    mount(box.current)
    return () => mount(null)
  }, [mount])
  return <div className="mnt-viewer-issue-list__lab" data-lab-issue-list="" hidden={hidden} ref={box} />
}

/**
 * Card 5.31 (R6-2): what the lab's list cannot say itself. Until its first answer the list is loading, not empty (M5),
 * and a read that failed or timed out says so with a Retry, in the app's own list's words, never "No issues yet".
 */
function LabIssueListState({ labList }: { labList: ViewerLabIssueList }) {
  const state = labList.state
  if (state?.failed && !state.loading) {
    return <div className="mnt-viewer-issue-list__state" role="alert">
      Issues could not be loaded. {labList.retry ? <button className="k-button k-button--secondary"
        onClick={labList.retry} type="button">Retry</button> : null}</div>
  }
  if (state && !state.read) return <p className="mnt-viewer-issue-list__state" role="status">Loading issues…</p>
  return null
}

export function ViewerIssueListContent({
  carryRevision = null, noModel = false, session, discussion, pinController, labList = null, onDeleteIssue,
  raisedFrom = null,
}: {
  /** The revision a carried Issue moves to, when the host knows it (d 9A). */
  carryRevision?: number | null
  /** The no-model 3D view (card 4.3b): the Open empty line reads "No issues yet." (PK1 A, 47.3). */
  noModel?: boolean
  session: ViewerIssueListSession
  discussion?: ViewerIssueDiscussionSession
  pinController?: ViewerPinMutationController
  /** On a 3D screen, the lab's own list in place of the app's tiles (5.11). */
  labList?: ViewerLabIssueList | null
  /** On a 3D screen, the opened Issue's "…" Delete through the lab viewer's delete, as the tile's trash (5.12). */
  onDeleteIssue?: (issueId: string) => Promise<boolean>
  /** On a 3D screen, the opened Issue's "Raised from {name}" line (5.13), or null. */
  raisedFrom?: LabRaisedFrom | null
}) {
  const { bucket, setBucket, filters, setFilters, issues, selected, selectedExcluded } = session
  // The tabs count every Issue of each bucket on a 3D screen (39 X1A: the lab list's bucket counts), the app's own
  // pinned counts elsewhere.
  const counts = labList ? labList.state?.counts ?? session.counts : session.counts
  // Whether the rows on show were read narrowed: by the sent title, not the
  // one still being typed (M7).
  const hasFilters = issueListFiltered(session.readFilters ?? filters)
  const searchRef = useRef<HTMLInputElement>(null)
  // The Issue giving way to the list, by Back, Archive or Delete, never
  // drops the focus to the page (DF11): it goes to the Issue's tile, else
  // the list's first control.
  const listRef = useRef<HTMLDivElement>(null)
  const leftIssue = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (selected) { leftIssue.current = selected.id; return }
    const left = leftIssue.current
    leftIssue.current = null
    const list = listRef.current
    if (!left || !list) return
    focusListReturn(viewerIssueTile(list, left), list)
  })
  return <div className="mnt-viewer-issue-list" ref={listRef}>
    {/* The status switcher belongs to the list: an open Issue hides it.
        The Archived glyph sits at the row's right end (E1). */}
    {!selected ? <div className="mnt-viewer-issue-list__head">
      <IssueListSwitch bucket={bucket} className="mnt-viewer-issue-list__buckets" counts={counts}
        onBucketChange={setBucket} />
    </div> : null}
    {selected && discussion ? <ViewerIssueDetail carryRevision={carryRevision} discussion={discussion}
      key={discussion.selectionToken} onDeleteIssue={onDeleteIssue}
      pinController={pinController} raisedFrom={raisedFrom} session={session} />
      : selected ? <section aria-label="Selected issue" className="mnt-viewer-issue-list__detail">
      <button aria-label="Back to issues" className="k-button k-button--ghost mnt-viewer-issue-list__back"
        onClick={() => session.selectIssue(null)} type="button">
        <KyumiIcon className="mnt-viewer-issue-list__back-glyph" name="chevron" />
        Issues
      </button>
      {selectedExcluded ? <p role="status">This issue is outside the current filters.</p> : null}
      <h3>{selected.title}</h3>
      <p>{capitalize(selected.thread_type)} · {selected.severity
        ? SEVERITIES.find((item) => item.value === selected.severity)?.label
        : 'Severity unassessed'}</p>
      <p>{selected.body}</p>
    </section> : <>
      {/* Opening an Issue unmounts the controls, so Back never finds a
          filter menu left open. */}
      <IssueListControls filters={filters} onFiltersChange={setFilters} searchRef={searchRef} />
      {labList ? <>
        <LabIssueListState labList={labList} />
        <LabIssueListSlot hidden={Boolean(labList.state && (labList.state.failed || !labList.state.read))}
          mount={labList.mount} />
        {labList.state?.noMatch
          ? <IssueListNoMatch onClear={() => setFilters((current) => clearedIssueListFilters(current))}
            searchRef={searchRef} />
          : null}
      </> : session.status === 'loading' ? <p className="mnt-viewer-issue-list__state" role="status">Loading issues…</p>
        : session.status === 'error' ? <div className="mnt-viewer-issue-list__state" role="alert">
          Issues could not be loaded. <button className="k-button k-button--secondary"
            onClick={session.retry} type="button">Retry</button></div>
          // The rows kept while the next read is out are none: loading, not
          // empty, until the answer says so (M5).
          : issues.length === 0 && session.pending
            ? <p className="mnt-viewer-issue-list__state" role="status">Loading issues…</p>
          : issues.length === 0 ? hasFilters
            ? <IssueListNoMatch onClear={() => setFilters((current) => clearedIssueListFilters(current))}
              searchRef={searchRef} />
            : <div className="mnt-viewer-issue-list__state" role="status">{noModel && bucket === 'open'
              ? 'No issues yet.' : `No ${bucket} pinned issues for this file.`}</div>
            : <ul aria-busy={session.pending ? true : undefined}
              className="k-mnt-side-card__tile-list mnt-viewer-issue-list__items"
              data-dimmed={session.pending ? 'true' : undefined}>{issues.map((issue) => {
              const counts = viewerIssueCounts(issue)
              return <li key={issue.id}>
                <button className="k-mnt-side-card__tile"
                  data-unread={issueIsUnread(issue) ? 'true' : undefined}
                  data-viewer-issue-id={issue.id} onClick={() => session.selectIssue(issue)} type="button">
                  {/* The canvas's kind glyph at the left, in the severity's
                      colour; the pin mark after the title (EF1, Jimmy "Add
                      the kind glyph"). */}
                  <span className="k-mnt-side-card__tile-head mnt-viewer-issue-list__row-head">
                    <IssueTileGlyph issue={issue} />
                    <strong className="k-mnt-side-card__tile-title">{issue.title}</strong>
                    <ViewerIssueRowPin issue={issue} />
                    <ViewerIssueRowUnread issue={issue} />
                    {/* The severity word stays in the tile's name (EF4). */}
                    <span className="sr-only">{issueSeverityLabel(issue)}</span>
                  </span>
                  <span className="mnt-viewer-issue-list__row-byline">{viewerIssueByline(issue)}</span>
                  {counts ? <span className="mnt-viewer-issue-list__row-meta">
                    <span className="mnt-viewer-issue-list__row-counts">{counts}</span>
                  </span> : null}
                </button>
              </li>
            })}</ul>}
    </>}
  </div>
}
