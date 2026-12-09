import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useMemo, useRef, useState } from 'react'

import type {
  MasterNodeTreeActivityEntry,
  MasterNodeTreeActivityFeed,
  MasterNodeTreeActivityFilter,
  MasterNodeTreeCheckinFile,
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeRelatedClassification,
  MasterNodeTreeRelatedFile,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardRegion,
} from './types'
import {
  fetchRevisionActivityRuntime,
  type MasterNodeTreeRevisionActivityPage,
  masterNodeTreeActivityFailureLine,
  masterNodeTreeActivityFeedFromPage,
  masterNodeTreeActivityPageFromPages,
  masterNodeTreeActivityPendingFeed,
  masterNodeTreeActivityUnavailableFeed,
  masterNodeTreeActivityWithDraftLines,
  MASTER_NODE_TREE_ACTIVITY_READ_FAILED,
  masterNodeTreeRevisionActivityQueryFamily,
  masterNodeTreeRevisionActivityQueryKey,
} from './lib/activity'
import {
  associateRelatedFileRuntime,
  newSideCardCommandIdentity,
  removeRelatedFileRuntime,
  type MasterNodeTreeSideCardCommandIdentity,
} from './lib/related'
import {
  RELATED_AUTHORITY_UNAVAILABLE_REASON,
  type MasterNodeTreeRelatedAuthority,
} from './lib/upload-batch'
import {
  useMasterNodeTreeRelatedUploadBatch,
  type MasterNodeTreeRelatedUploadBatch,
} from './use-master-node-tree-related-upload-batch'
import {
  useMasterNodeTreeSlotFiles,
  type MasterNodeTreeSlotFileUploadPort,
  type MasterNodeTreeSlotFiles,
  type MasterNodeTreeSlotTarget,
  type MasterNodeTreeSlotTargetRef,
} from './use-master-node-tree-slot-files'
import { partWindowsKey, putDraftFileRuntime } from '@/features/drafts'
import { fileRefusal, REMOVE_FAILED_LINE } from './lib/file-refusals'

/**
 * The exact existing snapshot download-grant flow (#77), injected by the page
 * so the side card never cross-imports another feature. The grant endpoint is
 * Related-association-aware on the backend: one port serves native and
 * Related file versions alike.
 */
export type MasterNodeTreeSnapshotDownloadPort = (
  scope: { partId: string; checkinId: string; fileVersionId: string },
  signal?: AbortSignal,
) => Promise<{ fileVersionId: string; fileName: string; signedUrl: string; expiresAt: string }>

/** A grant for one project file version, for a draft's file that no Check-in holds. */
export type MasterNodeTreeFileVersionDownloadPort = (
  fileVersionId: string,
  signal?: AbortSignal,
) => Promise<{ fileName: string; signedUrl: string }>

/**
 * Real transfer progress for the existing project-file upload capability
 * (#64): the same native signed-PUT path, streamed through XHR upload
 * progress when progress is requested.
 */
export interface MasterNodeTreeProjectFileUploadProgress {
  loaded: number
  total: number
  percent: number
}

/**
 * The existing project-file upload capability (#64), injected by the page.
 * Its completion must expose the uploaded file version so classification and
 * association can follow. `signal` and `onProgress` are additive: existing
 * callers that pass neither keep the original fetch behavior.
 */
export type MasterNodeTreeProjectFileUploadPort = (
  input: {
    file: File
    signal?: AbortSignal
    onProgress?: (progress: MasterNodeTreeProjectFileUploadProgress) => void
  },
) => Promise<{ fileId: string; fileVersionId: string; fileName: string }>

/**
 * An Activity Issue line's open: the workspace's `openIssue` (21 F12, 30-queue
 * F4). Absent, an Issue line is plain text, never a dead link.
 */
export type MasterNodeTreeSideCardActivityIssueOpen = (input: {
  issueId: string
  focusOrigin?: MasterNodeTreeFocusOrigin | null
}) => void | Promise<void>

/**
 * The exact Activity file open, injected by the runtime on the existing
 * project-file inspection route so Back restores the Activity view. Absent ⇒
 * the side-card fallback layer.
 */
export type MasterNodeTreeSideCardActivityFileOpen = (input: {
  fileId: string
  fileVersionId: string
  focusOrigin?: MasterNodeTreeFocusOrigin | null
}) => void | Promise<void>

/** A shown draft's Activity lines from the draft read (R176). */
export interface MasterNodeTreeDraftActivity {
  status: 'pending' | 'ready' | 'unavailable'
  lines: readonly MasterNodeTreeActivityEntry[]
  retry: () => void
}

/** The same Part and revision's Activity under another filter (the key's last part). */
function sameActivityFamily(previous: readonly unknown[], next: readonly unknown[]): boolean {
  return previous.length === next.length
    && previous.slice(0, -1).every((part, index) => part === next[index])
}

export interface UseMasterNodeTreeSideCardDataInput {
  projectId: string
  canReadActivity?: boolean
  partId: string
  checkinId: string | null
  /** The shown revision's number, a shown draft's from-revision: the Activity read's key (21-issues-tasks F0). */
  revisionNumber: number | null
  /**
   * The shown draft's own file changes (R176), merged into its from-revision's
   * Activity; pending while the draft read is out. Absent off a draft.
   */
  draftActivity?: MasterNodeTreeDraftActivity | null
  region: MasterNodeTreeSideCardRegion
  /** The selected revision's native files; download looks the exact version up here. */
  files: readonly MasterNodeTreeCheckinFile[] | null
  /** The selected revision's active Related associations. */
  relatedFiles: readonly MasterNodeTreeRelatedFile[] | null
  snapshotDownload?: MasterNodeTreeSnapshotDownloadPort
  /** The shown draft's own file versions (R263), downloaded through `fileVersionDownload`. */
  draftFileVersionIds?: ReadonlySet<string> | null
  fileVersionDownload?: MasterNodeTreeFileVersionDownloadPort
  /** A file's versions (the Version History read), whose count opens its door. */
  readFileVersions?: (fileId: string) => Promise<readonly unknown[]>
  /** The shown open draft (R263): Related rows land on it rather than on the Check-in. */
  draftId?: string | null
  /** The shown draft's related rows: a batch row lands once its version is among them. */
  draftRelatedFiles?: readonly { fileVersionId: string }[] | null
  /** The node's name, for a slot upload that fails while the node is not shown. */
  partName?: string
  /** The target the card shows, writable or not, and why it takes no file when closed. */
  slotScope?: MasterNodeTreeSlotTargetRef | null
  slotScopeClosedLine?: string
  /** Where a 2D/3D file lands, and the host's upload for it (11-files F2). */
  slotTarget?: MasterNodeTreeSlotTarget | null
  uploadSlotFile?: MasterNodeTreeSlotFileUploadPort
  uploadProjectFile?: MasterNodeTreeProjectFileUploadPort
  /**
   * The Related presentation authority (#64), projected by the host from the
   * backend-owned effective permissions. Absent fails closed.
   */
  relatedAuthority?: MasterNodeTreeRelatedAuthority
  /** Subject links open through the existing context/layer mechanism. */
  onOpenLayer: (layer: MasterNodeTreeSideCardLayer) => void
  /** One read refresh after an association mutation lands. */
  onRefresh: () => unknown | Promise<unknown>
  /** An Issue line's open; absent, Issue lines are plain text. */
  onOpenActivityIssue?: MasterNodeTreeSideCardActivityIssueOpen
  /** Exact Activity file opens; absent ⇒ the fallback side-card layer. */
  onOpenActivityFile?: MasterNodeTreeSideCardActivityFileOpen
}

export interface MasterNodeTreeSideCardDataInteraction {
  activity: {
    available?: boolean
    filter: MasterNodeTreeActivityFilter
    onFilterChange: (filter: MasterNodeTreeActivityFilter) => void
    /** Opens the exact thread or file subject; inert entries do nothing. */
    onOpenSubject: (entryId: string, focusOrigin?: MasterNodeTreeFocusOrigin | null) => void
    /** Headless cursor paging: never a visible count or badge. */
    hasMore: boolean
    loadingMore: boolean
    loadMore: () => void
    /** Another filter's rows stand in while this one's first page reads. */
    stale: boolean
    /** The next page's read failed: its one line; `loadMore` reads it again. */
    loadMoreError: string | null
    /** Reads a failed Activity (or the shown draft behind it) again. */
    retry: () => void
  }
  related: {
    /** The resolved, always-present Related authority for the renderer. */
    authority: MasterNodeTreeRelatedAuthority
    associate: (input: {
      fileVersionId: string
      classification: MasterNodeTreeRelatedClassification
      /** Cancels the association command mid-flight. */
      signal?: AbortSignal
    }) => Promise<void>
    remove: (input: { associationId: string; fileVersionId: string }) => Promise<void>
    /**
     * The persistent exact-Part/Check-in upload batch (#64): fixed
     * two-wide scheduling, per-item progress/cancel/retry, authoritative
     * arrival, and completion totals. It replaces the legacy single
     * `uploadAssociate` attempt.
     */
    uploadBatch: MasterNodeTreeRelatedUploadBatch
  }
  /** The 2D/3D slots' writes; absent where nothing can take a file. */
  slots?: MasterNodeTreeSlotFiles | null
  download: {
    /** Uses the existing grant flow for the exact file version; absent when the backend does not project authority. */
    downloadFile: (input: { fileVersionId: string }) => Promise<void>
  }
  /** A file's versions (the Version History read); absent, the shown number decides its door. */
  readFileVersions?: ((fileId: string) => Promise<readonly unknown[]>) | null
}

export interface MasterNodeTreeSideCardDataState {
  activityFeed: MasterNodeTreeActivityFeed | null
  interaction: MasterNodeTreeSideCardDataInteraction
}

function saveViaAnchor(signedUrl: string, fileName: string): void {
  const anchor = document.createElement('a')
  anchor.href = signedUrl
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

/**
  * Headless Activity/Related runtime state for the side card (#62, #63, #64,
  * #77): the exact Part/Check-in-filtered activity read with cursor paging,
  * the filter state, the subject link intents, the Related associate/remove
  * commands with idempotent retry behind the backend-projected presentation
  * authority, the persistent upload batch, and the exact download capability.
  * No visible layout lives here — the Regions UI consumes this contract.
  */
export function useMasterNodeTreeSideCardData({
  projectId,
  canReadActivity = true,
  partId,
  checkinId,
  revisionNumber,
  draftActivity = null,
  region,
  files,
  relatedFiles,
  snapshotDownload,
  draftFileVersionIds,
  fileVersionDownload,
  readFileVersions,
  draftId = null,
  draftRelatedFiles = null,
  partName = 'this node',
  slotScope = null,
  slotScopeClosedLine = 'That revision is read only now.',
  slotTarget = null,
  uploadSlotFile,
  uploadProjectFile,
  relatedAuthority,
  onOpenLayer,
  onRefresh,
  onOpenActivityIssue,
  onOpenActivityFile,
}: UseMasterNodeTreeSideCardDataInput): MasterNodeTreeSideCardDataState {
  const queryClient = useQueryClient()
  const [activityFilter, setActivityFilter] = useState<MasterNodeTreeActivityFilter>('all')
  const identities = useRef(new Map<string, MasterNodeTreeSideCardCommandIdentity>())
  const pendingRemovals = useRef(new Set<string>())
  // Absent authority is unknown authority: every Related entry point fails
  // closed until the host projects the backend-owned effective permissions.
  const authority: MasterNodeTreeRelatedAuthority = useMemo(() => relatedAuthority ?? {
    canUploadAndAssociate: false,
    uploadDisabledReason: RELATED_AUTHORITY_UNAVAILABLE_REASON,
    canRemove: false,
    removeDisabledReason: RELATED_AUTHORITY_UNAVAILABLE_REASON,
  }, [relatedAuthority])

  const activityKey = masterNodeTreeRevisionActivityQueryKey(
    projectId,
    partId,
    revisionNumber ?? 0,
    activityFilter,
  )
  // On a shown draft the read waits for the draft, whose from-revision it is.
  const draftStatus = draftActivity?.status ?? 'ready'
  const activity = useInfiniteQuery<MasterNodeTreeRevisionActivityPage>({
    queryKey: activityKey,
    // One set-based read per (Part, revision, filter) while the Activity
    // region is open; never one read per entry and no unfiltered fallback.
    // The cursor follows the backend's own next_cursor for later pages. An
    // empty Rev 1 has Activity too, so the revision number gates the read.
    enabled: canReadActivity && revisionNumber !== null && region === 'activity' && draftStatus === 'ready',
    queryFn: ({ pageParam, signal }) => fetchRevisionActivityRuntime({
      projectId,
      partId,
      revisionNumber: revisionNumber!,
      filter: activityFilter,
      cursor: typeof pageParam === 'string' ? pageParam : null,
      signal,
    }),
    initialPageParam: null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 30_000,
    // A filter switch keeps the rows on screen while the new filter reads,
    // for the same Part and revision only (G6a fix 10, smoothness 10).
    placeholderData: (previous, previousQuery) => (
      previousQuery && sameActivityFamily(previousQuery.queryKey, activityKey) ? previous : undefined
    ),
  })

  // Pages already read stay on show when a later page fails: that failure
  // is the list's last line, with Retry (`loadMore`).
  const issueLinks = Boolean(onOpenActivityIssue)
  // A first read that failed shows its line until Retry is pressed; while
  // that retry reads, the loading rows stand in, so Retry shows it is
  // working (G6a fix 4).
  const readFeed: MasterNodeTreeActivityFeed | null = !canReadActivity
    ? masterNodeTreeActivityUnavailableFeed(activityFilter, 'Activity is unavailable with shared node access.')
    : draftStatus === 'pending'
    ? masterNodeTreeActivityPendingFeed(activityFilter)
    : draftStatus === 'unavailable'
      ? masterNodeTreeActivityUnavailableFeed(activityFilter, MASTER_NODE_TREE_ACTIVITY_READ_FAILED)
      : revisionNumber === null
        ? null
        : activity.data
          ? masterNodeTreeActivityFeedFromPage(
            masterNodeTreeActivityPageFromPages(activity.data.pages),
            activityFilter,
            { issueLinks },
          )
          : activity.isError && !activity.isFetching
            ? masterNodeTreeActivityUnavailableFeed(
              activityFilter,
              masterNodeTreeActivityFailureLine(activity.error),
            )
            : masterNodeTreeActivityPendingFeed(activityFilter)
  const activityFeed = canReadActivity && readFeed && draftActivity?.status === 'ready'
    ? masterNodeTreeActivityWithDraftLines(readFeed, draftActivity.lines, !activity.hasNextPage)
    : readFeed
  const loadMoreError = activity.isFetchNextPageError
    ? masterNodeTreeActivityFailureLine(activity.error)
    : null

  const onFilterChange = useCallback((filter: MasterNodeTreeActivityFilter) => {
    setActivityFilter(filter)
  }, [])

  const {
    isFetchingNextPage: activityLoadingMore,
    isPlaceholderData: activityStale,
    fetchNextPage,
    refetch: refetchActivity,
  } = activity
  // A stand-in filter's cursor belongs to another list: no paging on it.
  const activityHasMore = canReadActivity && activity.hasNextPage && !activityStale
  // One read of the next page at a time: `cancelRefetch: false` joins a page
  // already in flight rather than restarting it, whatever calls first
  // (G6a fix 5).
  const loadMore = useCallback(() => {
    if (!activityHasMore) return
    void fetchNextPage({ cancelRefetch: false })
  }, [activityHasMore, fetchNextPage])
  const retryDraft = draftActivity?.retry
  const retryActivity = useCallback(() => {
    if (!canReadActivity) return
    if (draftStatus === 'unavailable') retryDraft?.()
    else void refetchActivity()
  }, [canReadActivity, draftStatus, refetchActivity, retryDraft])

  const onOpenSubject = useCallback((entryId: string, focusOrigin?: MasterNodeTreeFocusOrigin | null) => {
    const entry = activityFeed?.entries.find((candidate) => candidate.id === entryId)
    const link = entry?.link
    if (!link) return
    const origin = focusOrigin ?? null
    if (link.kind === 'thread') {
      // The feed links an Issue only through the opener (G6a fix 2); if the
      // opener throws or rejects, the issue's layer opens once, as before.
      if (!onOpenActivityIssue) return
      void Promise.resolve()
        .then(() => onOpenActivityIssue({ issueId: link.issueId, focusOrigin: origin }))
        .catch(() => onOpenLayer({ kind: 'thread-detail', issueId: link.issueId, focusOrigin: origin }))
      return
    }
    const openFallback = () => onOpenLayer({
      kind: 'file-detail',
      fileId: link.fileId,
      fileVersionId: link.fileVersionId,
      focusOrigin: origin,
    })
    if (onOpenActivityFile) {
      void Promise.resolve()
        .then(() => onOpenActivityFile({
          fileId: link.fileId,
          fileVersionId: link.fileVersionId,
          focusOrigin: origin,
        }))
        .catch(openFallback)
      return
    }
    openFallback()
  }, [activityFeed, onOpenActivityFile, onOpenActivityIssue, onOpenLayer])

  const identityFor = useCallback((intentKey: string) => {
    const existing = identities.current.get(intentKey)
    if (existing) return existing
    const identity = newSideCardCommandIdentity()
    identities.current.set(intentKey, identity)
    return identity
  }, [])

  // The Related mutation must not leave the Activity read stale: after the
  // command and the Part refresh land, every cached filter of the exact
  // Part/revision activity family is invalidated.
  const invalidateActivity = useCallback(async () => {
    if (revisionNumber === null) return
    await queryClient.invalidateQueries({
      queryKey: masterNodeTreeRevisionActivityQueryFamily(projectId, partId, revisionNumber),
    })
  }, [partId, projectId, queryClient, revisionNumber])

  const associate = useCallback(async (input: {
    fileVersionId: string
    classification: MasterNodeTreeRelatedClassification
    signal?: AbortSignal
  }) => {
    if (!checkinId && !draftId) throw new Error('A saved Check-in is required to associate a Related file.')
    // The backend stays authoritative: the projected capability gates the
    // headless entry point, with its own disabled reason.
    if (!authority.canUploadAndAssociate) {
      throw new Error(authority.uploadDisabledReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON)
    }
    if (draftId) {
      // On a draft a related file is one more row (R186); the draft keeps no
      // classification.
      const intentKey = `draft-related:${draftId}:${input.fileVersionId}`
      await putDraftFileRuntime({
        draftId,
        slot: 'related',
        fileVersionId: input.fileVersionId,
        replacedLine: null,
        identity: identityFor(intentKey),
      })
      identities.current.delete(intentKey)
      await queryClient.invalidateQueries({ queryKey: partWindowsKey(projectId, partId) })
      return
    }
    if (!checkinId) throw new Error('A saved Check-in is required to associate a Related file.')
    // One identity per user intent, scoped to the exact Part + Check-in: a
    // retry replays the original command.
    const intentKey = `associate:${partId}:${checkinId}:${input.fileVersionId}:${input.classification}`
    const identity = identityFor(intentKey)
    try {
      await associateRelatedFileRuntime({
        partId,
        checkinId,
        fileVersionId: input.fileVersionId,
        classification: input.classification,
        identity,
        signal: input.signal,
      })
    } catch (error) {
      if (input.signal?.aborted) {
        // An intentionally aborted association ends its user intent: a
        // later fresh association mints fresh provenance and can never
        // accidentally replay the canceled command's identity.
        identities.current.delete(intentKey)
      }
      throw error
    }
    await onRefresh()
    await invalidateActivity()
    // The intent landed: the entry dies so an associate→remove→re-associate
    // cycle mints fresh provenance for the new association.
    identities.current.delete(intentKey)
  }, [authority, checkinId, draftId, identityFor, invalidateActivity, onRefresh, partId, projectId, queryClient])

  const remove = useCallback(async (input: {
    associationId: string
    fileVersionId: string
  }) => {
    if (!checkinId) throw new Error('A saved Check-in is required to remove a Related file.')
    if (!authority.canRemove) {
      throw new Error(authority.removeDisabledReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON)
    }
    if (pendingRemovals.current.has(input.associationId)) return
    pendingRemovals.current.add(input.associationId)
    const intentKey = `remove:${partId}:${checkinId}:${input.associationId}:${input.fileVersionId}`
    const identity = identityFor(intentKey)
    try {
      try {
        await removeRelatedFileRuntime({
          partId,
          checkinId,
          fileVersionId: input.fileVersionId,
          associationId: input.associationId,
          identity,
        })
      } catch (error) {
        // The region's one table words it; the confirm holds and retries (item 8).
        throw new Error(fileRefusal(error, { unknown: REMOVE_FAILED_LINE }).line, { cause: error })
      }
      await onRefresh()
      await invalidateActivity()
      identities.current.delete(intentKey)
    } finally {
      pendingRemovals.current.delete(input.associationId)
    }
  }, [authority, checkinId, identityFor, invalidateActivity, onRefresh, partId])

  // The persistent upload batch (#64): upload retry reuses the port's
  // reservation intent, association retry reuses the command identity above,
  // and a fresh association after removal mints fresh provenance.
  const uploadBatch = useMasterNodeTreeRelatedUploadBatch({
    partId,
    // The batch's scope: the shown draft's rows, else the Check-in's.
    checkinId: draftId ? `draft:${draftId}` : checkinId,
    uploadProjectFile,
    associate,
    relatedFiles: draftId ? draftRelatedFiles : relatedFiles,
    onAuthoritativeRefresh: async () => {
      await onRefresh()
      await invalidateActivity()
    },
    uploadDisabledReason: !checkinId && !draftId
      ? 'A saved Check-in is required to associate a Related file.'
      : authority.canUploadAndAssociate
        ? null
        : authority.uploadDisabledReason ?? RELATED_AUTHORITY_UNAVAILABLE_REASON,
  })

  const slots = useMasterNodeTreeSlotFiles({
    projectId,
    partId,
    partName,
    scope: slotScope,
    scopeClosedLine: slotScopeClosedLine,
    target: slotTarget,
    uploadSlotFile,
    onChanged: async () => {
      await onRefresh()
      await invalidateActivity()
    },
  })

  const downloadFile = useCallback(async (input: { fileVersionId: string }) => {
    if (draftFileVersionIds?.has(input.fileVersionId)) {
      if (!fileVersionDownload) throw new Error('Download is unavailable in this view.')
      const grant = await fileVersionDownload(input.fileVersionId)
      saveViaAnchor(grant.signedUrl, grant.fileName)
      return
    }
    if (!checkinId) throw new Error('A saved Check-in is required to download.')
    const projection = [
      ...(files ?? []),
      ...(relatedFiles ?? []),
    ].find((candidate) => candidate.fileVersionId === input.fileVersionId)
    if (!projection) throw new Error('That file is not part of the selected revision.')
    // Absent capability ⇒ no grant is minted. The frontend never infers
    // authority from role names; the backend projection decides.
    if (projection.canDownload !== true) {
      throw new Error('Download is not available for this file.')
    }
    if (!snapshotDownload) throw new Error('Download is unavailable in this view.')
    const grant = await snapshotDownload({
      partId,
      checkinId,
      fileVersionId: input.fileVersionId,
    })
    saveViaAnchor(grant.signedUrl, grant.fileName)
  }, [checkinId, draftFileVersionIds, fileVersionDownload, files, partId, relatedFiles, snapshotDownload])

  return {
    activityFeed,
    interaction: {
      activity: {
        available: canReadActivity,
        filter: activityFilter,
        onFilterChange,
        onOpenSubject,
        hasMore: activityHasMore,
        loadingMore: activityLoadingMore,
        loadMore,
        loadMoreError,
        retry: retryActivity,
        stale: activityStale,
      },
      related: {
        authority,
        associate,
        remove,
        uploadBatch,
      },
      slots,
      download: {
        downloadFile,
      },
      readFileVersions: readFileVersions ?? null,
    },
  }
}
