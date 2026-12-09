import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { KyumiSkeleton } from '@/components/ui/kyumi-content'
import { KyumiIcon } from '@/design-system'

import { issuesInListOrder } from '../../lib/issue-order'
import { issueSlot, type MasterNodeTreeNodeDrafts } from '../../lib/issue-slot'
import { masterNodeTreePartCollaborationKeyPrefix, viewerIssueListKeyPrefix } from '../../lib/revision-collaboration-query'
import { useMasterNodeTreeIssuePages } from '../../lib/use-master-node-tree-issue-pages'
import { readIssueFeatureBucket, type MasterNodeTreeIssueFeaturePort } from '../../snapshot-collaboration'
import {
  normalizeMasterNodeTreeIssue,
  type MasterNodeTreeIssueProjection,
} from '../../side-card/issue-collaboration'
import { issueIsClosed } from '../../side-card/lib/issue-closed'
import { issueTileMeta } from '../../side-card/lib/issue-meta'
import { issueSeverityLabel } from '../../side-card/lib/severity'
import { createIssueCommandIdentities, type IssueCommandIdentities } from '../../side-card/lib/command-identity'
import { issueRefusalIsStale, issueRefusalLine } from '../../side-card/lib/issue-refusals'
import { useIssueCommand } from '../../side-card/lib/use-issue-command'

import { stageLevelDomId } from './stage-level-place'
import { MasterNodeTreeStageIssue } from './MasterNodeTreeStageIssue'
import {
  stageIssueRing,
} from './stage-issue-rows'

import './stage-levels.css'

export interface MasterNodeTreeStageIssuesProps {
  projectId: string
  partId: string
  /** The node's name, for the ports' and the box's spoken names. */
  partName: string
  /** The revision the card shows: its release node, and how it reads. */
  releaseNodeId: string
  revisionLabel: string
  /** The issue level 3 works, or null while only the list is open. */
  selectedIssueId: string | null
  onClose: () => void
  /** Closes level 3 while level 2 keeps its place. */
  onCloseIssue?: () => void
  onOpenIssue: (issueId: string) => void
  /** The Issue's comments live in the side card (R55, R65). */
  onOpenComments?: (issueId: string) => void
  /** Gives the surface the level-4 draft guard for exits outside this box. */
  onLeaveGuardChange?: (guard: ((after: () => void) => void) | null) => void
  /** Raising is the side card's own composer, as the prototype has it. */
  onAddIssue?: () => void
  /** The node's live drafts, for a carried Issue's exact next revision. */
  openDrafts?: MasterNodeTreeNodeDrafts | null
  /** The merged Issue/task client; absent keeps this a read-only level 2. */
  feature?: MasterNodeTreeIssueFeaturePort
  canWork?: boolean
  readOnlyReason?: string
  shownDraft?: boolean
  style?: CSSProperties
}

type StageIssueBucket = 'open' | 'closed'

/** What the ring is drawn from: how much of an issue's work is done. */
function StageIssueRing({ issue }: { issue: MasterNodeTreeIssueProjection }) {
  const ring = stageIssueRing(issue)
  return (
    <svg
      aria-hidden="true"
      className="k-mnt-stage-issues__ring"
      focusable="false"
      viewBox="0 0 20 20"
    >
      <circle className="k-mnt-stage-issues__ring-track" cx="10" cy="10" r="8.75" />
      <circle
        className="k-mnt-stage-issues__ring-sweep"
        cx="10"
        cy="10"
        r="8.75"
        strokeDasharray={ring.dashArray}
        strokeDashoffset="0"
        transform="rotate(-90 10 10)"
      />
    </svg>
  )
}

function uniqueIssues(
  groups: readonly (readonly MasterNodeTreeIssueProjection[])[],
): MasterNodeTreeIssueProjection[] {
  const seen = new Set<string>()
  return groups.flatMap((group) => group.filter((issue) => {
    if (seen.has(issue.id)) return false
    seen.add(issue.id)
    return true
  }))
}

/** The first read keeps the body's row rhythm instead of collapsing to a line. */
function StageIssueLoadingRows({ count = 3 }: { count?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading issues"
      className="k-mnt-stage-issues__loading"
      role="status"
    >
      {Array.from({ length: count }, (_, index) => (
        <div
          aria-hidden="true"
          className="k-mnt-stage-issues__row k-mnt-stage-issues__row--loading"
          key={index}
        >
          <KyumiSkeleton className="k-mnt-stage-issues__skeleton-mark" />
          <KyumiSkeleton className="k-mnt-stage-issues__skeleton-title" />
          <KyumiSkeleton className="k-mnt-stage-issues__skeleton-slot" />
        </div>
      ))}
    </div>
  )
}

function StageIssueRow({
  canWork,
  commands,
  feature,
  issue,
  onAskClose,
  onOpen,
  onRefresh,
  onUpdated,
  openDrafts,
  projectId,
  selected,
  shownDraft,
}: {
  canWork: boolean
  commands: IssueCommandIdentities
  feature?: MasterNodeTreeIssueFeaturePort
  issue: MasterNodeTreeIssueProjection
  onAskClose: (origin: HTMLButtonElement | null) => void
  onOpen: (origin: HTMLButtonElement | null) => void
  onRefresh: () => Promise<unknown>
  onUpdated: (closeLevel3: boolean) => void
  openDrafts?: MasterNodeTreeNodeDrafts | null
  projectId: string
  selected: boolean
  shownDraft: boolean
}) {
  const actionHold = useRef(false)
  const rowRef = useRef<HTMLButtonElement>(null)
  const closed = issueIsClosed(issue)
  const archived = Boolean(issue.archived_at)
  const slot = archived ? 'Archived' : closed ? 'Closed' : issueSlot(issue, openDrafts)
  const refusal = async (
    error: unknown,
    verb: Parameters<typeof issueRefusalLine>[1],
  ) => {
    if (issueRefusalIsStale(error)) await onRefresh()
    return issueRefusalLine(error, verb)
  }
  const carry = useIssueCommand('carry', async (on: boolean) => commands.run(
    'carry', issue.id, { on }, (operationId) => feature!.carry!({
      projectId,
      issueId: issue.id,
      on,
      operationId,
    }),
  ), {
    blocked: () => !canWork || closed || archived || shownDraft || !feature?.carry,
    hold: actionHold,
    onDone: () => onUpdated(false),
  })
  const reopen = useIssueCommand(archived ? 'restore' : 'reopen', async () => {
    const body = { expectedVersion: issue.updated_at }
    return commands.run(archived ? 'restore' : 'reopen', issue.id, body, (operationId) => (
      archived
        ? feature!.restore({
            projectId,
            issueId: issue.id,
            expectedVersion: issue.updated_at,
            operationId,
          })
        : feature!.setStatus({
            projectId,
            issueId: issue.id,
            status: 'open',
            expectedVersion: issue.updated_at,
            operationId,
          })
    ))
  }, {
    blocked: () => !canWork || (!closed && !archived) || !feature,
    hold: actionHold,
    onDone: () => onUpdated(true),
    word: refusal,
  })
  const line = carry.line ?? reopen.line
  return (
    <div
      className="k-mnt-stage-issues__row-shell"
      data-action-active={line ? true : undefined}
      data-closed={closed || archived ? true : undefined}
      data-selected={selected ? true : undefined}
    >
      <button
        aria-pressed={selected}
        className="k-mnt-stage-issues__row"
        data-issue-id={issue.id}
        onClick={() => onOpen(rowRef.current)}
        ref={rowRef}
        type="button"
      >
        <span className="k-mnt-stage-issues__mark">
          {archived || closed
            ? <KyumiIcon aria-hidden="true" name={archived ? 'import' : 'check'} />
            : <StageIssueRing issue={issue} />}
        </span>
        <span className="k-mnt-stage-issues__lines">
          <span className="k-mnt-stage-issues__title">{issue.title}</span>
          <span className="k-mnt-stage-issues__outcome" data-issue-severity={issue.severity ?? 'unknown'}>{issueSeverityLabel(issue)}</span>
          {closed && !archived ? <span className="k-mnt-stage-issues__outcome">{issueTileMeta(issue)}</span> : null}
        </span>
        {slot ? <span className="k-mnt-stage-issues__slot">{slot}</span> : null}
      </button>
      {canWork ? (
        <span className="k-mnt-stage-issues__verbs">
          {!closed && !archived ? (
            <button aria-label={`Close ${issue.title}`} onClick={() => onAskClose(rowRef.current)} title="Close" type="button">
              <KyumiIcon aria-hidden="true" name="check" />
            </button>
          ) : null}
          {!closed && !archived && !shownDraft && feature?.carry ? (
            <button
              aria-busy={carry.pending || undefined}
              aria-label={issue.carry ? `Unmark ${issue.title}` : `Carry ${issue.title} forward`}
              onClick={() => { carry.clearLine(); void carry.run(!issue.carry) }}
              title={issue.carry ? 'Unmark — it stays on this rev' : 'Carry forward to the next rev'}
              type="button"
            >
              {issue.carry ? <KyumiIcon aria-hidden="true" name="recent" /> : <KyumiIcon aria-hidden="true" name="up-rev" />}
            </button>
          ) : null}
          {closed || archived ? (
            <button
              aria-busy={reopen.pending || undefined}
              aria-label={`${archived ? 'Restore' : 'Reopen'} ${issue.title}`}
              onClick={() => { reopen.clearLine(); void reopen.run() }}
              title={archived ? 'Restore' : 'Reopen'}
              type="button"
            >
              <KyumiIcon aria-hidden="true" name="recent" />
            </button>
          ) : null}
        </span>
      ) : null}
      {line ? <span className="k-mnt-stage-issues__row-refusal" role="alert">{line}</span> : null}
    </div>
  )
}

/**
 * Level 2 (R125, R289; the prototype's R53, R59, R60 and R66): the issues of
 * one node, beside its card, joined to it.
 *
 * It is a mirror of the side card's list, not a second home: the rows read
 * the same revision's issues, in the same order, and opening one here returns
 * the side card to its own list (R55), which the surface wires.
 */
export function MasterNodeTreeStageIssues({
  projectId,
  partId,
  partName,
  releaseNodeId,
  revisionLabel,
  selectedIssueId,
  onClose,
  onCloseIssue,
  onOpenIssue,
  onOpenComments,
  onLeaveGuardChange,
  onAddIssue,
  openDrafts,
  feature,
  canWork = false,
  readOnlyReason = 'Read only',
  shownDraft = false,
  style,
}: MasterNodeTreeStageIssuesProps) {
  const [bucket, setBucket] = useState<StageIssueBucket>('open')
  const [closeAskIssueId, setCloseAskIssueId] = useState<string | null>(null)
  const boxRef = useRef<HTMLElement>(null)
  const issueOrigin = useRef<HTMLButtonElement | null>(null)
  const firstOpenListConsidered = useRef(false)
  const leaveGuard = useRef<((after: () => void) => void) | null>(null)
  const [commands] = useState(() => createIssueCommandIdentities())
  const queryClient = useQueryClient()
  const registerLeaveGuard = useCallback((guard: ((after: () => void) => void) | null) => {
    leaveGuard.current = guard
    onLeaveGuardChange?.(guard)
  }, [onLeaveGuardChange])
  const transition = useCallback((after: () => void) => {
    if (leaveGuard.current) leaveGuard.current(after)
    else after()
  }, [])
  // The keyboard follows the flap it pressed: into the box when it opens, and
  // back to the flap when it closes, rather than to the top of the page.
  useEffect(() => {
    boxRef.current?.focus()
  }, [])
  const close = () => {
    transition(() => {
      document
        .querySelector<HTMLElement>(`[aria-controls="${stageLevelDomId(partId)}"]`)
        ?.focus()
      onClose()
    })
  }
  const issueRow = useCallback((issueId: string | null) => Array
    .from(boxRef.current?.querySelectorAll<HTMLButtonElement>('.k-mnt-stage-issues__row[data-issue-id]') ?? [])
    .find((row) => row.dataset.issueId === issueId) ?? null, [])
  const closeSelectedIssue = () => {
    const origin = issueOrigin.current?.isConnected
      ? issueOrigin.current
      : issueRow(selectedIssueId)
    onCloseIssue?.()
    queueMicrotask(() => {
      if (origin?.isConnected) origin.focus()
    })
  }
  const open = useMasterNodeTreeIssuePages({
    projectId,
    partId,
    releaseNodeId,
    issueBucket: 'open',
    readBucket: readIssueFeatureBucket,
    enabled: bucket === 'open',
    walkAll: true,
  })
  const closed = useMasterNodeTreeIssuePages({
    projectId,
    partId,
    releaseNodeId,
    issueBucket: 'closed',
    readBucket: readIssueFeatureBucket,
    enabled: bucket === 'closed',
    walkAll: true,
  })
  const archived = useMasterNodeTreeIssuePages({
    projectId,
    partId,
    releaseNodeId,
    issueBucket: 'archived',
    readBucket: readIssueFeatureBucket,
    enabled: bucket === 'closed',
    walkAll: true,
  })

  const activeReads = bucket === 'open' ? [open] : [closed, archived]
  const refreshActiveRows = () => Promise.all(activeReads.map((read) => read.refetchEveryPage()))
  const readError = activeReads.some(({ pages }) => pages.isError)
  const readPending = !readError && activeReads.some(({ pages }) => (
    pages.isPending || pages.hasNextPage || pages.isFetchingNextPage
  ))
  const openRows = open.reader?.threads?.map(normalizeMasterNodeTreeIssue) ?? []
  const closedRows = closed.reader?.threads?.map(normalizeMasterNodeTreeIssue) ?? []
  const archivedRows = archived.reader?.threads?.map(normalizeMasterNodeTreeIssue) ?? []
  // Closed is the stage's one side for the server's Closed and Archived
  // buckets. Both cursor walks are folded first; a row that moved between
  // them while the reads landed appears once, and then the side-card order
  // sorts the combined answer.
  const rows = issuesInListOrder(uniqueIssues(bucket === 'open'
    ? [openRows]
    : [closedRows, archivedRows]), bucket)
  // 4C-a: a blade with exactly one open Issue opens the paired levels 2 and
  // 3 on its one press. Consider the first settled Open read only; a later
  // live update to a one-row list must not move somebody into an Issue.
  useEffect(() => {
    if (bucket !== 'open' || readPending || readError || firstOpenListConsidered.current) return
    firstOpenListConsidered.current = true
    if (rows.length === 1 && selectedIssueId === null) {
      issueOrigin.current = issueRow(rows[0]!.id)
      onOpenIssue(rows[0]!.id)
    }
  }, [bucket, issueRow, onOpenIssue, readError, readPending, rows, selectedIssueId])
  const counts = open.reader?.thread_counts
    ?? closed.reader?.thread_counts
    ?? archived.reader?.thread_counts
  const hasOtherIssues = (counts?.closed ?? 0) + (counts?.archived ?? 0) > 0

  // The words table's own empties (§2.1, the em-dash ruling): the one that
  // used to carry a dash is a title and a reason, not a sentence.
  const empty = bucket === 'closed'
    ? { title: `Nothing closed or archived on ${revisionLabel}.`, reason: null }
    : hasOtherIssues
      ? { title: `Nothing open on ${revisionLabel}.`, reason: null }
      : {
          title: 'No issues yet',
          reason: 'Raise a question, a finding, a blocker or a note. '
            + `Issues belong to ${revisionLabel}.`,
        }

  return (
    <section
      aria-label={`Issues of ${partName}`}
      className="k-mnt-v1-9 k-mnt-region k-mnt-stage-issues"
      data-level="2"
      data-one-row={rows.length === 1 ? true : undefined}
      id={stageLevelDomId(partId)}
      // The box is a panel on the stage, not the stage's ground: a press
      // inside it is never a pan, and a click inside it never reads as a
      // click on empty canvas and drops the node's selection.
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        close()
      }}
      onPointerDown={(event) => event.stopPropagation()}
      ref={boxRef}
      style={style}
      tabIndex={-1}
    >
      <span aria-hidden="true" className="k-mnt-stage-issues__join" />
      <button
        aria-label={`Close the issues list of ${partName}`}
        className="k-mnt-stage-issues__port"
        onClick={close}
        type="button"
      />

      <header className="k-mnt-region__head k-mnt-stage-issues__head">
        <span>Issues</span>
        {readPending
          ? null
          : <span className="k-mnt-stage-issues__count">{rows.length}</span>}
        <div aria-label="Issues shown" className="k-mnt-stage-issues__tabs" role="group">
          {(['open', 'closed'] as const).map((side) => (
            <button
              aria-pressed={bucket === side}
              className="k-mnt-stage-issues__tab"
              key={side}
              onClick={() => {
                if (side === bucket) return
                transition(() => {
                  setCloseAskIssueId(null)
                  onCloseIssue?.()
                  setBucket(side)
                })
              }}
              type="button"
            >
              {side === 'open' ? 'Open' : 'Closed'}
            </button>
          ))}
        </div>
      </header>

      <div className="k-mnt-region__body k-mnt-stage-issues__body">
        {readPending ? (
          <StageIssueLoadingRows />
        ) : readError ? (
          <p className="k-mnt-stage-issues__note" role="alert">
            Issues could not be loaded.
            <button
              className="k-mnt-stage-issues__retry"
              onClick={() => void refreshActiveRows()}
              type="button"
            >
              Try again
            </button>
          </p>
        ) : rows.length === 0 ? (
          <p className="k-mnt-stage-issues__note">
            <span className="k-mnt-stage-issues__note-title">{empty.title}</span>
            {empty.reason ? <span>{empty.reason}</span> : null}
          </p>
        ) : rows.map((issue) => (
          <StageIssueRow
            canWork={canWork}
            commands={commands}
            feature={feature}
            issue={issue}
            key={issue.id}
            onAskClose={(origin) => transition(() => {
              issueOrigin.current = origin
              setCloseAskIssueId(issue.id)
              onOpenIssue(issue.id)
            })}
            onOpen={(origin) => transition(() => {
              issueOrigin.current = origin
              setCloseAskIssueId(null)
              onOpenIssue(issue.id)
            })}
            onRefresh={refreshActiveRows}
            onUpdated={(closeLevel3) => {
              void queryClient.invalidateQueries({
                queryKey: masterNodeTreePartCollaborationKeyPrefix(projectId, partId),
              })
              void queryClient.invalidateQueries({ queryKey: viewerIssueListKeyPrefix(projectId, partId) })
              if (closeLevel3 && selectedIssueId === issue.id) closeSelectedIssue()
            }}
            openDrafts={openDrafts}
            projectId={projectId}
            selected={selectedIssueId === issue.id}
            shownDraft={shownDraft}
          />
        ))}
      </div>

      {onAddIssue ? (
        <footer className="k-mnt-region__foot k-mnt-stage-issues__foot">
          <button className="k-mnt-stage-issues__add" onClick={onAddIssue} type="button">
            <KyumiIcon aria-hidden="true" name="plus" />
            Add Issue
          </button>
        </footer>
      ) : null}
      {selectedIssueId && feature?.readIssue ? (
        <MasterNodeTreeStageIssue
          canWork={canWork}
          commands={commands}
          feature={feature}
          initialCloseAsk={closeAskIssueId === selectedIssueId}
          issueId={selectedIssueId}
          key={`${selectedIssueId}:${closeAskIssueId === selectedIssueId ? 'close' : 'work'}`}
          onClose={() => { setCloseAskIssueId(null); closeSelectedIssue() }}
          onOpenComments={() => onOpenComments?.(selectedIssueId)}
          partId={partId}
          projectId={projectId}
          readOnlyReason={readOnlyReason}
          registerLeaveGuard={registerLeaveGuard}
          shownDraft={shownDraft}
        />
      ) : null}
    </section>
  )
}
