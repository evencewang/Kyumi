import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import {
  issueListCursorRefused,
  type CollaborationProjectionWire,
  type IssueProjectionWire,
} from '@/features/_shared'
import type {
  ViewerIssuePagePort,
  ViewerPinFocusRequest,
  ViewerPinScope,
  ViewerViewportPin,
} from '@/components/workspace/viewer-issue-viewport-port'
import type { LabelOffset } from '@/types'

import { viewerIssueContextKey } from './lib/viewer-issue-context'
import { drawingPinsFromIssues } from './use-drawing-pins'
import { modelPinsFromIssues } from './use-model-pins'
import type { MasterNodeTreeSnapshotTarget, MasterNodeTreeViewerIssueHost } from './types'
import { viewerIssueListKeyPrefix } from '../lib/revision-collaboration-query'
import {
  DEFAULT_ISSUE_LIST_FILTERS,
  issueListTitleQuery,
  type IssueListFilters,
} from '../issue-detail/issue-list-options'
import { useIssueListReadFilters } from '../issue-detail/use-issue-list-read-filters'

export type ViewerIssueBucket = 'open' | 'closed' | 'archived'
/** The list's search, filters and Sort, the same four the canvas list holds. */
export type ViewerIssueFilters = IssueListFilters

const INITIAL_FILTERS: ViewerIssueFilters = DEFAULT_ISSUE_LIST_FILTERS

let nextViewerIssueOperationEpoch = 0

function labelOffset(value: unknown): LabelOffset | undefined {
  if (!value || typeof value !== 'object') return undefined
  const offset = value as Record<string, unknown>
  return typeof offset.x === 'number' && Number.isFinite(offset.x)
    && typeof offset.y === 'number' && Number.isFinite(offset.y)
    ? { x: offset.x, y: offset.y } : undefined
}

function drawingViewportPin(
  issue: IssueProjectionWire, fileVersionId: string,
): ViewerViewportPin | null {
  const pin = drawingPinsFromIssues([issue], fileVersionId, true)[0]
  if (!pin) return null
  const offset = labelOffset(pin.geometry?.labelOffset)
  return {
    issueId: issue.id, annotationId: pin.id, title: issue.title,
    severity: issue.severity, issueUpdatedAt: issue.updated_at,
    geometry: {
      fileVersionId, page: pin.page, xPercent: pin.xPercent, yPercent: pin.yPercent,
      ...(offset ? { labelOffset: offset } : {}),
    },
    ...(offset ? { labelOffset: offset } : {}),
  }
}

/** A successful new publication changes only filters that would hide it. G11 calls this seam. */
export function filtersAfterViewerIssueCreation(
  filters: ViewerIssueFilters,
  issue: Pick<IssueProjectionWire, 'title' | 'thread_type' | 'severity'>,
): ViewerIssueFilters {
  return {
    ...filters,
    title: filters.title && !issue.title.toLocaleLowerCase().includes(filters.title.toLocaleLowerCase())
      ? '' : filters.title,
    kinds: filters.kinds.length && !filters.kinds.includes(issue.thread_type) ? [] : filters.kinds,
    severities: filters.severities.length && (!issue.severity || !filters.severities.includes(issue.severity))
      ? [] : filters.severities,
  }
}

function bucketFor(issue: IssueProjectionWire): ViewerIssueBucket {
  if (issue.archived_at) return 'archived'
  return issue.status === 'resolved' || issue.status === 'closed' ? 'closed' : 'open'
}

/** A View pin's saved target must be in this exact revision/file, even if user filters hide it. */
async function readExactPinnedMember({
  readCollection, projectId, target, bucket, issueId, signal,
}: {
  readCollection: NonNullable<MasterNodeTreeViewerIssueHost['readCollection']>
  projectId: string
  target: Pick<MasterNodeTreeSnapshotTarget, 'partId' | 'nodeId' | 'fileVersionId' | 'mode' | 'draftId'>
  bucket: ViewerIssueBucket
  issueId: string
  signal: AbortSignal
}): Promise<IssueProjectionWire | null> {
  let cursor: string | null = null
  const seenCursors = new Set<string>()
  do {
    const page = await readCollection({
      projectId,
      partId: target.partId,
      releaseNodeId: target.nodeId,
      fileVersionId: target.fileVersionId,
      dimension: target.mode,
      ...(target.draftId ? { draftId: target.draftId } : {}),
      pinScope: 'pinned', issueBucket: bucket,
      issueLimit: 200, messageLimit: 0, attachmentLimit: 1,
      cursor, signal,
    })
    if (signal.aborted || page.project_id !== projectId) return null
    const member = page.threads?.find((issue) => issue.id === issueId)
    if (member) return member
    cursor = page.next_cursor ?? null
    if (cursor && seenCursors.has(cursor)) return null
    if (cursor) seenCursors.add(cursor)
  } while (cursor)
  return null
}

function sessionIdentity(host: MasterNodeTreeViewerIssueHost | undefined, target: MasterNodeTreeSnapshotTarget) {
  return JSON.stringify([
    host?.actorId, host?.organizationId, host?.projectId, target.partId,
    target.nodeId, target.revisionNumber, target.checkinId, target.draftId ?? null,
  ])
}

export function useViewerIssueList({
  host, target, focusId, onFocusVisible, retainSelectedIssueId, focusNodeId = null, keepListState = false,
}: {
  host?: MasterNodeTreeViewerIssueHost
  target: MasterNodeTreeSnapshotTarget
  focusId?: string
  onFocusVisible?: (focusId: string) => void
  /** An existing-Issue repin may cross exact files without losing its detail/drafts. */
  retainSelectedIssueId?: string | null
  /**
   * The revision node the focused Issue belongs to when it is not the target's (a revision trip's carried Issue on rev
   * N, R189; card 5.11b review fix 1): its membership is read under that node, on the target's file.
   */
  focusNodeId?: string | null
  /**
   * The same viewer across revisions (a revision trip, card 5.11b review fix 4): the Issues tab and the filters stay on
   * a session change, as the 3D | 2D toggle keeps the panel (CC95, 4.6).
   */
  keepListState?: boolean
}) {
  const queryClient = useQueryClient()
  const sessionKey = sessionIdentity(host, target)
  const exactKey = JSON.stringify([sessionKey, target.fileVersionId, target.mode])
  const contextKey = host ? viewerIssueContextKey(host, target) : exactKey
  const [operationEpoch] = useState(() => ++nextViewerIssueOperationEpoch)
  const scope = useMemo<ViewerPinScope>(() => ({
    contextKey, operationEpoch, fileVersionId: target.fileVersionId,
  }), [contextKey, operationEpoch, target.fileVersionId])
  const scopeKey = JSON.stringify(scope)
  const [filters, setFilters] = useState<ViewerIssueFilters>(INITIAL_FILTERS)
  const [bucket, setBucket] = useState<ViewerIssueBucket>('open')
  const [selected, setSelected] = useState<IssueProjectionWire | null>(null)
  const selectedRef = useRef<IssueProjectionWire | null>(selected)
  selectedRef.current = selected
  const [selectedExactKey, setSelectedExactKey] = useState(exactKey)
  const [focusRequest, setFocusRequest] = useState<ViewerPinFocusRequest | null>(null)
  const focusRequestId = useRef(0)
  const activeScope = useRef(scopeKey)
  useEffect(() => {
    activeScope.current = scopeKey
    return () => { if (activeScope.current === scopeKey) activeScope.current = '' }
  }, [scopeKey])
  const previousSession = useRef(sessionKey)
  const previousExact = useRef(exactKey)
  const initialFocus = useRef({ focusId, exactKey })
  const initialFocusApplied = useRef(false)
  const focusWasCleared = useRef(false)
  const onFocusVisibleRef = useRef(onFocusVisible)
  useEffect(() => { onFocusVisibleRef.current = onFocusVisible }, [onFocusVisible])
  const currentBucket = useRef(bucket)
  useEffect(() => { currentBucket.current = bucket }, [bucket])
  useEffect(() => { if (!focusId) focusWasCleared.current = true }, [focusId])
  const cursorRefused = useRef(false)
  const keepListStateRef = useRef(keepListState)
  useLayoutEffect(() => { keepListStateRef.current = keepListState })
  // Card 5.2b: View pin on the 3D screen for an Issue pinned on the drawing switches to the other view of the same
  // revision; that view then turns to the kept Issue's pin, as the canvas's View pin opens the viewer at the pin
  // (`CanvasIssuePinLine`).
  // Held for the next move to the other view only, and only for the Issue still open.
  const pinFocusOnSwitch = useRef<string | null>(null)
  const requestPinFocusRef = useRef<(issue: IssueProjectionWire) => void>(() => {})

  useEffect(() => {
    const sessionChanged = previousSession.current !== sessionKey
    const exactChanged = previousExact.current !== exactKey
    previousSession.current = sessionKey
    previousExact.current = exactKey
    if (!sessionChanged && !exactChanged) return
    let active = true
    queueMicrotask(() => {
      if (!active) return
      if (sessionChanged && !keepListStateRef.current) {
        setFilters(INITIAL_FILTERS)
        setBucket('open')
      }
      if (exactChanged) {
        // CC95 (F4A): the other view of the same revision (the 3D | 2D toggle) keeps the open Issue; another node,
        // revision, draft or person closes it, unless a repin carries it across.
        if (sessionChanged && (!retainSelectedIssueId || selectedRef.current?.id !== retainSelectedIssueId)) {
          setSelected(null)
        }
        setFocusRequest(null)
        setSelectedExactKey(exactKey)
        const carried = pinFocusOnSwitch.current
        pinFocusOnSwitch.current = null
        const kept = selectedRef.current
        if (carried && !sessionChanged && kept?.id === carried) requestPinFocusRef.current(kept)
      }
    })
    return () => { active = false }
  }, [exactKey, retainSelectedIssueId, sessionKey])

  // The read takes the title once typing pauses (CF2); the field shows it at once.
  const readFilters = useIssueListReadFilters(filters)
  // The search goes without the spaces around it, and Kind and Severity in
  // one order whatever order they were ticked in, so one list has one key
  // and one request (CF4, M7).
  const readTitle = issueListTitleQuery(readFilters)
  const readKinds = useMemo(() => readFilters.kinds.toSorted(), [readFilters.kinds])
  const readSeverities = useMemo(() => readFilters.severities.toSorted(), [readFilters.severities])
  const queryKey = [
    ...viewerIssueListKeyPrefix(host?.projectId ?? '', target.partId), exactKey, bucket, readTitle,
    readKinds.join(','), readSeverities.join(','), readFilters.sort,
  ] as const
  const query = useInfiniteQuery<CollaborationProjectionWire>({
    queryKey,
    enabled: Boolean(host?.canRead && host.readCollection && !host.renderContent),
    // A change of search, Kind, Severity or Sort keeps the last rows on show
    // until its answer lands (CF2): the same file, the same bucket, only the
    // four filter parts at the key's end differ.
    placeholderData: (previousData, previousQuery) => previousQuery
      && previousQuery.queryKey.length === queryKey.length
      && queryKey.slice(0, -4).every((part, index) => previousQuery.queryKey[index] === part)
      ? previousData : undefined,
    initialPageParam: null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    queryFn: async ({ pageParam, signal }) => {
      const cursor = typeof pageParam === 'string' ? pageParam : null
      try {
        return await host!.readCollection!({
          projectId: host!.projectId,
          partId: target.partId,
          releaseNodeId: target.nodeId,
          fileVersionId: target.fileVersionId,
          dimension: target.mode,
          ...(target.draftId ? { draftId: target.draftId } : {}),
          pinScope: 'pinned', issueBucket: bucket,
          kinds: readKinds, severities: readSeverities,
          titleQuery: readTitle, sort: readFilters.sort,
          issueLimit: 200, messageLimit: 0, attachmentLimit: 1,
          cursor, signal,
        })
      } catch (error) {
        if (cursor && issueListCursorRefused(error)) cursorRefused.current = true
        throw error
      }
    },
    staleTime: 30_000,
  })
  const queryKeyRef = useRef<readonly unknown[]>(queryKey)
  useEffect(() => { queryKeyRef.current = queryKey })
  useEffect(() => {
    if (!query.isError || !cursorRefused.current) return
    cursorRefused.current = false
    void queryClient.resetQueries({ queryKey: queryKeyRef.current, exact: true })
  }, [query.isError, queryClient])
  const { hasNextPage, isFetchingNextPage, isError, fetchNextPage, isPlaceholderData } = query
  const pageCount = query.data?.pages.length
  useEffect(() => {
    // The rows held on show belong to the last filters: nothing walks them.
    if (!hasNextPage || isFetchingNextPage || isError || isPlaceholderData || !host?.canRead) return
    void fetchNextPage({ cancelRefetch: false })
  }, [fetchNextPage, hasNextPage, host?.canRead, isError, isFetchingNextPage, isPlaceholderData, pageCount])

  // Keep the last authoritative page visible while a background refresh is
  // pending or fails. Mutation answers reconcile this cache before the
  // secondary refresh, so a local refresh failure cannot erase known success.
  const complete = Boolean(host?.canRead && host.readCollection && query.data)
    && !query.hasNextPage && !query.isFetchingNextPage
  const issues = useMemo(() => {
    if (!complete) return [] as IssueProjectionWire[]
    const seen = new Set<string>()
    return (query.data?.pages ?? []).flatMap((page) => (page.threads ?? []).filter((issue) => {
      if (seen.has(issue.id)) return false
      seen.add(issue.id)
      return true
    }))
  }, [complete, query.data])
  // The switch keeps the last counts for this file while a read is out, a
  // bucket switch's included (CF2): no pill loses its number meanwhile.
  const answeredCounts = complete ? query.data?.pages.at(-1)?.matching_counts ?? null : null
  const [heldCounts, setHeldCounts] = useState<{ key: string; counts: typeof answeredCounts } | null>(null)
  if (answeredCounts && (heldCounts?.key !== exactKey || heldCounts.counts !== answeredCounts)) {
    setHeldCounts({ key: exactKey, counts: answeredCounts })
  }
  const counts = answeredCounts ?? (heldCounts?.key === exactKey ? heldCounts.counts : null)
  // The other view of the same revision shows the kept Issue at once, before its key moves (CC95).
  const selectedSession = (JSON.parse(selectedExactKey) as [string, ...unknown[]])[0]
  const visibleSelected = selectedExactKey === exactKey || selectedSession === sessionKey
    || Boolean(retainSelectedIssueId && selected?.id === retainSelectedIssueId)
    ? selected : null
  const selectedCurrent = issues.find((issue) => issue.id === visibleSelected?.id) ?? visibleSelected
  const selectedExcluded = complete && Boolean(selectedCurrent)
    && !issues.some((issue) => issue.id === selectedCurrent?.id)
  const pins = useMemo(() => ({
    modelPins: target.mode === '3d' ? modelPinsFromIssues(issues, target.fileVersionId, true) : [],
    drawingPins: target.mode === '2d' ? drawingPinsFromIssues(issues, target.fileVersionId, true) : [],
  }), [issues, target.fileVersionId, target.mode])
  const viewportPins = useMemo<ViewerViewportPin[]>(() => {
    if (target.mode === '2d') return issues.flatMap((issue) => {
      const pin = drawingViewportPin(issue, target.fileVersionId)
      return pin ? [pin] : []
    })
    return modelPinsFromIssues(issues, target.fileVersionId, true).flatMap((pin) => {
      if (!pin.issueUpdatedAt) return []
      const offset = labelOffset(pin.geometry?.labelOffset)
      return [{
        issueId: pin.issueId, annotationId: pin.id, title: pin.title,
        severity: pin.severity, issueUpdatedAt: pin.issueUpdatedAt,
        geometry: {
          fileVersionId: target.fileVersionId, position: pin.position, normal: pin.normal,
          ...(offset ? { labelOffset: offset } : {}),
        },
        ...(offset ? { labelOffset: offset } : {}),
      }]
    })
  }, [issues, target.fileVersionId, target.mode])
  const selectedIssueId = selectedCurrent?.id ?? null
  const scopedFocusRequest = focusRequest?.contextKey === scope.contextKey
    && focusRequest.operationEpoch === scope.operationEpoch
    && focusRequest.fileVersionId === scope.fileVersionId
    && focusRequest.issueId === selectedIssueId ? focusRequest : null
  const issueViewport = useMemo<ViewerIssuePagePort>(() => ({
    scope, pins: viewportPins, selectedIssueId, focusRequest: scopedFocusRequest,
  }), [scope, viewportPins, selectedIssueId, scopedFocusRequest])

  const requestPinFocus = useCallback((issue: IssueProjectionWire) => {
    const pin = target.mode === '2d' ? drawingViewportPin(issue, target.fileVersionId) : null
    setFocusRequest(pin ? {
      ...scope, issueId: pin.issueId, annotationId: pin.annotationId,
      requestId: ++focusRequestId.current, geometry: pin.geometry,
    } : null)
  }, [scope, target.fileVersionId, target.mode])
  useLayoutEffect(() => { requestPinFocusRef.current = requestPinFocus }, [requestPinFocus])

  // A fresh View pin may name Closed/Archived. Read by Issue ID first, then
  // verify exact pinned membership independently of user filters. Later View
  // pin requests keep the current bucket and filters, even when excluded.
  const readFocusedIssue = host?.readIssue
  const readFocusedCollection = host?.readCollection
  const canReadFocusedIssue = host?.canRead
  const focusedProjectId = host?.projectId
  const customContent = host?.renderContent
  const focusedPartId = target.partId
  const focusedNodeId = focusNodeId ?? target.nodeId
  const focusedFileVersionId = target.fileVersionId
  const focusedMode = target.mode
  const focusedDraftId = target.draftId
  useEffect(() => {
    if (!focusId || !canReadFocusedIssue || !readFocusedIssue || !readFocusedCollection
      || customContent || !focusedProjectId) return
    const controller = new AbortController()
    const freshEntry = !initialFocusApplied.current && !focusWasCleared.current
      && initialFocus.current.focusId === focusId && initialFocus.current.exactKey === exactKey
    const startingBucket = currentBucket.current
    void (async () => {
      const issue = await readFocusedIssue({
        issueId: focusId, messageLimit: 1, attachmentLimit: 1, signal: controller.signal,
      })
      if (controller.signal.aborted || issue.project_id !== focusedProjectId
        || issue.part_id !== focusedPartId) return
      const member = await readExactPinnedMember({
        readCollection: readFocusedCollection, projectId: focusedProjectId,
        target: { partId: focusedPartId, nodeId: focusedNodeId,
          fileVersionId: focusedFileVersionId, mode: focusedMode, draftId: focusedDraftId },
        bucket: bucketFor(issue), issueId: focusId, signal: controller.signal,
      })
      if (controller.signal.aborted || !member) return
      if (freshEntry) {
        initialFocusApplied.current = true
        setBucket((current) => current === startingBucket ? bucketFor(member) : current)
      }
      if (activeScope.current !== scopeKey) return
      setSelected(member)
      setSelectedExactKey(exactKey)
      requestPinFocus(member)
      onFocusVisibleRef.current?.(focusId)
    })().catch(() => { /* The list remains usable if a stale focus is unreadable. */ })
    return () => controller.abort()
  }, [canReadFocusedIssue, customContent, exactKey, focusId, focusedDraftId,
    focusedFileVersionId, focusedMode, focusedNodeId, focusedPartId, focusedProjectId,
    readFocusedCollection, readFocusedIssue, requestPinFocus, scopeKey])

  return {
    bucket, setBucket, filters, setFilters, counts, issues, pins, issueViewport, complete,
    /** The filters the list on show was read with: the title once typing paused. */
    readFilters,
    selected: selectedCurrent, selectedExcluded,
    /**
     * Card 5.2b: the next move to the other view of this revision (the head's 3D | 2D toggle, which keeps the open
     * Issue, CC95) turns that view to this Issue's pin, when it is still the open one.
     */
    focusPinOnSwitch(issueId: string) {
      pinFocusOnSwitch.current = issueId
    },
    selectIssue(issue: IssueProjectionWire | null) {
      if (activeScope.current !== scopeKey) return
      setSelected(issue)
      setSelectedExactKey(exactKey)
      if (issue) requestPinFocus(issue)
      else setFocusRequest(null)
    },
    reconcileCreatedIssue(issue: IssueProjectionWire) {
      if (activeScope.current !== scopeKey) return false
      setFilters((current) => filtersAfterViewerIssueCreation(current, issue))
      setBucket(bucketFor(issue))
      setSelected(issue)
      setSelectedExactKey(exactKey)
      requestPinFocus(issue)
      void queryClient.invalidateQueries({
        queryKey: viewerIssueListKeyPrefix(host?.projectId ?? '', target.partId),
      })
      return true
    },
    reconcilePinMutation(issue: IssueProjectionWire, kind: 'move' | 'remove' | 'repin') {
      if (activeScope.current !== scopeKey || issue.id !== selectedCurrent?.id
        || issue.project_id !== host?.projectId || issue.part_id !== target.partId
        || issue.release_node_id !== target.nodeId) return false
      // Matched against the filters the list on show was read with: the
      // sent title, not the one still being typed (M7).
      const matchesFilters = bucketFor(issue) === bucket
        && (!readTitle || issue.title.toLocaleLowerCase().includes(readTitle.toLocaleLowerCase()))
        && (!readKinds.length || readKinds.includes(issue.thread_type))
        && (!readSeverities.length || Boolean(issue.severity && readSeverities.includes(issue.severity)))
      const hasExactPin = target.mode === '2d'
        ? drawingViewportPin(issue, target.fileVersionId) !== null
        : modelPinsFromIssues([issue], target.fileVersionId, true).length > 0
      const includeRepin = kind === 'repin' && matchesFilters && hasExactPin
      setSelected(issue)
      setSelectedExactKey(exactKey)
      setFocusRequest(null)
      queryClient.setQueryData<InfiniteData<CollaborationProjectionWire>>(queryKey, (current) => {
        if (!current) return kind === 'repin' ? {
          pages: [{
            project_id: host.projectId, threads: includeRepin ? [issue] : [], next_cursor: null,
            matching_counts: {
              open: bucket === 'open' && includeRepin ? 1 : 0,
              closed: bucket === 'closed' && includeRepin ? 1 : 0,
              archived: bucket === 'archived' && includeRepin ? 1 : 0,
            },
            thread_bucket: bucket,
          }],
          pageParams: [null],
        } : current
        const hadIssue = current.pages.some((page) => (
          page.threads ?? []).some((candidate) => candidate.id === issue.id)
        )
        const countDelta = kind === 'remove' && hadIssue
          ? -1 : includeRepin && !hadIssue ? 1 : 0
        return {
          ...current,
          pages: current.pages.map((page) => {
            const rows = page.threads ?? []
            const containsIssue = rows.some((candidate) => candidate.id === issue.id)
            const threads = kind === 'remove' || kind === 'repin' && !includeRepin
              ? rows.filter((candidate) => candidate.id !== issue.id)
              : containsIssue
                ? rows.map((candidate) => candidate.id === issue.id ? issue : candidate)
                : includeRepin && page === current.pages[0]
                  ? [issue, ...rows]
                  : page.threads
            const issueBucket = bucketFor(issue)
            return {
              ...page,
              threads,
              ...(page.matching_counts && countDelta ? {
                matching_counts: {
                  ...page.matching_counts,
                  [issueBucket]: Math.max(0, page.matching_counts[issueBucket] + countDelta),
                },
              } : {}),
            }
          }),
        }
      })
      void queryClient.invalidateQueries({
        queryKey: viewerIssueListKeyPrefix(host.projectId, target.partId),
      })
      return true
    },
    status: query.isError ? 'error' as const : complete ? 'ready' as const : 'loading' as const,
    /** The rows on show are the last filters' while the changed ones' answer is out. */
    pending: isPlaceholderData,
    retry: () => { void query.refetch() },
  }
}

export type ViewerIssueListSession = ReturnType<typeof useViewerIssueList>
