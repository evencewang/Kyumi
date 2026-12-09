import { NO_FILES_THREAD_REASON } from '../snapshot-collaboration/lib/targeting'
import { skipToken, useQuery, useQueryClient, type QueryKey, type UseQueryOptions } from '@tanstack/react-query'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'

import {
  KyumiDialog,
  KyumiDialogDescription,
  KyumiDialogTitle,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import type {
  MasterNodeTreeFileHistoryRequest,
  MasterNodeTreeRevisionSummaryReadState,
  MasterNodeTreeSideCardPresentation,
  MasterNodeTreeSideCardRuntime as MasterNodeTreeSideCardRuntimeConfig,
} from '../MasterNodeTreeBrowseSurface.types'
import { dismissMasterNodeTreeSideCardLayer } from './lib/context'
import { applyMasterNodeTreePartReadState, preserveFilelessRevision } from './lib/history'
import { MasterNodeTreeSideCardPanel } from './components/MasterNodeTreeSideCard'
import { parseOccurrencePath, type WireFileType } from '@/features/_shared'
import { useDraft, usePartRevisions } from '@/features/drafts'
import { useMasterNodeTreeSideCard } from './use-master-node-tree-side-card'
import { createMasterNodeTreeSnapshotActions } from '../snapshot-collaboration'
import { createMasterNodeTreeSideCardStructureActions } from '../structure-actions'
import type { MasterNodeTreeSideCardInteraction } from '../snapshot-collaboration'
import type { MasterNodeTreeCardIntentVerb } from '../browse/components/MasterNodeTreeCard'
import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeRevisionRoute,
  MasterNodeTreeSideCardContext,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeIssueProjection,
} from './types'
import type { MasterNodeTreeCollaborationReader } from './issue-collaboration'
import { useMentionPeople } from './components/MentionField'
import { issueRefusalIsGone, raiseOnRevisionLine } from './lib/issue-refusals'
import { issueIsClosed } from './lib/issue-closed'
import {
  createIssueCommandIdentities,
  issueCommandAnswerLost,
  type IssueCommandIdentities,
} from './lib/command-identity'
import { issueCommandLanded, type IssueCommandIntent } from './lib/issue-command-judge'
import {
  issueListCursorRefused,
  type IssueProjectionWire,
  type CompleteTaskCommandWire,
  type NewTaskWire,
  type UpdateTaskCommandWire,
} from '@/features/_shared'
import type { MasterNodeTreeTask } from './lib/tasks'
import {
  masterNodeTreeIssueDetailKey,
  masterNodeTreeRevisionCollaborationQueryKey,
  viewerIssueListKeyPrefix,
} from '../lib/revision-collaboration-query'
import { useMasterNodeTreeIssuePages } from '../lib/use-master-node-tree-issue-pages'
import { onIssueDeleted } from '../lib/issue-deleted-elsewhere'
import { masterNodeTreeNodeDrafts } from '../lib/issue-slot'
import { DEFAULT_ISSUE_LIST_FILTERS, type IssueListFilters } from '../issue-detail/issue-list-options'
import { useIssueListReadFilters } from '../issue-detail/use-issue-list-read-filters'
import {
  useSelectedIssue,
  type SelectedIssueDetailKey,
  type SelectedIssueHost,
} from '../issue-detail/use-selected-issue'
import { canvasIssueDraftStore, keepCanvasIssueDraft } from './lib/canvas-issue-drafts'
import { canvasIssueWiring } from './lib/canvas-issue-wiring'
import { MasterNodeTreeSideCardDraftGuardBoundary } from './MasterNodeTreeSideCardDraftGuardBoundary'
import { useMasterNodeTreeSideCardBeforeLeave } from './use-master-node-tree-side-card-draft-guard'
import { useMasterNodeTreeSideCardData } from './use-master-node-tree-side-card-data'
import type { MasterNodeTreeRevisionSummary } from '../lib/revision-summary-query'
import { masterNodeTreeProjectSummariesKeyPrefix } from '../lib/revision-summary-query'
import type { MasterNodeTreeSlotTarget, MasterNodeTreeSlotTargetRef } from './use-master-node-tree-slot-files'
import { masterNodeTreeSlotUploadStore, PROCESSING_START_FAILED_LINE } from './slot-upload-store'
import { masterNodeTreeDraftFileActivity } from './lib/activity'
import {
  masterNodeTreePinSource,
  masterNodeTreePinSourceModel,
  masterNodeTreeViewerPinSource,
  pinSourceIndexingReason,
  pinSourceModelReadiness,
  type MasterNodeTreePinSource,
} from '../snapshot-collaboration/lib/pin-source'

/**
 * How long one answer of `GET /issues/{id}` serves both its readers, the
 * bucket finder and the Tasks face. Every `issue.changed.v1` invalidates the
 * key whatever this says, so it holds back a repeat and nothing else.
 */
const ISSUE_DETAIL_FRESH_MS = 5_000

/**
 * What the issue view's own read asks for (`GET /issues/{id}`, contract
 * §4.5). The view draws the Issue's own images, so the attachments are asked
 * for at the route's ceiling; its comments come from their own paged read
 * (`GET /issues/{id}/comments`), so the read asks for the fewest the route
 * takes, which is 1: `message_limit` is 1 to 200 and refuses 0. Without
 * these the read runs at the route's defaults, 200 comments and 100
 * attachments, and each open of a busy Issue carries its comment history
 * twice (G5 code 7).
 */
const ISSUE_DETAIL_READ = { messageLimit: 1, attachmentLimit: 100 } as const

/**
 * The open Issue's detail key on the canvas: the Issue's own `['issue', id]`,
 * which the runtime's answer and task patches share with the controller.
 */
const canvasIssueDetailKey: SelectedIssueDetailKey = ({ issueId }) => masterNodeTreeIssueDetailKey(issueId ?? '')

/** No CAD model to watch, or no watch from the host: an idle read, so Place pin's hooks keep their order. */
const NO_MODEL_BUNDLE_STATUS: UseQueryOptions<unknown, Error, string | null, QueryKey> = {
  queryKey: ['mnt-pin-model-bundle-status', null],
  queryFn: skipToken,
}

/** One row of a loaded list page, the shape the by-hand patches work on. */
type MasterNodeTreeIssueRow = NonNullable<MasterNodeTreeCollaborationReader['threads']>[number]

interface MasterNodeTreeCardVerbRequest {
  partId: string
  verb: Exclude<MasterNodeTreeCardIntentVerb, 'revisions'>
}

interface MasterNodeTreeSideCardRuntimeProps {
  config: MasterNodeTreeSideCardRuntimeConfig
  context: MasterNodeTreeSideCardContext
  mode: 'dock' | 'overlay'
  onClearSelection: () => void
  onContextChange: Dispatch<SetStateAction<MasterNodeTreeSideCardContext | null>>
  /** The stage owns this guard; a tile must pass it before either surface moves. */
  onIssueLayerOpen?: (input: {
    partId: string
    issueId: string
  }, after: () => void) => void
  /**
   * A stage card verb (Share, View 3D, Issue) asked for this part. Once the
   * loaded aggregate yields the selected node's data, the runtime performs the
   * verb through the same action the side card uses, then settles the request
   * with the reason the verb is unavailable for this node, or null once it ran.
   * A View 3D request without a 3D file settles quietly and stays selected.
   */
  cardVerbRequest?: MasterNodeTreeCardVerbRequest | null
  onCardVerbRequestSettled?: (reason: string | null) => void
  revisionRequest?: { partId: string; revision: MasterNodeTreeRevisionRoute; keepPlace?: boolean } | null
  revisionSummary?: MasterNodeTreeRevisionSummary
  revisionSummaryRead?: MasterNodeTreeRevisionSummaryReadState
  onRevisionRequestSettled?: () => void
}

function SideCardRuntimeFrame({
  children,
  context,
  dismiss,
  mode,
}: {
  children: ReactNode
  context: MasterNodeTreeSideCardContext
  dismiss: () => void
  mode: 'dock' | 'overlay'
}) {
  const frame = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (mode !== 'dock') return undefined
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Kept mounted and hidden under a route (a viewer opened from it), the card is not on screen: that screen's
      // Escape is its own (card 4.5b; the viewer's Escape never closes things behind it, 18.2B).
      if (frame.current?.closest('[aria-hidden="true"]')) return
      const topLayer = context.layers.at(-1)
      if (topLayer?.kind === 'file-history') return
      if (topLayer?.kind === 'revision-menu'
        && event.target instanceof Element
        && event.target.closest('[role="menu"]')) return
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [context.layers, dismiss, mode])

  if (mode === 'dock') {
    return (
      <div
        className="mnt-side-card-runtime"
        ref={frame}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }}
      >
        {children}
      </div>
    )
  }

  return (
    <KyumiDialog
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
      open
    >
      <KyumiMntDialogContent
        aria-modal="true"
        className="mnt-side-card-dialog"
        overlayClassName="mnt-side-card-dialog__overlay"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented) return
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }}
        showCloseButton={false}
      >
        <KyumiDialogTitle className="sr-only">Revision details</KyumiDialogTitle>
        <KyumiDialogDescription className="sr-only">
          Read-only revision context for the selected Master Node Tree definition.
        </KyumiDialogDescription>
        {children}
      </KyumiMntDialogContent>
    </KyumiDialog>
  )
}

export function MasterNodeTreeSideCardRuntime(
  props: MasterNodeTreeSideCardRuntimeProps,
) {
  const registerBeforeLeave = props.config.registerBeforeLeave
  if (!registerBeforeLeave) {
    return <MasterNodeTreeSideCardRuntimeBody {...props} guardTransitions={false} />
  }
  return (
    <MasterNodeTreeSideCardDraftGuardBoundary registerBeforeLeave={registerBeforeLeave}>
      <MasterNodeTreeSideCardRuntimeBody {...props} guardTransitions />
    </MasterNodeTreeSideCardDraftGuardBoundary>
  )
}

/** The file the person chose on the shown revision; another revision forgets it. */
function useExplicitFileSelection(checkinId: string | null) {
  const [selection, setSelection] = useState<{
    checkinId: string | null
    fileVersionId: string | null
  }>({ checkinId: null, fileVersionId: null })
  const explicitFileVersionId = selection.checkinId === checkinId ? selection.fileVersionId : null
  const setExplicitFileVersionId = useCallback((fileVersionId: string | null) => {
    setSelection({ checkinId, fileVersionId })
  }, [checkinId])
  return [explicitFileVersionId, setExplicitFileVersionId] as const
}

function MasterNodeTreeSideCardRuntimeBody({
  cardVerbRequest,
  config,
  context,
  guardTransitions,
  mode,
  onCardVerbRequestSettled,
  onClearSelection,
  onContextChange,
  onIssueLayerOpen,
  revisionRequest,
  revisionSummary,
  revisionSummaryRead,
  onRevisionRequestSettled,
}: MasterNodeTreeSideCardRuntimeProps & { guardTransitions: boolean }) {
  const confirmBeforeLeave = useMasterNodeTreeSideCardBeforeLeave()
  // The node's Place Pin source, handed with every viewer this card opens so
  // the viewer's own Place Pin can start a new Issue (PIN-02).
  const pinSourceRef = useRef<MasterNodeTreePinSource | null>(null)
  const part = config.partRead.part?.id === context.partId
    ? config.partRead.part
    : null
  const presentation: MasterNodeTreeSideCardPresentation = config.presentation?.kind === 'revisionless-root'
    && context.revision.kind === 'current'
    && part?.kind === 'assembly'
    && part.currentReleaseId === null
    && part.nodes.length === 0
    ? config.presentation
    : { kind: 'revision' }
  // The draft the node shows: the Files region reads its rows (R263).
  const shownDraftId = config.shownDraftId ?? null
  const draftRead = useDraft(config.projectId, context.partId, shownDraftId)
  const shownDraft = draftRead.data?.id === shownDraftId && draftRead.data?.partId === context.partId
    ? draftRead.data
    : null
  const resolvedRevision = part && presentation.kind === 'revision'
    ? config.resolveRevision(part, context.revision)
    : null
  const checkinId = resolvedRevision?.status === 'ready'
    ? resolvedRevision.checkin.id
    : null
  // A release with no file set is still a revision (R223), and an issue
  // belongs to the revision, not to a file (principle 5): both reads key on
  // the node it names.
  const shownRevision = part && resolvedRevision
    ? preserveFilelessRevision(part, context, resolvedRevision)
    : resolvedRevision
  const shownRevisionNode = shownRevision?.status === 'ready'
    || shownRevision?.status === 'unsupported'
    ? shownRevision.node
    : null
  // A moved draft continues to read issues from its FROM release. Until
  // that source resolves, no current-revision cache may stand in for it.
  const issueSourceNode = shownDraftId
    ? part?.nodes.find((node) => node.kind === 'release'
      && node.revisionNumber === shownDraft?.fromRevision) ?? null
    : shownRevisionNode
  const issueSourceContext = issueSourceNode
    ? { ...context, revision: { kind: 'node' as const, nodeId: issueSourceNode.id } }
    : null
  const draftSourceRevision = shownDraftId && part && issueSourceContext
    ? preserveFilelessRevision(part, issueSourceContext, config.resolveRevision(part, issueSourceContext.revision))
    : null
  const issueSourceRevision = shownDraftId ? draftSourceRevision : shownRevision
  const issueRevision = issueSourceRevision?.status === 'ready'
    || issueSourceRevision?.status === 'unsupported' ? issueSourceRevision : null
  const issueReadyRevision = issueSourceRevision?.status === 'ready' ? issueSourceRevision : null
  const releaseNodeId = issueRevision?.node.id ?? null
  const activityRevisionNumber = shownRevisionNode?.revisionNumber ?? null
  const [explicitFileVersionId, setExplicitFileVersionId] = useExplicitFileSelection(checkinId)
  // The one bucket (G4 fix 2). The region draws this and never holds a second
  // copy: `moveIssueBucket` is the only way it changes, by a press of the
  // pill or by a landing that names another bucket, and a lifecycle move
  // leaves the person where they are.
  const [issueBucket, setIssueBucket] = useState<'open' | 'closed' | 'archived'>('open')
  const [pinScope, setPinScope] = useState<'all' | 'pinned' | 'unpinned'>('all')
  // The list's search, Kind, Severity and Sort (LIST-02), held beside the pin
  // scope and answered by the server under their own key.
  const [issueFilters, setIssueFilters] = useState<IssueListFilters>(DEFAULT_ISSUE_LIST_FILTERS)
  // What the read takes: the title once typing pauses (CF2).
  const issueReadFilters = useIssueListReadFilters(issueFilters)
  // The quiet line the list carries after a close made from the bucket it is
  // on: "Closed · Show closed". It goes on the next bucket switch, the next
  // close replaces it, and an archive never writes it (it has its toast).
  const [issueClosedNote, setIssueClosedNote] = useState(false)
  const moveIssueBucket = useCallback((next: 'open' | 'closed' | 'archived') => {
    setIssueBucket(next)
    setIssueClosedNote(false)
  }, [])
  const issueFeature = config.snapshotCollaboration?.issues.feature
  const collaborationQueryKey = masterNodeTreeRevisionCollaborationQueryKey(
    config.projectId,
    context.partId,
    releaseNodeId ?? 'unavailable',
  )
  const queryClient = useQueryClient()
  // The list pages on the answer's `next_cursor`, under the bucket key the
  // freshness hook's prefix already invalidates (21-issues-tasks F5, the
  // limits report's ruling). A live event is many a minute, and TanStack
  // re-reads an infinite query's pages one after another, so an event on a
  // list four pages deep cost four round trips (G5 code 20). Now an event
  // re-reads the FIRST page alone: the later pages answer from the ones
  // already held, so nothing under the person moves and their place holds.
  // Those pages are stale from then until they are read again, which is on
  // the next Show more, a bucket switch, or this client's own command
  // reading the list back. The list is deduped by id, first page winning
  // (`issue-pages.ts`), and the counts are the newest answer's, so a row the
  // fresh first page carries beats its stale copy further down.
  const issueList = useMasterNodeTreeIssuePages({
    projectId: config.projectId,
    partId: context.partId,
    releaseNodeId,
    issueBucket,
    pinScope,
    filters: issueReadFilters,
    readBucket: issueFeature?.readBucket,
    enabled: Boolean(issueFeature),
  })
  const issuePages = issueList.pages
  const issuePagesKey = issueList.queryKey
  // The legacy read, for a host that hands the card no issue feature: one
  // page, its own key, unchanged.
  const legacyCollaboration = useQuery<MasterNodeTreeCollaborationReader>({
    queryKey: collaborationQueryKey,
    enabled: Boolean(releaseNodeId) && !issueFeature,
    queryFn: ({ signal }) => {
      if (!releaseNodeId) throw new Error('A saved revision is required to read comments.')
      return config.readExactRevisionCollaboration({
        projectId: config.projectId,
        partId: context.partId,
        releaseNodeId,
        signal,
      })
    },
    staleTime: 30_000,
  })
  const pagedReader = issueList.reader
  const collaboration = issueFeature
    ? {
        data: pagedReader,
        isError: issuePages.isError,
        isPending: issuePages.isPending,
        isSuccess: issuePages.isSuccess,
      }
    : {
        data: legacyCollaboration.data,
        isError: legacyCollaboration.isError,
        isPending: legacyCollaboration.isPending,
        isSuccess: legacyCollaboration.isSuccess,
      }
  const issueDetailLayer = [...context.layers].reverse().find(
    (layer) => layer.kind === 'thread-detail',
  )
  const issueDetailId = issueDetailLayer?.kind === 'thread-detail'
    ? issueDetailLayer.issueId
    : null
  // True while the layer below walks the buckets for an issue the shown one
  // does not hold: the view waits rather than reading unavailable.
  const [layerIssueResolving, setLayerIssueResolving] = useState(false)
  // The Issues this card deleted. Their two reads are removed on the answer,
  // and neither is made again while the view walks back to the list: a read
  // of a deleted Issue is a 404 nobody asked for (G4 fix 4).
  const deletedIssues = useRef(new Set<string>())
  /**
   * Every Issue command goes out under an identity this store holds, so a
   * retry of the same body is the same command and the server replays its
   * receipt (contract §4.5), and a double press sends one command.
   */
  const commandsRef = useRef<IssueCommandIdentities | null>(null)
  if (!commandsRef.current) commandsRef.current = createIssueCommandIdentities()
  const commands = commandsRef.current
  // The people menu's rows, read once for the card and handed to each field
  // that takes an "@": org members only, so no guest is ever among them (R194).
  const mentionPeople = useMentionPeople(issueFeature?.identity.organizationId)
  // The open Issue's own read, the only one that carries its tasks: one key
  // for every reader of it, which the freshness hook invalidates on
  // `issue.changed.v1` (21-issues-tasks F7). The list read answers
  // `tasks: null`, so the Tasks face has no other source.
  const readIssueDetail = issueFeature?.readIssue
  const issueDetailKey = masterNodeTreeIssueDetailKey(issueDetailId ?? '')
  const issueDetailRead = useQuery<MasterNodeTreeIssueProjection | null>({
    queryKey: issueDetailKey,
    enabled: Boolean(issueDetailId && readIssueDetail),
    queryFn: async ({ signal }) => {
      if (!issueDetailId || !readIssueDetail) return null
      if (deletedIssues.current.has(issueDetailId)) return null
      return readIssueDetail({ issueId: issueDetailId, ...ISSUE_DETAIL_READ, signal })
    },
    // The bucket finder reads the same Issue through the same key as the
    // layer opens: one read serves both. Every change invalidates the key
    // through the freshness hook, so this holds back nothing but a repeat.
    staleTime: ISSUE_DETAIL_FRESH_MS,
  })
  /**
   * One Issue's own read again. Every command that changes what that read
   * answers takes this: the five task commands, and the four lifecycle ones,
   * because a close and an archive scrap the Issue's open tasks (contract
   * §4.5) and the Tasks face would otherwise draw them open until an event
   * happened to arrive (G5 code 4). The command's own answer is written into
   * the key first (`holdAnsweredIssue`), so the view never blinks; this is
   * what brings `tasks[]` with it.
   */
  const refreshIssueRead = useCallback(async (
    issueId: string,
    /**
     * The archive dismisses the view before it reads anything back, so its
     * read is marked stale rather than made again: nobody is looking at it,
     * and the next open, the toast's Undo included, reads it fresh.
     */
    when: 'now' | 'on the next open' = 'now',
  ) => {
    if (!readIssueDetail) return
    await queryClient.invalidateQueries({
      queryKey: masterNodeTreeIssueDetailKey(issueId),
      ...(when === 'on the next open' ? { refetchType: 'none' as const } : {}),
    })
  }, [queryClient, readIssueDetail])
  const refreshIssueDetail = useCallback(async () => {
    if (!issueDetailId) return
    await refreshIssueRead(issueDetailId)
  }, [issueDetailId, refreshIssueRead])

  // History reads each release's record from the revisions read (R82,
  // R144), refetched with the drafts family (R157).
  const revisionsRead = usePartRevisions(config.projectId, context.partId)
  const draftFileVersionIds = useMemo(
    () => shownDraft ? new Set(shownDraft.files.map((file) => file.fileVersionId)) : null,
    [shownDraft],
  )
  const controller = useMasterNodeTreeSideCard({
    context,
    onContextChange,
    part,
    resolvedRevision,
    revisionRecords: revisionsRead.data?.partId === context.partId ? revisionsRead.data.revisions : null,
    revisionRecordsStatus: !config.projectId ? undefined
      : revisionsRead.data?.partId === context.partId ? 'ready'
        : revisionsRead.isError ? 'error' : 'pending',
    collaboration: !releaseNodeId || collaboration.isPending
      ? undefined
      : collaboration.isError
        ? null
        : collaboration.data,
  })
  const currentWhereUsedViewModel = config.currentWhereUsed ? {
    ...controller.viewModel,
    structure: {
      occurrencePaths: config.currentWhereUsed.occurrencePathsFor(context.partId),
      ...(config.currentWhereUsed.whereUsedFor
        ? { parents: config.currentWhereUsed.whereUsedFor(context.partId) }
        : {}),
      selectedOccurrencePath: config.snapshotReadOnly ? null : context.occurrencePath,
      currentStatus: config.currentWhereUsed.status,
    },
  } : controller.viewModel
  const baseViewModel = applyMasterNodeTreePartReadState(
    config.snapshotReadOnly ? {
      ...currentWhereUsedViewModel,
      isHistorical: true,
      readOnly: true,
      readOnlyReason: 'Saved Assembly revisions are read only.',
    } : currentWhereUsedViewModel,
    config.partRead,
  )
  const collaborationPort = config.snapshotCollaboration
  const readyRevision = baseViewModel.revision.status === 'ready'
    ? baseViewModel.revision
    : null
  const exactRevisionSummary = revisionSummary
    && revisionSummaryRead?.status !== 'error'
    && issueRevision
    && revisionSummary.partId === context.partId
    && revisionSummary.releaseNodeId === issueRevision.node.id
    && revisionSummary.checkinId === (issueReadyRevision?.checkin.id ?? null)
    ? revisionSummary
    : undefined
  const exactRevisionSummaryRead = revisionSummaryRead
    && issueRevision?.node.kind === 'release'
    && revisionSummaryRead.target.partId === context.partId
    && revisionSummaryRead.target.releaseNodeId === issueRevision.node.id
    ? revisionSummaryRead
    : undefined
  /**
   * A released revision freezes its files and its note, never its issues
   * (principle 5, R189, R208, contract §1). So being historical is no longer
   * part of the issue write gate: on Rev 1 of a node an org member raises,
   * comments, closes, reopens, archives, restores and deletes exactly as on
   * the latest revision, and the raise carries that revision's own number.
   * The Files region keeps its own standing from `files.editable` and the
   * project's file authority, so nothing here loosens a frozen file set.
   * What is still refused: a visitor or a view-only person (the port's
   * `canCreate`), a Change's saved content, and a revision under review.
   */
  const savedChangeContent = baseViewModel.isHistorical
    && readyRevision?.node.kind === 'change'
  const canWriteIssues = Boolean(
    collaborationPort?.issues.canCreate
    && issueRevision
    && readyRevision?.canCreateComments !== false
    && !savedChangeContent
    && !config.reviewEntry?.writeLockReason,
  )
  const writeDisabledReason = savedChangeContent
    ? baseViewModel.readOnlyReason
    : readyRevision?.canCreateComments === false
      ? 'Comments are unavailable until this Change has a saved revision.'
      : collaborationPort?.issues.disabledReason
        ?? config.reviewEntry?.writeLockReason
        ?? 'Issue creation is unavailable in this view.'
  const viewModel = collaborationPort && issueRevision
    ? {
        ...baseViewModel,
        readOnly: !canWriteIssues,
        readOnlyReason: canWriteIssues
          ? 'New collaboration targets the file you explicitly choose.'
          : writeDisabledReason,
      }
    : baseViewModel
  const snapshotActions = shownRevisionNode
    ? createMasterNodeTreeSnapshotActions({
        partId: context.partId,
        revision: context.revision,
        snapshot: {
          nodeId: shownRevisionNode.id,
          revisionNumber: shownRevisionNode.revisionNumber,
          draftId: shownDraftId,
          checkinId: readyRevision?.checkin.id ?? null,
        },
        files: readyRevision?.checkin.files ?? [],
        explicitFileVersionId,
        canWriteIssues,
        writeDisabledReason,
        lastViewerMode: collaborationPort?.viewer.lastMode,
      })
    : null
  const structureActions = config.structureActions && part
    ? createMasterNodeTreeSideCardStructureActions({
        projectId: config.projectId,
        port: config.structureActions.port,
        structure: config.structureActions.structure,
        definition: {
          partId: part.id,
          kind: part.kind,
          name: part.name,
          occurrenceCount: context.occurrencePaths.length,
        },
        occurrencePath: context.occurrencePath,
        revision: baseViewModel.isHistorical ? 'historical' : 'current',
        rename: config.structureActions.rename,
      })
    : undefined

  /**
   * The tile's reply count, moved as the viewer's own reply lands and as a
   * held reply delete goes out, before the list is read again.
   */
  const adjustIssueMessageCount = (issueId: string, delta: number) => {
    queryClient.setQueryData<{
      pages: MasterNodeTreeCollaborationReader[]
      pageParams: unknown[]
    }>(issuePagesKey, (current) => (current ? {
      ...current,
      pages: current.pages.map((page) => ({
        ...page,
        threads: page.threads?.map((thread) => (thread.id === issueId
          ? { ...thread, message_count: Math.max(0, (thread.message_count ?? 0) + delta) }
          : thread)),
      })),
    } : current))
  }
  /**
   * A task command's answer, put into the Issue's own read at once: the new
   * or changed row takes its place and the three counts are read back from
   * the list, so the face, the filter and the foot move before the refetch
   * lands (21-issues-tasks F7).
   */
  const patchIssueTask = (issueId: string, task: MasterNodeTreeTask) => {
    queryClient.setQueryData<MasterNodeTreeIssueProjection | null>(
      masterNodeTreeIssueDetailKey(issueId),
      (current) => {
        if (!current || !current.tasks) return current
        const held = current.tasks.some((candidate) => candidate.id === task.id)
        const tasks = held
          ? current.tasks.map((candidate) => (candidate.id === task.id ? task : candidate))
          : [...current.tasks, task]
        return {
          ...current,
          tasks,
          task_counts: {
            open: tasks.filter((candidate) => candidate.state === 'open').length,
            completed: tasks.filter((candidate) => candidate.state === 'completed').length,
            scrapped: tasks.filter((candidate) => candidate.state === 'scrapped').length,
          },
        }
      },
    )
  }
  /**
   * One list row, patched by hand in every loaded page of every bucket that
   * holds it. Two commands need it: the read, which sends no
   * `issue.changed.v1` at all (21-issues-tasks F6), and the carry, whose
   * answer the tile's slot reads before the refetch lands (F8). `moved` says
   * whether the row is already as asked, so a page nothing changes in keeps
   * its identity and nothing re-renders for it.
   */
  const patchIssueRow = (
    issueId: string,
    patch: Partial<MasterNodeTreeIssueRow>,
    moved: (thread: MasterNodeTreeIssueRow) => boolean,
  ) => {
    const readPage = (page: MasterNodeTreeCollaborationReader) => (
      page.threads?.some((thread) => thread.id === issueId && moved(thread))
        ? {
            ...page,
            threads: page.threads.map((thread) => (thread.id === issueId
              ? { ...thread, ...patch }
              : thread)),
          }
        : page
    )
    queryClient.setQueriesData<
      { pages: MasterNodeTreeCollaborationReader[]; pageParams: unknown[] }
      | MasterNodeTreeCollaborationReader
    >({ queryKey: collaborationQueryKey }, (current) => {
      if (!current) return current
      if ('pages' in current) return { ...current, pages: current.pages.map(readPage) }
      return readPage(current)
    })
  }
  /**
   * The Issue as the server holds it now, read past the key's freshness
   * window: the judge below is asking what happened, so a held answer is no
   * answer at all.
   */
  const readIssueNow = (issueId: string) => {
    if (!readIssueDetail) return Promise.resolve(null)
    return queryClient.fetchQuery<MasterNodeTreeIssueProjection | null>({
      queryKey: masterNodeTreeIssueDetailKey(issueId),
      queryFn: ({ signal }) => readIssueDetail({ issueId, ...ISSUE_DETAIL_READ, signal }),
      staleTime: 0,
    })
  }
  /**
   * A lifecycle command whose answer was lost may well have landed: the
   * request reached the server and only the answer went missing, so the line
   * that asks for a retry would be a refusal over a view that has already
   * moved (G4 fix 1). The Issue is read once and the read is the judge. It
   * stands in the state the command asked for: the command is done, its
   * identity is settled, and the caller runs its own success path on this
   * answer. Anything else, a read that itself failed included, keeps the
   * identity so the next press replays the same command, and the caller
   * shows the retry line.
   */
  const judgeLostIssueCommand = async (
    error: unknown,
    intent: IssueCommandIntent,
    identityVerb: string,
    issueId: string,
  ): Promise<MasterNodeTreeIssueProjection | null> => {
    if (!issueCommandAnswerLost(error) || !readIssueDetail) return null
    let issue: MasterNodeTreeIssueProjection | null
    try {
      issue = await readIssueNow(issueId)
    } catch {
      return null
    }
    if (!issue || !issueCommandLanded(intent, issue)) return null
    commands.settle(identityVerb, issueId)
    return issue
  }
  /**
   * The Issue's own two reads, cancelled and removed: the detail read that
   * carries its tasks and the comments pages. Both are 404s once the Issue is
   * deleted, so nothing is left to refetch them (G4 fix 4).
   */
  const forgetIssueReads = async (issueId: string) => {
    const keys = [masterNodeTreeIssueDetailKey(issueId), ['issue-messages', issueId]]
    for (const queryKey of keys) {
      await queryClient.cancelQueries({ queryKey })
      queryClient.removeQueries({ queryKey })
    }
  }
  /**
   * The caller has read this Issue (21-issues-tasks F6). A refetch made
   * before the server wrote `last_read_at` would bring the mark back, so the
   * row is patched here and the dot clears at once and stays cleared.
   */
  const clearIssueUnread = (issueId: string) => {
    patchIssueRow(issueId, { unread: false }, (thread) => Boolean(thread.unread))
  }
  /**
   * A person in the org, whatever they may write. The port names the
   * signed-in subject in `identity.ownerKey` and stands `'unknown-owner'` in
   * its place when nobody is signed in
   * (`use-master-node-tree-snapshot-collaboration-port.tsx`), which is the
   * one thing this card knows about a share-link visitor: they have no
   * `/me`. A member the write gate stops is a member still (parity 11).
   */
  const readerIsMember = Boolean(
    issueFeature?.identity.ownerKey && issueFeature.identity.ownerKey !== 'unknown-owner',
  )
  const refreshExactRevision = async () => {
    // This client's own command reading the list back: every loaded page is
    // re-read, in order, because the row the command moved may sit on any of
    // them. A live event's refetch is the narrower one, the first page alone.
    await Promise.all([
      issueFeature ? issueList.refetchEveryPage() : legacyCollaboration.refetch(),
      queryClient.invalidateQueries({
        queryKey: viewerIssueListKeyPrefix(config.projectId, context.partId),
      }),
    ])
  }
  /**
   * A stop this client can prove before the command goes out: it carries a
   * code, so the refusal table says its sentence rather than the unknown
   * failure's retry line (code 23, principle 13).
   */
  const composeRefusal = (message: string) => (
    Object.assign(new Error(message), { code: 'compose_refused' })
  )
  // The compose target for a file version the caller names outright. It keeps
  // the write gate the explicit-selection path applies, and refuses a version
  // that is not a live member of the selected revision.
  const composeTargetForFileVersion = (fileVersionId: string) => {
    if (!readyRevision) return null
    if (!canWriteIssues) throw composeRefusal(writeDisabledReason)
    const file = readyRevision.checkin.files.find((candidate) => (
      candidate.fileVersionId === fileVersionId && candidate.fileDeletedAt === null
    ))
    if (!file) throw composeRefusal('That file is not part of the selected revision.')
    return {
      partId: context.partId,
      nodeId: readyRevision.node.id,
      checkinId: readyRevision.checkin.id,
      fileId: file.fileId,
      fileVersionId: file.fileVersionId,
    }
  }
  /**
   * The open Issue, on the selected-Issue controller both cards share (G5a).
   * Its host is the viewer's (the same person, organization and project,
   * with their read and write access) under the canvas's own write gate
   * (`canWriteIssues`). While that access is still being read, or its read
   * failed once, nothing is known against the person: the canvas's own gate
   * stands alone, as it did before (DF2), so no access-loss panel shows and
   * no verb goes off for a question not answered yet. A host that hands the
   * card no viewer host reads as the feature's own person, who may read.
   */
  const viewerIssueHost = collaborationPort?.viewer.issueHost
  const viewerAccessKnown = Boolean(viewerIssueHost) && (viewerIssueHost?.access ?? 'known') === 'known'
  const canComment = Boolean(
    (collaborationPort?.issues.canComment ?? collaborationPort?.issues.canCreate)
    && issueRevision
    && (viewerIssueHost?.canCommentOn?.({
      partId: context.partId,
      releaseNodeId: issueRevision.node.id,
      draftId: shownDraftId,
    }) ?? true)
    && readyRevision?.canCreateComments !== false
    && !savedChangeContent
    && !config.reviewEntry?.writeLockReason,
  )
  const canvasIssueHost: SelectedIssueHost | undefined = issueFeature ? {
    actorId: viewerIssueHost?.actorId ?? issueFeature.identity.ownerKey,
    organizationId: viewerIssueHost?.organizationId ?? issueFeature.identity.organizationId,
    projectId: config.projectId,
    canRead: viewerAccessKnown ? Boolean(viewerIssueHost?.canRead) : true,
    canCommentOn: viewerIssueHost?.canCommentOn,
    readDisabledReason: viewerAccessKnown ? viewerIssueHost?.readDisabledReason ?? null : null,
    canComment: Boolean(canComment && (viewerAccessKnown
      ? (viewerIssueHost?.canComment ?? viewerIssueHost?.canWrite) : true)),
    commentDisabledReason: !canComment
      ? collaborationPort?.issues.commentDisabledReason ?? writeDisabledReason
      : viewerAccessKnown ? viewerIssueHost?.commentDisabledReason ?? null : null,
    canWrite: Boolean(canWriteIssues && (viewerAccessKnown ? viewerIssueHost?.canWrite : true)),
    writeDisabledReason: !canWriteIssues ? writeDisabledReason
      : viewerAccessKnown ? viewerIssueHost?.writeDisabledReason ?? null : null,
    ...(viewerIssueHost?.reportAccessRefusal ? { reportAccessRefusal: viewerIssueHost.reportAccessRefusal } : {}),
  } : undefined
  // The list row stands in for the Issue while its own read is out; an Issue
  // past the list's loaded pages is its read alone (G5 code 2).
  const openIssueRow = issueDetailId
    ? baseViewModel.issues.items.find((item) => item.id === issueDetailId)
      ?? (issueDetailRead.data?.id === issueDetailId ? issueDetailRead.data : undefined)
    : undefined
  const selectedIssue = useSelectedIssue({
    feature: issueFeature,
    host: canvasIssueHost,
    selected: (openIssueRow ?? null) as IssueProjectionWire | null,
    detailKey: canvasIssueDetailKey,
    draftStore: canvasIssueDraftStore,
    // The canvas's read on open, its own reads of a changed Issue and what
    // each change leaves on its list (canvas-issue-wiring.ts).
    ...canvasIssueWiring({
      openIssueId: issueDetailId,
      issueBucket,
      dismissLayer: () => controller.actions.dismissTopLayer(),
      readList: refreshExactRevision,
      readIssue: refreshIssueRead,
      readReplies: (issueId) => queryClient.invalidateQueries({ queryKey: ['issue-messages', issueId] }),
      readFieldEchoes: () => Promise.all([
        queryClient.invalidateQueries({ queryKey: masterNodeTreeProjectSummariesKeyPrefix(config.projectId) }),
        queryClient.invalidateQueries({ queryKey: ['annotations'] }),
      ]),
      forgetIssue: async (issueId) => {
        // The id is held so neither read asks for it again (G4 fix 4).
        deletedIssues.current.add(issueId)
        await forgetIssueReads(issueId)
      },
      clearUnread: clearIssueUnread,
      adjustReplyCount: adjustIssueMessageCount,
      noteClosed: () => setIssueClosedNote(true),
      moveBucket: moveIssueBucket,
      ...(readerIsMember && issueFeature?.recordRead ? {
        // The read carries `X-Operation-ID` like every other command, under
        // one identity per open that a lost answer keeps (G5 fix 1); a reply
        // reached while reading posts under a fresh one (G5c).
        postRead: (issueId: string, { fresh = false }: { fresh?: boolean } = {}) => {
          const verb = fresh ? 'read-reached' : 'read'
          if (fresh) commands.settle(verb, issueId)
          return commands.run(verb, issueId, null, (operationId) => (
            issueFeature.recordRead!({ projectId: config.projectId, issueId, operationId })
          ))
        },
      } : {}),
    }),
  })
  // The canvas's unsent reply lives while its Issue is open, and no longer.
  useEffect(() => { keepCanvasIssueDraft(issueDetailId) }, [issueDetailId])
  // Card 5.31 (5.24 call 5): someone else deleted an Issue. It is never read again here, and when it is open the view
  // closes quietly, as this card's own delete does (the list reads again through the freshness hook), never a 404 and
  // "Issue unavailable". Its layer goes with every layer over it (a menu opened on the Issue, 5.31 review P2), and the
  // focus goes back where that Issue was opened from. The 3D viewer does the same through its pins service (5.24).
  const layersRef = useRef(context.layers)
  layersRef.current = context.layers
  useEffect(() => onIssueDeleted(queryClient, ({ projectId, issueId }) => {
    if (projectId !== config.projectId) return
    deletedIssues.current.add(issueId)
    const at = (layers: readonly MasterNodeTreeSideCardLayer[]) => layers.findLastIndex((layer) => (
      layer.kind === 'thread-detail' && layer.issueId === issueId
    ))
    const index = at(layersRef.current)
    if (index < 0) return
    const focusOrigin = layersRef.current[index]?.focusOrigin ?? null
    onContextChange((current) => {
      const shown = current ? at(current.layers) : -1
      return current && shown >= 0 ? { ...current, layers: current.layers.slice(0, shown) } : current
    })
    queueMicrotask(() => { focusOrigin?.focus() })
  }), [config.projectId, onContextChange, queryClient])
  useEffect(() => () => { keepCanvasIssueDraft(null) }, [])
  const interaction: MasterNodeTreeSideCardInteraction | undefined = (
    collaborationPort && issueRevision && snapshotActions
  ) ? {
      actions: snapshotActions,
      viewerId: issueFeature?.identity.ownerKey ?? null,
      mentionPeople,
      explicitFileVersionId,
      scopeKey: `${issueFeature?.identity.ownerKey ?? 'unknown-owner'}:${issueFeature?.identity.organizationId ?? 'unknown-org'}:${config.projectId}:${context.partId}:${issueReadyRevision?.checkin.id ?? issueRevision.node.id}:${explicitFileVersionId ?? 'no-file'}`,
      // person:node@rev, the prototype's own draft key (R287).
      draftKey: `${issueFeature?.identity.ownerKey ?? 'unknown-owner'}:${issueRevision.node.id}@${issueRevision.node.revisionNumber ?? 'no-rev'}`,
      onExplicitFileChange: setExplicitFileVersionId,
      // Draft reads name their FROM revision; a pending source never names latest.
      raiseRefusedOnRevision: shownDraftId ? shownDraft?.fromRevision ?? null : null,
      // One bucket, one owner (G4 fix 2): the region draws `issueBucket` and
      // moves it through this alone.
      issueBucket,
      pinScope,
      onPinScopeChange: setPinScope,
      issueBucketPending: Boolean(issueFeature) && issuePages.isPlaceholderData,
      issueClosedNote,
      onIssueBucketChange: moveIssueBucket,
      ...(issueFeature ? {
        // The search and filters are the bucket read's (LIST-02): a host
        // with no issue feature reads the whole revision, which takes none,
        // so it is offered none (CF5).
        issueFilters,
        issueReadFilters,
        onIssueFiltersChange: setIssueFilters,
        issuePaging: {
          hasMore: issuePages.hasNextPage,
          loading: issuePages.isFetchingNextPage,
          // The list's own line, the one an unreadable list already carries.
          // A refused cursor is not one of these: §6 has the front end read
          // the list again from its first page with NO line, and the effect
          // below does exactly that, so the pager says nothing while it
          // happens (G5 code 6).
          error: issuePages.isFetchNextPageError
            && !issueListCursorRefused(issuePages.error)
            ? 'Issues could not be loaded for this revision.'
            : null,
          // One page out at a time: a press while a page is in flight joins it.
          loadMore: () => {
            if (!issuePages.hasNextPage) return
            void issueList.loadMore()
          },
        },
      } : {}),
      onCreateIssue: async ({ title, body, severity, issueType, fileVersionId, operationId, mentions, task }) => {
        if (shownDraftId) {
          throw composeRefusal(shownDraft
            ? raiseOnRevisionLine(shownDraft.fromRevision)
            : 'Issue creation is unavailable.')
        }
        // A named file version targets that member of the revision directly;
        // without one the explicit file selection drives the command, as before.
        const target = fileVersionId
          ? composeTargetForFileVersion(fileVersionId)
          : snapshotActions.compose.target
        if (!target) throw composeRefusal(snapshotActions.compose.reason ?? 'Issue creation is unavailable.')
        // An Issue is raised on a revision by its number (21-issues-tasks F0).
        const revisionNumber = issueRevision.node.revisionNumber
        if (revisionNumber === null) throw composeRefusal('Issue creation is unavailable.')
        // The composer holds its own identity across retries; a host that
        // passes none takes the store's, keyed by the file version the raise
        // is about and by the body typed, so a retry is the same raise.
        const raiseSubject = target.fileVersionId ?? target.nodeId
        const created = await commands.run('raise', raiseSubject, {
          title,
          body,
          severity,
          issueType: issueType ?? null,
          mentions: mentions ?? [],
          task: task ?? null,
          // The rest of what the raise carries: a raise made on another
          // revision, or over another draft, is another command.
          revisionNumber,
          draftId: shownDraftId,
          fileId: target.fileId,
        }, async (raiseIdentity) => (issueFeature
          ? await issueFeature.createIssue({
              projectId: config.projectId,
              partId: target.partId,
              nodeId: target.nodeId,
              revisionNumber,
              draftId: shownDraftId,
              fileId: target.fileId,
              fileVersionId: target.fileVersionId,
              title,
              body,
              severity,
              ...(issueType ? { issueType } : {}),
              ...(mentions?.length ? { mentions } : {}),
              // "+ Task" from the region foot: the raise births the Finding
              // with the task on it, `born_as_task` true (R124).
              ...(task ? { task } : {}),
              operationId: operationId ?? raiseIdentity,
            })
          : (await collaborationPort.issues.create({
              projectId: config.projectId,
              partId: target.partId,
              nodeId: target.nodeId,
              revisionNumber,
              draftId: shownDraftId,
              fileId: target.fileId,
              fileVersionId: target.fileVersionId,
              title,
              body,
              severity,
              ...(issueType ? { issueType } : {}),
              ...(mentions?.length ? { mentions } : {}),
              operationId: operationId ?? raiseIdentity,
            }), null)))
        await refreshExactRevision()
        return created ? { issueId: created.id } : undefined
      },
      onOpenViewer: (action) => {
        const target = snapshotActions[action].target
        if (target) config.onOpenViewer?.(target, pinSourceRef.current)
      },
      ...(issueFeature ? { issueSession: selectedIssue } : {}),
      issueDetail: {
        issueId: issueDetailId,
        resolvingBucket: layerIssueResolving,
        // What the Issue's own read says, which is what the view draws from:
        // `gone` is the server's 404 and the one answer that reads
        // unavailable, and any later good read takes its place (G5 code 2).
        issueStatus: !issueDetailId || !readIssueDetail
          ? ('idle' as const)
          : issueDetailRead.isPending
            ? ('pending' as const)
            : issueDetailRead.isError
              ? (issueRefusalIsGone(issueDetailRead.error) ? ('gone' as const) : ('error' as const))
              : issueDetailRead.data
                ? ('ready' as const)
                : ('gone' as const),
      },
      ...(readIssueDetail ? {
        issueTasks: {
          issueId: issueDetailId,
          status: !issueDetailId
            ? ('idle' as const)
            : issueDetailRead.isPending
              ? ('pending' as const)
              : issueDetailRead.isError
                ? ('error' as const)
                : ('ready' as const),
          items: issueDetailRead.data?.tasks ?? [],
          error: issueDetailRead.error instanceof Error ? issueDetailRead.error.message : null,
        },
      } : {}),
      ...(issueFeature?.carry ? {
        // Offered on a released revision, the latest or an older one (R189),
        // and never while a draft is on show (R38). The rest of the rule is
        // the view's: an open, unarchived Issue, and never a visitor's.
        carryOffered: !shownDraftId && readyRevision?.node.kind === 'release',
        onCarry: async (issueId: string, on: boolean) => {
          let marked: MasterNodeTreeIssueProjection
          try {
            marked = await commands.run('carry', issueId, { on }, (operationId) => (
              issueFeature.carry!({
                projectId: config.projectId,
                issueId,
                on,
                operationId,
              })
            ))
          } catch (error) {
            const judged = await judgeLostIssueCommand(error, { verb: 'carry', on }, 'carry', issueId)
            if (!judged) throw error
            marked = judged
          }
          // The answer's own mark, on the row the list holds, so the tile's
          // slot follows the press, and on the Issue's own read, so its view
          // offers Unmark at once; the refetch then confirms it.
          patchIssueRow(issueId, { carry: marked.carry }, (thread) => thread.carry !== marked.carry)
          queryClient.setQueryData<MasterNodeTreeIssueProjection | null>(
            masterNodeTreeIssueDetailKey(issueId),
            (current) => (current ? { ...current, carry: marked.carry } : current),
          )
          await refreshExactRevision()
        },
      } : {}),
      ...(issueFeature ? {
        // The five task commands (R60, R124). Each patches the Issue's own
        // read so the list and its counts move at once, then reads it and the
        // revision's list again; a refusal is the caller's to word.
        ...(issueFeature.createTask ? {
          onCreateTask: async (input: { issueId: string; command: NewTaskWire }) => {
            const created = await commands.run(
              'create-task',
              input.issueId,
              input.command,
              (operationId) => issueFeature.createTask!({
                projectId: config.projectId,
                issueId: input.issueId,
                command: input.command,
                operationId,
              }),
            )
            patchIssueTask(input.issueId, created)
            await Promise.all([refreshIssueDetail(), refreshExactRevision()])
            return created
          },
        } : {}),
        ...(issueFeature.updateTask ? {
          onUpdateTask: async (input: { taskId: string; command: UpdateTaskCommandWire }) => {
            // A field saved on its own blur is that field's own command, so
            // two fields saved one after the other never join each other's
            // flight: the identity is keyed on the task and the keys it
            // carries (code 17).
            const fieldKeys = input.command.fields
              ? Object.keys(input.command.fields).sort().join(',')
              : ''
            const saved = await commands.run(
              'update-task',
              fieldKeys ? `${input.taskId}:field:${fieldKeys}` : input.taskId,
              input.command,
              (operationId) => issueFeature.updateTask!({
                projectId: config.projectId,
                taskId: input.taskId,
                command: input.command,
                operationId,
              }),
            )
            patchIssueTask(saved.thread_id, saved)
            await Promise.all([refreshIssueDetail(), refreshExactRevision()])
            return saved
          },
        } : {}),
        ...(issueFeature.completeTask ? {
          onCompleteTask: async (input: { taskId: string; command?: CompleteTaskCommandWire }) => {
            const done = await commands.run(
              'complete-task',
              input.taskId,
              input.command ?? null,
              (operationId) => issueFeature.completeTask!({
                projectId: config.projectId,
                taskId: input.taskId,
                ...(input.command ? { command: input.command } : {}),
                operationId,
              }),
            )
            patchIssueTask(done.thread_id, done)
            await Promise.all([refreshIssueDetail(), refreshExactRevision()])
            return done
          },
        } : {}),
        ...(issueFeature.scrapTask ? {
          onScrapTask: async (input: { taskId: string }) => {
            const scrapped = await commands.run('scrap-task', input.taskId, null, (operationId) => (
              issueFeature.scrapTask!({
                projectId: config.projectId,
                taskId: input.taskId,
                operationId,
              })
            ))
            patchIssueTask(scrapped.thread_id, scrapped)
            await Promise.all([refreshIssueDetail(), refreshExactRevision()])
            return scrapped
          },
        } : {}),
        ...(issueFeature.reopenTask ? {
          onReopenTask: async (input: { taskId: string; ownerId?: string | null }) => {
            const reopened = await commands.run(
              'reopen-task',
              input.taskId,
              { ownerId: input.ownerId ?? null },
              (operationId) => issueFeature.reopenTask!({
                projectId: config.projectId,
                taskId: input.taskId,
                ...(input.ownerId ? { ownerId: input.ownerId } : {}),
                operationId,
              }),
            )
            patchIssueTask(reopened.thread_id, reopened)
            await Promise.all([refreshIssueDetail(), refreshExactRevision()])
            return reopened
          },
        } : {}),
        // The Issue's comments and its own read are marked stale, and the
        // ones on show are read again; the list is read again too.
        onRefetchIssue: async (issueId: string) => {
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['issue-messages', issueId] }),
            refreshIssueRead(issueId),
            refreshExactRevision(),
          ])
        },
        onUploadImage: async ({ issueId, messageId, operationId, file, signal }: {
          issueId: string
          messageId: string | null
          operationId: string
          file: File
          signal?: AbortSignal
        }) => {
          const attachment = await issueFeature.uploadImage({
            projectId: config.projectId,
            issueId,
            messageId,
            operationId,
            file,
            ...(signal ? { signal } : {}),
          })
          if (!messageId) await refreshExactRevision()
          return attachment
        },
        onRemoveImageIntent: async ({ issueId, messageId, operationId, attachmentId }: {
          issueId: string
          messageId: string | null
          operationId: string
          attachmentId?: string
        }) => {
          await issueFeature.removeImageIntent({
            projectId: config.projectId,
            issueId,
            messageId,
            operationId,
            ...(attachmentId ? { attachmentId } : {}),
          })
          if (!messageId) await refreshExactRevision()
        },
        onGetImageUrl: issueFeature.getImageUrl,
      } : {}),
    } : undefined

  const closeImmediately = useCallback(() => {
    controller.actions.close()
    onClearSelection()
  }, [controller.actions, onClearSelection])
  const dismissImmediately = useCallback(() => {
    if (context.layers.length > 0) controller.actions.dismissTopLayer()
    else closeImmediately()
  }, [closeImmediately, context.layers.length, controller.actions])
  const openFileHistory = (
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin,
  ) => {
    // A revision's file, or the shown draft's own or kept file (R263).
    const matches = (candidate: { fileId: string; fileVersionId: string } | null) => (
      candidate !== null && candidate.fileId === fileId && candidate.fileVersionId === fileVersionId
    )
    const revisionFile = viewModel.files.items.find(matches)
    const ownFile = shownDraft?.files.find(matches)
    const keptFile = [shownDraft?.keptModel ?? null, shownDraft?.keptDrawing ?? null].find(matches)
    const file = revisionFile
      ? { fileName: revisionFile.fileName, fileType: revisionFile.fileType, createdAt: revisionFile.createdAt }
      : ownFile
        ? { fileName: ownFile.fileName, fileType: ownFile.fileType, createdAt: ownFile.addedAt }
        : keptFile && shownDraft
          ? { fileName: keptFile.fileName, fileType: keptFile.fileType, createdAt: shownDraft.startedAt }
          : null
    if (!file || !config.onOpenFileHistory) return

    controller.actions.openLayer({
      kind: 'file-history',
      fileId,
      fileVersionId,
      focusOrigin: focusOrigin ?? null,
    })
    const request: MasterNodeTreeFileHistoryRequest = {
      projectId: config.projectId,
      fileId,
      fileVersionId,
      fileName: file.fileName,
      fileType: file.fileType,
      fileCreatedAt: file.createdAt,
      focusOrigin: focusOrigin?.element ?? null,
      ...(config.onInspectFileVersion
        ? { onSelectVersion: config.onInspectFileVersion }
        : {}),
    }
    config.onOpenFileHistory(request, () => {
      onContextChange((current) => {
        if (!current) return null
        if (current.layers.at(-1)?.kind !== 'file-history') return current
        return dismissMasterNodeTreeSideCardLayer(current).context
      })
    })
  }
  const requestTransition = useCallback((transition: () => void) => {
    if (!guardTransitions) {
      transition()
      return
    }
    void confirmBeforeLeave().then((allowed) => {
      if (allowed) transition()
    })
  }, [confirmBeforeLeave, guardTransitions])
  // The exact Activity subject opens (#62): a thread names its own bucket and
  // the guarded thread detail open switches to it, so a denied guard leaves
  // the bucket untouched. A file rides the existing project-file inspection
  // route when the host provides it, so Back restores the Activity view,
  // scroll, Part, and revision.
  //
  // The bucket finder. The Activity open and the thread-detail layer both take
  // it, so a layer pushed from elsewhere (30-queue's deep link) lands on an
  // issue in any bucket without a second door (21-issues-tasks F3). The shown
  // list answers first; anything else is read by id (`GET /issues/{id}`),
  // which names the bucket from the Issue's own status and archive marker, so
  // an Issue past the first page of any list is found without walking the
  // lists (21-issues-tasks F5).
  const resolveIssueBucket = async (issueId: string) => {
    if (!releaseNodeId) return null
    if (collaboration.data?.threads?.some((issue) => issue.id === issueId)) return issueBucket
    const readIssue = issueFeature?.readIssue
    if (!readIssue) return null
    try {
      // The Issue's own key, so the Tasks face reads the same answer rather
      // than asking for it again (21-issues-tasks F7).
      const issue = await queryClient.fetchQuery({
        queryKey: masterNodeTreeIssueDetailKey(issueId),
        queryFn: ({ signal }) => readIssue({ issueId, ...ISSUE_DETAIL_READ, signal }),
        staleTime: ISSUE_DETAIL_FRESH_MS,
      })
      if (!issue) return null
      if ('archived_at' in issue && issue.archived_at) return 'archived'
      return issueIsClosed(issue) ? 'closed' : 'open'
    } catch {
      // An Issue out of reach names no bucket; the layer reads unavailable.
      return null
    }
  }
  const openActivityIssue = async ({ issueId, focusOrigin }: {
    issueId: string
    focusOrigin?: MasterNodeTreeFocusOrigin | null
  }) => {
    if (!releaseNodeId) return
    const bucket = await resolveIssueBucket(issueId)
    requestTransition(() => {
      // The bucket switch belongs to the guarded transition: a denied draft
      // guard must leave the visible bucket and its read key untouched.
      if (bucket) moveIssueBucket(bucket)
      controller.actions.openLayer({
        kind: 'thread-detail',
        issueId,
        focusOrigin: focusOrigin ?? null,
      })
    })
  }
  // The landing seam (21-issues-tasks F3). A thread-detail layer pushed from
  // elsewhere, by 30-queue's deep-link reader on a mention row, names an
  // issue plainly, in whatever bucket it sits. It walks the buckets itself,
  // through the same resolver the Activity open takes, and the region's
  // bucket follows; only an issue in none of the three reads unavailable.
  const resolveIssueBucketRef = useRef(resolveIssueBucket)
  // The walk reads this render's buckets and keys, so the seam holds the
  // latest one rather than re-running on every render.
  useEffect(() => { resolveIssueBucketRef.current = resolveIssueBucket })
  const resolvedLayerIssueRef = useRef<string | null>(null)
  const layerIssueShown = Boolean(issueDetailId
    && collaboration.data?.threads?.some((issue) => issue.id === issueDetailId))
  useEffect(() => {
    if (!issueDetailId) {
      // The layer is gone: the next open of any Issue may walk again.
      resolvedLayerIssueRef.current = null
      return
    }
    if (!releaseNodeId || !issueFeature) return
    if (layerIssueShown) {
      // It landed. The walk is done for this Issue and does not run again
      // for it: a close or an archive made here takes the row out of the
      // list under the person, and that is a lifecycle move, not a landing,
      // so it must not move the pill (G4 fix 2). Another Issue's layer
      // carries another id and walks on its own.
      resolvedLayerIssueRef.current = issueDetailId
      return
    }
    // A read still in flight is not a miss.
    if (!collaboration.isSuccess) return
    if (resolvedLayerIssueRef.current === issueDetailId) return
    resolvedLayerIssueRef.current = issueDetailId
    void (async () => {
      setLayerIssueResolving(true)
      try {
        const bucket = await resolveIssueBucketRef.current(issueDetailId)
        if (bucket) moveIssueBucket(bucket)
        // No bucket: the read was out of reach this time, so the walk is not
        // pinned to that answer. A later run may name the bucket, and the
        // view reads the Issue from its own key either way, so nothing here
        // can hold "Issue unavailable" over an Issue the client can read
        // (G5 code 2).
        else resolvedLayerIssueRef.current = null
      } finally {
        setLayerIssueResolving(false)
      }
    })()
  }, [
    collaboration.isSuccess,
    issueDetailId,
    issueFeature,
    layerIssueShown,
    moveIssueBucket,
    releaseNodeId,
  ])
  const openActivityFile = config.onInspectFileVersion
    ? ({ fileId, fileVersionId, focusOrigin }: {
      fileId: string
      fileVersionId: string
      focusOrigin?: MasterNodeTreeFocusOrigin | null
    }) => {
      config.onInspectFileVersion?.(fileId, fileVersionId, focusOrigin ?? null)
    }
    : undefined
  const selectRevision = useCallback((revision: MasterNodeTreeRevisionRoute, keepPlace = false) => {
    if (config.revisionSelectionLocked) return
    requestTransition(() => {
      // A pick that keeps the place is the workspace's to apply: the card
      // follows the route it settles on, and never runs ahead of a release
      // the part read has not caught up with. The head's drop-down goes with
      // the pick.
      if (!keepPlace || !config.onRouteChange) controller.actions.selectRevision(revision)
      else if (context.layers.at(-1)?.kind === 'revision-menu') controller.actions.dismissTopLayer()
      config.onRouteChange?.({
        partId: context.partId,
        occurrencePath: context.occurrencePath,
        revision,
        ...(keepPlace ? { keepPlace } : {}),
      })
    })
  }, [config, context.partId, context.occurrencePath, context.layers, controller.actions, requestTransition])
  const answeredRevisionRef = useRef<typeof revisionRequest>(null)
  useEffect(() => {
    if (revisionRequest && revisionRequest.partId === context.partId
      && answeredRevisionRef.current !== revisionRequest) {
      answeredRevisionRef.current = revisionRequest
      selectRevision(revisionRequest.revision, revisionRequest.keepPlace)
      onRevisionRequestSettled?.()
    }
  }, [context.partId, onRevisionRequestSettled, revisionRequest, selectRevision])
  const close = useCallback(
    () => requestTransition(closeImmediately),
    [closeImmediately, requestTransition],
  )
  const dismiss = useCallback(
    () => requestTransition(dismissImmediately),
    [dismissImmediately, requestTransition],
  )
  // A drawing row's press (R73): a revision's drawing opens the viewer in
  // its 2D mode on its Check-in; a draft's own drawing, which no Check-in
  // holds, opens the project file route, which shows a PDF in 2D.
  const openDrawing = (
    file: { fileId: string; fileVersionId: string },
    focusOrigin?: MasterNodeTreeFocusOrigin,
  ) => {
    const revisionDrawing = readyRevision?.checkin.files.find((candidate) => (
      candidate.fileId === file.fileId && candidate.fileVersionId === file.fileVersionId
    ))
    if (revisionDrawing && readyRevision) {
      const target = createMasterNodeTreeSnapshotActions({
        partId: context.partId,
        revision: context.revision,
        snapshot: {
          nodeId: readyRevision.node.id,
          revisionNumber: readyRevision.node.revisionNumber,
          draftId: shownDraftId,
          checkinId: readyRevision.checkin.id,
        },
        files: [revisionDrawing],
        explicitFileVersionId: null,
        canWriteIssues,
        writeDisabledReason,
        lastViewerMode: '2d',
      }).view2d.target
      const onOpenViewer = config.onOpenViewer
      // The viewer returns focus to what held it when it opened: the row
      // takes it back first, even after a guard asked (item 21).
      if (target && onOpenViewer) {
        requestTransition(() => {
          focusOrigin?.focus()
          onOpenViewer(target, pinSourceRef.current)
        })
      }
      return
    }
    const onInspectFileVersion = config.onInspectFileVersion
    if (onInspectFileVersion) {
      requestTransition(() => onInspectFileVersion(file.fileId, file.fileVersionId, focusOrigin ?? null))
    }
  }
  // Where a 2D/3D file lands (R223, R263, R336): the shown draft while it is
  // open, else the shown revision while the revisions read says its files are
  // editable, with or without a Check-in. That read decides it; the number is
  // never the test, because a node may be born past Rev 1.
  const shownRelease = viewModel.revision.status === 'ready' || viewModel.revision.status === 'unsupported'
    ? viewModel.revision.node
    : null
  const shownRecord = shownRelease && revisionsRead.data?.partId === context.partId
    ? revisionsRead.data.revisions.find((record) => record.releaseNodeId === shownRelease.id) ?? null
    : null
  // The revisions read says whether the shown revision takes files, and its
  // number comes from the same row: a node may be born past Rev 1 (R336), so
  // the number is never the test and never assumed.
  const firstRevisionNumber = shownRecord?.filesEditable === true ? shownRecord.revisionNumber : null
  const slotTarget = useMemo((): MasterNodeTreeSlotTarget | null => {
    if (shownDraftId) {
      return shownDraft?.state === 'open' ? { kind: 'draft', draft: shownDraft } : null
    }
    if (firstRevisionNumber === null) return null
    return {
      kind: 'first-revision',
      revisionNumber: firstRevisionNumber,
      files: readyRevision?.checkin.files ?? [],
    }
  }, [firstRevisionNumber, readyRevision?.checkin.files, shownDraft, shownDraftId])
  // The target the card shows, writable or not: an upload's row waits on it
  // (11-files fix, item 1), and a pick that lands after it closed says why.
  const shownRevisionNumber = viewModel.revision.status === 'unavailable' ? null : viewModel.revision.node.revisionNumber
  const slotScope = useMemo((): MasterNodeTreeSlotTargetRef | null => (
    shownDraftId
      ? { kind: 'draft', draftId: shownDraftId }
      : firstRevisionNumber === null ? null : { kind: 'first-revision', revisionNumber: firstRevisionNumber }
  ), [firstRevisionNumber, shownDraftId])
  const slotScopeClosedLine = !shownDraftId
    ? shownRevisionNumber === null
      ? 'That revision is read only now.'
      : `Rev ${shownRevisionNumber} is read only now.`
    : shownDraft?.state === 'in_review' ? 'This draft is in review.' : 'That draft is no longer open.'
  const draftRelatedFiles = useMemo(
    () => shownDraft ? shownDraft.files.filter((file) => file.slot === 'related') : null,
    [shownDraft],
  )
  // The shown model and drawing's processing (R166), polled while a job
  // runs; Retry queues the job again. A failure blocks nothing.
  const slotFileVersions = useMemo(() => {
    const versions = shownDraft
      ? [
          ...shownDraft.files.filter((file) => file.slot !== 'related'),
          ...[shownDraft.keptModel, shownDraft.keptDrawing].filter((file) => file !== null),
        ]
      : (readyRevision?.checkin.files ?? [])
    return versions.map((file) => file.fileVersionId)
  }, [readyRevision?.checkin.files, shownDraft])
  const fileProcessing = config.fileProcessing
  const processingIds = useMemo(() => [...new Set(slotFileVersions)].sort(), [slotFileVersions])
  const processingRead = useQuery<readonly { fileVersionId: string; status: string | null }[]>({
    // The processing feature's status family, so its kickoff and realtime
    // updates reach this read; the key is written out rather than imported.
    queryKey: ['project-artifact-status', config.projectId, processingIds.join(',')],
    enabled: Boolean(fileProcessing && config.projectId && processingIds.length > 0),
    staleTime: 15_000,
    refetchInterval: (query) => (
      query.state.status !== 'error'
      && query.state.data?.some((status) => status.status === 'queued' || status.status === 'processing')
        ? 5_000
        : false
    ),
    queryFn: ({ signal }) => fileProcessing!.readStatuses(config.projectId, processingIds, signal),
  })
  // A start the client made holds the tile (item 2): Retry is dead and reads
  // "Retrying…" until the new status is read, and a start that could not
  // queue a job reads failed with its one line, which no status read shows.
  const slotStore = masterNodeTreeSlotUploadStore(queryClient)
  const kickoffs = useSyncExternalStore(slotStore.subscribe, slotStore.getSnapshot).kickoffs
  const processing = useMemo(() => fileProcessing ? {
    statuses: new Map<string, string>((processingRead.data ?? []).flatMap((status) => (
      status.status ? [[status.fileVersionId, status.status] as const] : []
    ))),
    kickoffs,
    retry: (file: { fileVersionId: string; fileType: WireFileType }) => {
      if (slotStore.getSnapshot().kickoffs.get(file.fileVersionId)?.status === 'retrying') return
      slotStore.setKickoff(file.fileVersionId, { status: 'retrying' })
      void fileProcessing.retry({
        projectId: config.projectId,
        fileVersionId: file.fileVersionId,
        fileType: file.fileType,
      }).then(
        () => queryClient.invalidateQueries({ queryKey: ['project-artifact-status', config.projectId] })
          .then(() => slotStore.setKickoff(file.fileVersionId, null)),
        () => slotStore.setKickoff(file.fileVersionId, { status: 'failed', line: PROCESSING_START_FAILED_LINE }),
      )
    },
  } : null, [config.projectId, fileProcessing, kickoffs, processingRead.data, queryClient, slotStore])
  // A shown draft's Activity is its from-revision's with the draft's own
  // file changes merged in (R176): a model or drawing replaced the
  // from-revision's file of that slot when it held one (G6a fix 7).
  const draftActivity = useMemo(() => {
    if (!shownDraftId) return null
    const retry = () => { void draftRead.refetch() }
    if (!shownDraft) {
      const status = draftRead.isError && !draftRead.isFetching ? 'unavailable' as const : 'pending' as const
      return { status, lines: [], retry }
    }
    const from = part?.nodes.find((node) => node.kind === 'release' && node.revisionNumber === shownDraft.fromRevision)
    const fromFiles = from?.checkins.find((checkin) => checkin.id === from.promotedCheckinId)?.files ?? []
    const held = (role: 'model' | 'drawing') => fromFiles
      .find((file) => file.role === role && file.fileDeletedAt === null)?.fileName ?? null
    return {
      status: 'ready' as const,
      lines: masterNodeTreeDraftFileActivity(shownDraft, { model: held('model'), drawing: held('drawing') }),
      retry,
    }
  }, [draftRead, part, shownDraft, shownDraftId])
  // Headless Activity/Related data and interactions (#62, #63, #64, #77).
  // Subject links ride the same guarded layer stack the panel uses, so
  // returning restores the filter, Part, and revision with it.
  const sideCardData = useMasterNodeTreeSideCardData({
    projectId: config.projectId,
    canReadActivity: config.canReadActivity,
    partId: context.partId,
    checkinId,
    revisionNumber: shownDraftId ? shownDraft?.fromRevision ?? null : activityRevisionNumber,
    draftActivity,
    region: context.region,
    files: readyRevision ? readyRevision.checkin.files : null,
    relatedFiles: readyRevision ? readyRevision.checkin.relatedFiles ?? [] : null,
    snapshotDownload: config.snapshotDownload,
    draftFileVersionIds,
    fileVersionDownload: config.fileVersionDownload,
    readFileVersions: config.readFileVersions,
    draftId: slotTarget?.kind === 'draft' ? slotTarget.draft.id : null,
    draftRelatedFiles,
    partName: part?.name ?? viewModel.part?.name ?? 'this node',
    slotScope,
    slotScopeClosedLine,
    slotTarget,
    uploadSlotFile: config.uploadSlotFile,
    uploadProjectFile: config.uploadProjectFile,
    relatedAuthority: config.relatedAuthority,
    onOpenActivityIssue: openActivityIssue,
    onOpenActivityFile: openActivityFile,
    onOpenLayer: (layer) => {
      requestTransition(() => controller.actions.openLayer(layer))
    },
    onRefresh: () => config.partRead.refetch?.(),
  })
  // The runtime enriches the neutral Activity model with the exact feed,
  // and the Files region with the shown draft.
  const draftFiles = shownDraftId ? {
    status: shownDraft ? 'ready' as const : draftRead.isError ? 'unavailable' as const : 'pending' as const,
    draft: shownDraft,
    retry: draftRead.isError ? () => draftRead.refetch() : null,
  } : null
  // A carry with no draft names the next known release number. One draft
  // supplies its server target; several deliberately leave that target open.
  const nodeRevisions = revisionsRead.data?.partId === context.partId ? revisionsRead.data : null
  const openDrafts = masterNodeTreeNodeDrafts(nodeRevisions,
    part?.nodes.filter((node) => node.kind === 'release').map((node) => node.revisionNumber ?? 0) ?? [])
  const panelViewModel = {
    ...viewModel,
    sharedNodeAccess: config.sharedNodeAccess,
    issues: { ...viewModel.issues, openDrafts },
    ...(sideCardData.activityFeed
      ? { activity: { ...viewModel.activity, feed: sideCardData.activityFeed } }
      : {}),
    files: {
      ...viewModel.files,
      ...(draftFiles ? { draft: draftFiles } : {}),
      editable: shownRecord ? shownRecord.filesEditable : null,
      processing,
    },
  }
  // On a draft the preview and the card's view verbs follow the draft's own
  // model and drawing, and the kept ones otherwise (11-files fix, item 13); a
  // draft's own file, which no Check-in holds, opens on the project file route.
  const draftOwn = (slot: 'model' | 'drawing') => shownDraft?.files.find((file) => file.slot === slot) ?? null
  const draftViewFile = (action: 'open' | 'view2d' | 'view3d') => {
    if (!shownDraft) return null
    if (action === 'view3d') return draftOwn('model')
    if (action === 'view2d') return draftOwn('drawing')
    return draftOwn('model') ?? (shownDraft.keptModel ? null : draftOwn('drawing'))
  }
  const ownFileAction = { enabled: true, reason: null, target: null }
  // The pin door (21 F9): the workspace's, told what the node shows, the
  // shown draft's or revision's processed model with the drawing beside it.
  const placePinDoor = config.placePin
  const pinSourceFiles = useMemo(() => (
    placePinDoor && issueReadyRevision && !(shownDraftId && !shownDraft)
      ? {
          partId: context.partId,
          nodeId: issueReadyRevision.node.id,
          checkinId: issueReadyRevision.checkin.id,
          revisionNumber: issueReadyRevision.node.revisionNumber,
          files: issueReadyRevision.checkin.files,
          draft: shownDraft,
          writeAccess: { allowed: canWriteIssues, reason: canWriteIssues ? null : writeDisabledReason },
        }
      : null
  ), [canWriteIssues, context.partId, placePinDoor, issueReadyRevision, shownDraft, shownDraftId, writeDisabledReason])
  // A CAD model's readiness (5.21): since 3.5 a project STEP has no flat processing job, so its CAD bundle's status
  // decides, the read the viewer loads by (4.7b); never queued from here (CC48). The host's shared readiness watch
  // (cap-cad-bundle-polling D1): one chain of reads with the open viewer, paced while it prepares, kept through a
  // transient failure.
  const pinModel = pinSourceFiles ? masterNodeTreePinSourceModel(pinSourceFiles) : null
  const modelBundleStatusQuery = fileProcessing?.modelBundleStatusQuery
  const bundleModelId = pinModel?.fileType === 'cad' && modelBundleStatusQuery ? pinModel.fileVersionId : null
  const modelBundleRead = useQuery(
    bundleModelId && modelBundleStatusQuery ? modelBundleStatusQuery(bundleModelId) : NO_MODEL_BUNDLE_STATUS,
  )
  const modelBundleStatus = bundleModelId ? modelBundleRead.data ?? null : null
  const pinSourceInput = useMemo(() => {
    if (!pinSourceFiles) return null
    const readiness = (fileVersionId: string) => pinSourceModelReadiness(
      processing?.statuses.get(fileVersionId),
      fileVersionId === bundleModelId ? modelBundleStatus : null,
    )
    return {
      ...pinSourceFiles,
      processed: (fileVersionId: string) => readiness(fileVersionId) === 'ready',
      failed: (fileVersionId: string) => readiness(fileVersionId) === 'failed',
      // A model that can be viewed while its index is made, or whose index failed after that, as the watch saw it: the
      // viewer engine's own sentence for Place Pin (show-cad-indexing-progress design Decision 4; C7).
      waitingReason: (fileVersionId: string) => pinSourceIndexingReason(readiness(fileVersionId)),
    }
  }, [bundleModelId, modelBundleStatus, pinSourceFiles, processing])
  const pinSource = useMemo(
    () => pinSourceInput ? masterNodeTreePinSource(pinSourceInput) : null,
    [pinSourceInput],
  )
  // The viewer's copy keeps the choices while nothing is placeable yet: the
  // viewer's own processing can make the file on show ready (PIN-02).
  useEffect(() => {
    pinSourceRef.current = pinSourceInput ? masterNodeTreeViewerPinSource(pinSourceInput) : null
  }, [pinSourceInput])
  const guardedInteraction = interaction ? {
    ...interaction,
    ...(placePinDoor && pinSource ? {
      placePin: (input?: { issueId?: string }) => placePinDoor({ ...input, source: pinSource }),
    } : {}),
    ...(config.removePin ? { removePin: config.removePin } : {}),
    actions: shownDraft ? {
      ...interaction.actions,
      view3d: draftViewFile('view3d') ? ownFileAction : interaction.actions.view3d,
      view2d: draftViewFile('view2d') ? ownFileAction : interaction.actions.view2d,
      open: draftViewFile('open') ? ownFileAction : interaction.actions.open,
    } : interaction.actions,
    onOpenViewer: (
      action: Parameters<MasterNodeTreeSideCardInteraction['onOpenViewer']>[0],
    ) => {
      const own = draftViewFile(action)
      const onInspectFileVersion = config.onInspectFileVersion
      if (own && onInspectFileVersion) {
        requestTransition(() => onInspectFileVersion(own.fileId, own.fileVersionId, null))
        return
      }
      requestTransition(() => interaction.onOpenViewer(action))
    },
  } : undefined
  const requestedCardVerb = cardVerbRequest?.partId === context.partId ? cardVerbRequest : null
  const partLoaded = part !== null
  const partReadStatus = config.partRead.status
  const view3dReady = guardedInteraction?.actions.view3d.enabled === true
  const view2dReady = guardedInteraction?.actions.view2d.enabled === true
  const openRequestedViewer = guardedInteraction?.onOpenViewer
  const onRevisionVerb = config.onRevisionVerb
  // Thread composition needs an exact saved Check-in, but not a file. Pins,
  // and markup keep their separate file-backed requirements.
  const canCompose = Boolean(interaction)
    && viewModel.revision.status !== 'unsupported'
    && snapshotActions?.compose.enabled === true
  const composeReason = snapshotActions?.compose.reason ?? NO_FILES_THREAD_REASON
  // The header's Thread verb: the request itself travels to the regions,
  // which open the composer once per request; the effect below settles it.
  const composeRequest = requestedCardVerb?.verb === 'thread' && canCompose
    ? requestedCardVerb
    : null
  const answeredCardVerbRef = useRef<MasterNodeTreeCardVerbRequest | null>(null)
  useEffect(() => {
    if (!requestedCardVerb) {
      answeredCardVerbRef.current = null
      return
    }
    if (!partLoaded) {
      // The workspace is still loading this part's aggregate. A failed read
      // drops the intent and leaves the node selected.
      if (partReadStatus === 'error') onCardVerbRequestSettled?.(null)
      return
    }
    if (answeredCardVerbRef.current === requestedCardVerb) return
    answeredCardVerbRef.current = requestedCardVerb
    if (requestedCardVerb.verb === 'open') {
      openRequestedViewer?.('open')
      onCardVerbRequestSettled?.(null)
    } else if (requestedCardVerb.verb === 'view-3d') {
      if (view3dReady && openRequestedViewer) openRequestedViewer('view3d')
      onCardVerbRequestSettled?.(null)
    } else if (requestedCardVerb.verb === 'view-2d') {
      // The card's and the menu's Open 2D (01g): the drawing, as the side
      // card's own 2D view opens it; without one it settles quietly.
      if (view2dReady && openRequestedViewer) openRequestedViewer('view2d')
      onCardVerbRequestSettled?.(null)
    } else if (requestedCardVerb.verb === 'thread') {
      // The header's Thread verb (spec mnt-header): the Threads region with
      // the composer open; a node the card cannot compose on keeps the verb
      // and declines with the region's own reason.
      requestTransition(() => controller.actions.selectRegion('threads'))
      onCardVerbRequestSettled?.(canCompose ? null : composeReason)
    } else if (requestedCardVerb.verb === 'share') {
      const displayedPath = context.occurrencePath ? parseOccurrencePath(context.occurrencePath) : []
      const occurrencePath = displayedPath && config.snapshotReadOnly && !shownDraftId && config.shareOccurrencePath
        ? config.shareOccurrencePath(context.partId, displayedPath) : displayedPath
      if (collaborationPort?.share && part && occurrencePath && (shownDraftId || shownRevisionNode?.kind === 'release')) {
        requestTransition(() => collaborationPort.share?.open({
          partId: part.id,
          name: part.name,
          releaseNodeId: shownDraftId ? null : shownRevisionNode!.id,
          draftId: shownDraftId,
          occurrencePath,
          structureMode: config.snapshotReadOnly && !shownDraftId ? 'historical' : 'live',
          ...(config.snapshotReadOnly && !shownDraftId && config.shareInspectionRoot ? { contextRootPartId: config.shareInspectionRoot.partId, contextReleaseNodeId: config.shareInspectionRoot.releaseNodeId } : {}),
        }))
        onCardVerbRequestSettled?.(null)
      } else onCardVerbRequestSettled?.('Choose a saved revision or draft to share.')
    } else if (requestedCardVerb.verb === 'up-rev') {
      // The revision verb (R78): an unsaved issue asks first, then the host
      // starts a draft or opens the drafts window.
      const partId = requestedCardVerb.partId
      requestTransition(() => onRevisionVerb?.(partId))
      onCardVerbRequestSettled?.(null)
    }
  }, [
    canCompose,
    collaborationPort,
    config.snapshotReadOnly,
    config.shareInspectionRoot,
    config.shareOccurrencePath,
    context.occurrencePath,
    part,
    shownDraftId,
    shownRevisionNode,
    composeReason,
    controller.actions,
    onRevisionVerb,
    requestTransition,
    onCardVerbRequestSettled,
    openRequestedViewer,
    partLoaded,
    partReadStatus,
    requestedCardVerb,
    view2dReady,
    view3dReady,
  ])
  const guardedReviewEntry = config.reviewEntry?.continueReview
    ? {
        ...config.reviewEntry,
        continueReview: {
          ...config.reviewEntry.continueReview,
          onInvoke: () => requestTransition(
            config.reviewEntry!.continueReview!.onInvoke,
          ),
        },
      }
    : config.reviewEntry
  const viewPartHistory = config.revisionNavigation?.onViewPartHistory
  const returnToParent = config.revisionNavigation?.onReturnToParent
  const panel = (
    <MasterNodeTreeSideCardPanel
      composeRequest={composeRequest}
      draftRaiseRevision={shownDraftId ? shownDraft?.fromRevision ?? null : undefined}
      interaction={guardedInteraction}
      mode={mode}
      onClose={close}
      sideCardData={sideCardData.interaction}
      onLayerDismiss={dismiss}
      onLayerOpen={(layer) => {
        const open = () => requestTransition(() => controller.actions.openLayer(layer))
        if (layer.kind === 'thread-detail' && onIssueLayerOpen) {
          onIssueLayerOpen({ partId: context.partId, issueId: layer.issueId }, open)
          return
        }
        open()
      }}
      onOccurrenceSelect={(occurrencePath, options) => {
        requestTransition(() => {
          if (config.currentWhereUsed) {
            config.currentWhereUsed.onOpenOccurrence(context.partId, occurrencePath)
            return
          }
          controller.actions.selectOccurrence(occurrencePath)
          if (options?.focusRail) config.onFocusRail?.(occurrencePath)
          config.onRouteChange?.({
            partId: context.partId,
            occurrencePath,
            revision: context.revision,
          })
        })
      }}
      onOpenFileHistory={openFileHistory}
      onOpenDrawing={config.onOpenViewer || config.onInspectFileVersion ? openDrawing : undefined}
      onRegionChange={(region) => {
        requestTransition(() => controller.actions.selectRegion(region))
      }}
      onPreviewViewChange={(view) => controller.actions.selectPreviewView(view)}
      onRevisionChange={(revision) => selectRevision(revision, true)}
      presentation={presentation}
      revisionComparison={config.revisionComparison}
      revisionSummary={exactRevisionSummary}
      revisionSummaryRead={exactRevisionSummaryRead}
      revisionNavigation={config.revisionNavigation ? {
        ...config.revisionNavigation,
        onViewPartHistory: viewPartHistory ? () => requestTransition(viewPartHistory) : null,
        onReturnToParent: returnToParent ? () => requestTransition(returnToParent) : null,
      } : null}
      revisionSelectionLocked={config.revisionSelectionLocked}
      draftTag={config.draftTag ?? null}
      revisionOptions={config.revisionOptions ?? null}
      reviewEntry={guardedReviewEntry}
      structureActions={structureActions}
      viewModel={panelViewModel}
    />
  )

  return (
    <SideCardRuntimeFrame context={context} dismiss={dismiss} mode={mode}>
      {panel}
    </SideCardRuntimeFrame>
  )
}
