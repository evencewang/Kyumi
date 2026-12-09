import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { KyumiIcon } from '@/design-system'

import type {
  MasterNodeTreeFocusOrigin,
  MasterNodeTreeRevisionRoute,
  MasterNodeTreeSideCardLayer,
  MasterNodeTreeSideCardPreviewView,
  MasterNodeTreeSideCardRegion,
  MasterNodeTreeSideCardViewModel,
} from '../types'
import '../side-card.css'

import {
  SideCardCollaborators,
  SideCardHeader,
  SideCardIdentity,
  SideCardPreview,
  type SideCardPreviewChoice,
} from './SideCardChrome'
import { SideCardRegions } from './SideCardRegions'
import { focusListReturn } from '../../issue-detail/issue-focus'
import {
  setMasterNodeTreeIssueDraft,
  useMasterNodeTreeIssueDraft,
} from '../issue-draft-store'
import type { MasterNodeTreeSideCardDataInteraction } from '../use-master-node-tree-side-card-data'
import {
  DISCARD_KEPT_DRAFT_TITLE,
  SideCardComposeTakeover,
  type SideCardComposeDraft,
  type SideCardKeptDraft,
} from './SideCardComposeTakeover'
import { CanvasIssueDetail } from './CanvasIssueDetail'
import { SideCardTakeover, TakeoverHeader } from './SideCardTakeovers'
import {
  NEW_TASK_TITLE,
  TaskForm,
  type MasterNodeTreeTaskDraft,
} from './SideCardTaskSurfaces'
import { raiseOnRevisionLine } from '../lib/issue-refusals'
import { taskSelfId } from '../lib/tasks'
import { useIssueCommand } from '../lib/use-issue-command'
import { SideCardRelatedUploadTakeover } from './SideCardRelatedUploadTakeover'
import type { MasterNodeTreeSideCardInteraction } from '../../snapshot-collaboration'
import type {
  MasterNodeTreeActionCapability,
  MasterNodeTreeActionId,
  MasterNodeTreeSideCardStructureActions,
} from '../../structure-actions'
import { useMasterNodeTreeDefinitionActionNotice } from '../../structure-actions'
import type { MasterNodeTreeHistoryComparisonInteraction } from '../../revision-comparison'
import type {
  MasterNodeTreeReviewEntry,
  MasterNodeTreeRevisionSummaryReadState,
  MasterNodeTreeSideCardPresentation,
  MasterNodeTreeSideCardRuntime,
} from '../../MasterNodeTreeBrowseSurface.types'
import type { MasterNodeTreeRevisionSummary } from '../../lib/revision-summary-query'
import type { MasterNodeTreeCardRevisionOptions } from '../../browse/components/MasterNodeTreeCard'
import { EMPTY_DISPLAY } from '@/lib/ui-copy'

export interface MasterNodeTreeSideCardPanelProps {
  /** A request for the New thread composer from outside the card (the header's Thread verb); each new object opens it once. */
  composeRequest?: { partId: string } | null
  /** Present while a draft is shown; null means its FROM read is pending. */
  draftRaiseRevision?: number | null
  interaction?: MasterNodeTreeSideCardInteraction
  mode?: 'dock' | 'overlay'
  onClose: () => void
  /**
   * The headless Activity/Related/download interaction contract
   * (#62, #63, #64, #77), for the Regions handoff: the Activity feed lives on
   * `viewModel.activity.feed`, the Related group on `viewModel.files.related`,
   * and this object carries their callbacks. Accepted and currently unused —
   * the Designer lane wires it into the regions.
   */
  sideCardData?: MasterNodeTreeSideCardDataInteraction
  onLayerDismiss: () => void
  onLayerOpen: (layer: MasterNodeTreeSideCardLayer) => void
  /** `focusRail` for "Focus in graph": the keyboard moves to its rail row. */
  onOccurrenceSelect: (occurrencePath: string, options?: { focusRail?: boolean }) => void
  onOpenFileHistory: (
    fileId: string,
    fileVersionId: string,
    focusOrigin?: MasterNodeTreeFocusOrigin,
  ) => void
  /** A drawing row's press (R73): the viewer in its 2D mode on that PDF. */
  onOpenDrawing?: (file: { fileId: string; fileVersionId: string }, focusOrigin?: MasterNodeTreeFocusOrigin) => void
  onRegionChange: (region: MasterNodeTreeSideCardRegion) => void
  /** The preview's 2D or 3D pick (5.19): the side card context holds it, as it holds the region. */
  onPreviewViewChange?: (view: MasterNodeTreeSideCardPreviewView) => void
  onRevisionChange: (revision: MasterNodeTreeRevisionRoute) => void
  presentation?: MasterNodeTreeSideCardPresentation
  revisionComparison?: MasterNodeTreeHistoryComparisonInteraction
  revisionSummary?: MasterNodeTreeRevisionSummary
  revisionSummaryRead?: MasterNodeTreeRevisionSummaryReadState
  /**
   * Accepted so callers keep compiling, and unused: the card draws neither the
   * assembly revision navigation nor the Share/Review row any more (owner
   * ruling, 9 Sep 2026). Both are recorded on the issue as homeless.
   */
  revisionNavigation?: MasterNodeTreeSideCardRuntime['revisionNavigation']
  revisionSelectionLocked?: boolean
  /** The draft the node shows, in the tag's full form (R39). */
  draftTag?: string | null
  /** The stage card's drop-down rows, which the head's rev button opens too. */
  revisionOptions?: MasterNodeTreeCardRevisionOptions | null
  /** Accepted and unused - see `revisionNavigation`. */
  reviewEntry?: MasterNodeTreeReviewEntry
  structureActions?: MasterNodeTreeSideCardStructureActions
  viewModel: MasterNodeTreeSideCardViewModel
}

export function MasterNodeTreeSideCardPanel({
  composeRequest,
  draftRaiseRevision,
  interaction,
  mode = 'dock',
  onClose,
  onLayerDismiss,
  onLayerOpen,
  onOccurrenceSelect,
  onOpenFileHistory,
  onOpenDrawing,
  onRegionChange,
  onPreviewViewChange,
  onRevisionChange,
  presentation = { kind: 'revision' },
  revisionComparison,
  revisionSummary,
  revisionSummaryRead,
  revisionSelectionLocked,
  draftTag,
  revisionOptions,
  sideCardData,
  structureActions,
  viewModel,
}: MasterNodeTreeSideCardPanelProps) {
  const revisionTriggerRef = useRef<HTMLButtonElement>(null)
  const keepKeptDraftRef = useRef<HTMLButtonElement>(null)
  const [hideArchived, setHideArchived] = useState(false)
  const definitionActionNotice = useMasterNodeTreeDefinitionActionNotice()
  const partId = viewModel.status === 'closed' ? null : viewModel.part?.id ?? null
  const relatedUploadScopeKey = partId && viewModel.revision.status === 'ready'
    ? `${partId}:${viewModel.revision.checkin.id}`
    : null
  const [relatedUpload, setRelatedUpload] = useState<{
    scopeKey: string | null
    open: boolean
  }>({ scopeKey: null, open: false })
  const relatedUploadOpen = Boolean(
    relatedUploadScopeKey
      && relatedUpload.open
      && relatedUpload.scopeKey === relatedUploadScopeKey
      && sideCardData,
  )
  if (relatedUpload.open && relatedUpload.scopeKey !== relatedUploadScopeKey) {
    setRelatedUpload({ scopeKey: relatedUploadScopeKey, open: false })
  }
  // The kept new-thread draft, held outside the card in the session's own
  // store (R287, the prototype's `drafts[me + ':' + node + '@' + rev]`): so
  // the guard's sentence is true, it survives the card closing and the
  // selection moving to another node and back. The key carries the person,
  // the node and the revision, and never the file the composer is about.
  const draftKey = partId && viewModel.revision.status === 'ready'
    ? interaction?.draftKey
      ?? `${partId}:${viewModel.revision.node.id}:${viewModel.revision.checkin.id}`
    : null
  const keptDraft = useMasterNodeTreeIssueDraft(draftKey)
  const setKeptDraft = (draft: SideCardKeptDraft | null) => {
    if (!draftKey) return
    setMasterNodeTreeIssueDraft(draftKey, draft)
  }
  // The New thread composer. It takes the whole card under the head, and it
  // stays open over a thread, file or revision takeover until Cancel or Post,
  // so its open state lives here and not in the Threads region. Like a kept
  // draft it belongs to one part and dies when the card closes or the part
  // changes.
  const [compose, setCompose] = useState<{
    partId: string | null
    initial: Partial<SideCardComposeDraft> | null
  } | null>(null)
  if (compose && compose.partId !== partId) setCompose(null)
  // The preview's 2D or 3D pick (5.19, 71.7 B) is the side card context's, next to the region: it lasts while the card
  // is open on one part, through a takeover inside the card and a viewer takeover (the return origin carries it).
  // Another part, or the card closing, starts at 3D again. With no holder the preview keeps its own.
  const previewChoice: SideCardPreviewChoice | undefined = onPreviewViewChange
    ? { view: viewModel.context?.previewView ?? '3d', onChange: onPreviewViewChange }
    : undefined
  // Leaving the composer gives the focus back to the region's foot verb,
  // the one that opened it (smoothness 11). The region mounts again as the
  // composer goes, so it takes the focus on that mount.
  const [footFocusToken, setFootFocusToken] = useState(0)
  const closeCompose = () => setCompose(null)
  const leaveCompose = () => {
    setFootFocusToken((current) => current + 1)
    setCompose(null)
  }
  /**
   * A new issue on a draft (R110, R211): the from-revision's issues are all
   * workable from here, and only raising another one is refused. The verbs
   * stay pressable, as they are anywhere else (principle 13); a press says
   * the one line and does nothing at all: no composer, no guard, no request,
   * and a kept draft is left exactly where it is. True when the press was
   * answered this way.
   */
  const refuseRaiseOnDraft = () => {
    const from = draftRaiseRevision ?? interaction?.raiseRefusedOnRevision
    if (draftRaiseRevision === undefined && (from === null || from === undefined)) return false
    toast(from === null || from === undefined ? 'Issue creation is unavailable.' : raiseOnRevisionLine(from))
    return true
  }
  /**
   * The one entry to the composer. From the foot verb it opens at rest;
   * from a file it opens about that file with no kind picked (E3 2A), and
   * brings the Threads tab forward when another tab is showing.
   */
  const openCompose = ({ fileVersionId, resume }: {
    fileVersionId?: string | null
    resume?: boolean
  } = {}) => {
    if (refuseRaiseOnDraft()) return
    if (resume && keptDraft) {
      // Returning to a kept draft (6C-f): prefilled, with no notice.
      setCompose({ partId, initial: keptDraft })
      return
    }
    if (fileVersionId) {
      if (viewModel.activeRegion !== 'threads') onRegionChange('threads')
      // Nothing is preselected: the kind is the person's pick (E3 2A).
      setCompose({ partId, initial: { fileVersionId } })
      return
    }
    setCompose({ partId, initial: null })
  }
  /**
   * "Start another" beside Resume draft (smoothness 16): there is one kept
   * draft per person, node and revision, as the prototype keeps it, so the
   * kept one is asked about before an empty composer opens. Keep as draft
   * leaves it where it is and goes back.
   */
  const [startAnotherAsk, setStartAnotherAsk] = useState(false)
  const startAnother = () => {
    setStartAnotherAsk(false)
    setKeptDraft(null)
    setCompose({ partId, initial: null })
  }
  /**
   * "+ Task" in the region foot (§2.9, R124): the task form with no Issue.
   * Save raises a Finding titled with the task through the raise's own
   * `task` key, which sets `born_as_task`, and the new Issue opens at once
   * on its Tasks face, which that flag already settles.
   */
  const [taskCompose, setTaskCompose] = useState<string | null>(null)
  if (taskCompose && taskCompose !== partId) setTaskCompose(null)
  /**
   * The raise the form makes is a command like any other (G5 fix 1): its
   * identity is the runtime's, held across a retry after a lost answer, so
   * a second Save raises one Finding and one task, not two; a second press
   * while the first is still out is ignored.
   */
  const bornAsTask = useIssueCommand('task', async (draft: MasterNodeTreeTaskDraft) => {
    if (!draft.severity) throw new Error('Pick a severity.')
    return interaction!.onCreateIssue({
      title: draft.title,
      body: '',
      severity: draft.severity,
      issueType: 'finding',
      task: {
        type: draft.type,
        title: draft.title,
        owner_id: draft.ownerId,
        due: draft.due,
        fields: draft.fields,
      },
    })
  }, {
    blocked: () => !interaction,
    onDone: (raised) => {
      setTaskCompose(null)
      if (raised?.issueId) onLayerOpen({ kind: 'thread-detail', issueId: raised.issueId })
    },
  })
  const closeTaskCompose = () => {
    setTaskCompose(null)
    bornAsTask.clearLine()
  }
  // Header and card-ring requests are external events. Consume each identity
  // once after commit, including refused requests, so Strict Mode and later
  // revision changes cannot replay the toast or resurrect an old request.
  const handledComposeRequest = useRef<object | null>(null)
  const answerComposeRequest = useEffectEvent(() => {
    if (refuseRaiseOnDraft()) return
    setCompose({ partId, initial: keptDraft ?? null })
  })
  useEffect(() => {
    if (!composeRequest || composeRequest === handledComposeRequest.current) return
    handledComposeRequest.current = composeRequest
    answerComposeRequest()
  }, [composeRequest])

  // The Issue's view giving way to the list, by Back, Archive or Delete,
  // never drops the focus to the page (DF11): it goes to the Issue's tile,
  // else the Issues list's first control. A tile the list then drops (an
  // archived or deleted Issue read out of the bucket) hands the focus on to
  // the list's first control the same way. The layer's own focus origin
  // still has its say after this.
  const cardRef = useRef<HTMLElement>(null)
  const leftIssue = useRef<string | null>(null)
  const heldTile = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card) return
    const view = card.querySelector<HTMLElement>('[data-issue-view]')
    if (view) {
      leftIssue.current = view.dataset.issueView ?? null
      heldTile.current = null
      return
    }
    const list = card.querySelector<HTMLElement>('section[aria-label="Issues"]')
    const held = heldTile.current
    if (held && !held.isConnected) {
      heldTile.current = null
      focusListReturn(null, list)
    } else if (held && document.activeElement !== held) heldTile.current = null
    const left = leftIssue.current
    leftIssue.current = null
    if (!left || !list) return
    const tile = [...list.querySelectorAll<HTMLElement>('[data-mnt-focus-key]')]
      .find((row) => row.dataset.mntFocusKey === `thread:${left}`)
    if (focusListReturn(tile, list) && tile && document.activeElement === tile) heldTile.current = tile
  })

  if (viewModel.status === 'closed') return null

  if (viewModel.status === 'pending' || viewModel.status === 'error') {
    const isPending = viewModel.status === 'pending'
    return (
      <aside
        aria-label="Revision details"
        className="k-mnt-v1-9 k-mnt-side-card"
        data-mode={mode}
        data-open="true"
        data-read-only="true"
      >
        <header className="k-mnt-side-card__header">
          <div className="k-mnt-side-card__identity">
            <h2 id="k-mnt-side-card-title">Revision details</h2>
          </div>
          <KyumiIconButton
            className="k-mnt-side-card__hit"
            label="Close revision details"
            onClick={onClose}
          >
            <KyumiIcon name="close" />
          </KyumiIconButton>
        </header>
        <section className="k-mnt-side-card__region">
          {isPending ? (
            <div className="k-mnt-side-card__region-state" role="status">
              <span className="k-mnt-loading" />
              <span>Loading revision details…</span>
            </div>
          ) : (
            <div className="k-mnt-empty" role="alert">
              <strong className="k-mnt-empty__title">Could not load revision details</strong>
              <span>{viewModel.partRead.error ?? 'Try loading this Part again.'}</span>
              {viewModel.partRead.retry ? (
                <KyumiButton
                  onClick={() => { viewModel.partRead.retry?.() }}
                  variant="secondary"
                >
                  Try again
                </KyumiButton>
              ) : null}
            </div>
          )}
        </section>
      </aside>
    )
  }

  const name = viewModel.part?.name ?? 'Selected node'
  const unavailableReason = viewModel.revision.status === 'unavailable'
    ? viewModel.revision.reason
    : null
  const stackedTakeover = [...(viewModel.context?.layers ?? [])]
    .reverse()
    .find((layer) => (
      layer.kind === 'file-detail'
      || layer.kind === 'revision-detail'
      || layer.kind === 'thread-detail'
    )) ?? null
  const takeover = stackedTakeover ?? (
    viewModel.topLayer?.kind === 'file-detail'
      || viewModel.topLayer?.kind === 'revision-detail'
      || viewModel.topLayer?.kind === 'thread-detail'
      ? viewModel.topLayer
      : null
  )
  const composableFiles = viewModel.files.items.filter((file) => file.fileDeletedAt === null)
  const noticeAwareStructureActions = structureActions ? {
    ...structureActions,
    definition: {
      ...structureActions.definition,
      onAction: (action: MasterNodeTreeActionId) => definitionActionNotice.request({
        action,
        notice: structureActions.multiUseNotice,
        execute: () => structureActions.definition.onAction(action),
      }),
    },
    node: {
      ...structureActions.node,
      onAction: (action: MasterNodeTreeActionId) => definitionActionNotice.request({
        action,
        notice: viewModel.context?.occurrencePath
          ? structureActions.occurrenceMultiUseNotice?.(viewModel.context.occurrencePath) ?? null
          : null,
        execute: () => structureActions.node.onAction(action),
      }),
    },
    occurrence: (occurrencePath: string) => {
      const actionSet = structureActions.occurrence(occurrencePath)
      return {
        ...actionSet,
        onAction: (action: MasterNodeTreeActionId) => (
          definitionActionNotice.request({
            action,
            notice: structureActions.occurrenceMultiUseNotice?.(occurrencePath) ?? null,
            execute: () => actionSet.onAction(action),
          })
        ),
      }
    },
  } : undefined

  // Rename in place (01a) exactly where the menu's Edit node is offered and live.
  const renameWith = (actions: readonly MasterNodeTreeActionCapability[] | undefined) => {
    const editNode = actions?.find((action) => action.id === 'edit-node')
    return editNode?.visible && editNode.availability === 'enabled' ? structureActions?.rename : undefined
  }

  if (presentation.kind === 'revisionless-root' && viewModel.part) {
    // The node's definition verbs, Edit node among them, as its card menu
    // offers them.
    const definitionActions = noticeAwareStructureActions?.definition.actions
      .filter((action) => action.visible && action.intentScope === 'definition') ?? []
    return (
      <aside
        aria-label={`${name} definition details`}
        className="k-mnt-v1-9 k-mnt-side-card"
        data-mode={mode}
        data-open="true"
        data-read-only="false"
        data-presentation="definition-only"
      >
        <header className="k-mnt-side-card__header">
          <SideCardIdentity
            key={viewModel.part.id}
            name={name}
            onRename={renameWith(structureActions?.definition.actions)}
            partNumber={viewModel.part.partNumber}
          />
          <span aria-label="No assembly revision" className="k-mnt-side-card__revision-unavailable">
            {EMPTY_DISPLAY}
          </span>
          <KyumiIconButton
            className="k-mnt-side-card__hit"
            label="Close assembly definition"
            onClick={onClose}
          >
            <KyumiIcon name="close" />
          </KyumiIconButton>
        </header>
        <section aria-label={`${name} definition`} className="k-mnt-side-card__region">
          <div className="k-mnt-side-card__region-head">Assembly definition</div>
          <div className="k-mnt-side-card__region-body">
            <div className="k-mnt-side-card__region-state">
              <strong className="k-mnt-empty__title">Ready for its first revision</strong>
              <span className="k-mnt-side-card__empty-reason">
                Add files and structure before creating the first Assembly revision.
              </span>
            </div>
            {definitionActions.length > 0 ? (
              <div aria-label="Assembly actions" className="flex flex-col gap-2 p-3">
                {definitionActions.map((action) => {
                  const enabled = action.availability === 'enabled'
                  return (
                    <KyumiButton
                      className="w-full justify-start"
                      disabled={!enabled}
                      key={action.id}
                      onClick={() => {
                        if (enabled) noticeAwareStructureActions?.definition.onAction(action.id)
                      }}
                      title={action.disabledReason ?? undefined}
                      variant="secondary"
                    >
                      {action.label}
                    </KyumiButton>
                  )
                })}
              </div>
            ) : null}
          </div>
        </section>
        {definitionActionNotice.dialog}
      </aside>
    )
  }

  return (
    <aside
      aria-label={`${name} revision details`}
      className="k-mnt-v1-9 k-mnt-side-card"
      data-mode={mode}
      data-open="true"
      data-read-only={viewModel.readOnly}
      data-revision-summary-status={revisionSummaryRead?.status}
      ref={cardRef}
    >
      <SideCardHeader
        onClose={onClose}
        onRename={renameWith(structureActions?.node.actions)}
        onLayerDismiss={onLayerDismiss}
        onLayerOpen={onLayerOpen}
        onRevisionChange={onRevisionChange}
        revisionTriggerRef={revisionTriggerRef}
        revisionSelectionLocked={revisionSelectionLocked}
        draftTag={draftTag}
        revisionOptions={revisionOptions}
        viewModel={viewModel}
      />
      {/* A takeover replaces the body below the head: the preview, the
          collaborators, the tab row and the region all leave while one is
          open, and the composer wins over a takeover it was opened above.
          An unavailable revision is not a takeover: it keeps the preview and
          the collaborators over its notice, as it always has. */}
      {viewModel.status === 'unavailable' || !viewModel.part || unavailableReason ? (
        <>
          <SideCardPreview
            choice={previewChoice}
            interaction={interaction}
            revisionSummary={revisionSummary}
            sideCardData={sideCardData}
            viewModel={viewModel}
          />
          <SideCardCollaborators revisionSummary={revisionSummary} viewModel={viewModel} />
          <section aria-label={`${name} unavailable`} className="k-mnt-side-card__region">
            <div className="k-mnt-empty" role="alert">
              <strong className="k-mnt-empty__title">Revision unavailable</strong>
              <span>{unavailableReason ?? 'This node is not available in the current project view.'}</span>
            </div>
          </section>
        </>
      ) : interaction && compose ? (
        <div className="k-mnt-side-card__takeover-frame">
          <SideCardComposeTakeover
            files={composableFiles}
            initial={compose.initial}
            mentionPeople={interaction.mentionPeople}
            viewerId={interaction.viewerId}
            onClose={leaveCompose}
            onDiscardDraft={() => {
              setKeptDraft(null)
              leaveCompose()
            }}
            onKeepDraft={(draft) => {
              setKeptDraft({ ...draft, keptAt: new Date().toISOString() })
              leaveCompose()
            }}
            onPost={async (input) => {
              return interaction.onCreateIssue(input)
            }}
            onComplete={() => {
              setKeptDraft(null)
              closeCompose()
            }}
            onRemoveImageIntent={interaction.onRemoveImageIntent}
            onUploadImage={interaction.onUploadImage}
          />
        </div>
      ) : interaction && taskCompose ? (
        <div className="k-mnt-side-card__takeover-frame">
          <TaskForm
            busy={bornAsTask.pending}
            error={bornAsTask.line}
            head={(
              <TakeoverHeader
                autoFocusBack={false}
                backLabel="Back to issues"
                onBack={closeTaskCompose}
                title={NEW_TASK_TITLE}
              />
            )}
            onCancel={closeTaskCompose}
            onSave={(draft) => { void bornAsTask.run(draft) }}
            people={interaction.mentionPeople ?? []}
            requireIssueSeverity
            selfId={taskSelfId(interaction.viewerId)}
          />
        </div>
      ) : relatedUploadOpen && sideCardData ? (
        <div className="k-mnt-side-card__takeover-frame">
          <SideCardRelatedUploadTakeover
            batch={sideCardData.related.uploadBatch}
            classify={!viewModel.files.draft}
            key={relatedUploadScopeKey}
            onBack={() => setRelatedUpload({ scopeKey: relatedUploadScopeKey, open: false })}
          />
        </div>
      ) : takeover?.kind === 'thread-detail' ? (
        <div className="k-mnt-side-card__takeover-frame">
          {/* Keyed by the Issue and the face it was handed, so another Issue
              starts its view again. */}
          <CanvasIssueDetail
            autoFocusBack={viewModel.topLayer === takeover}
            interaction={interaction}
            key={`${takeover.issueId}:${takeover.face ?? 'default'}`}
            layer={takeover}
            onBack={onLayerDismiss}
            viewModel={viewModel}
          />
        </div>
      ) : takeover ? (
        <div className="k-mnt-side-card__takeover-frame">
          <SideCardTakeover
            autoFocusBack={viewModel.topLayer === takeover}
            layer={takeover}
            onBack={onLayerDismiss}
            onOpenFileHistory={onOpenFileHistory}
            sideCardData={sideCardData}
            viewModel={viewModel}
          />
        </div>
      ) : (
        <>
          <SideCardPreview
            choice={previewChoice}
            interaction={interaction}
            revisionSummary={revisionSummary}
            sideCardData={sideCardData}
            viewModel={viewModel}
          />
          <SideCardCollaborators revisionSummary={revisionSummary} viewModel={viewModel} />
          <SideCardRegions
            actionSet={noticeAwareStructureActions?.node}
            onOpenDrawing={onOpenDrawing}
            focusFootToken={footFocusToken}
            hideArchived={hideArchived}
            keptDraft={keptDraft}
            onCompose={openCompose}
            onStartAnother={() => {
              if (refuseRaiseOnDraft()) return
              setStartAnotherAsk(true)
            }}
            onComposeTask={() => {
              if (refuseRaiseOnDraft()) return
              if (partId) setTaskCompose(partId)
            }}
            onHideArchivedChange={setHideArchived}
            onLayerOpen={onLayerOpen}
            onOpenRelatedUpload={() => {
              if (relatedUploadScopeKey) {
                setRelatedUpload({ scopeKey: relatedUploadScopeKey, open: true })
              }
            }}
            onOccurrenceSelect={onOccurrenceSelect}
            onRegionChange={onRegionChange}
            interaction={interaction}
            revisionComparison={revisionComparison}
            sideCardData={sideCardData}
            viewModel={viewModel}
          />
        </>
      )}
      {/* Start another, with a draft already kept: the guard's question the
          other way round, on the same compact confirm recipe and in its own
          two verbs. Discard clears the kept draft and opens an empty
          composer; Keep as draft leaves it and goes back. */}
      <Dialog
        open={Boolean(startAnotherAsk && keptDraft)}
        onOpenChange={(open) => { if (!open) setStartAnotherAsk(false) }}
      >
        <KyumiMntDialogContent
          className="k-mnt-compact-dialog"
          initialFocus={keepKeptDraftRef}
          role="alertdialog"
          showCloseButton={false}
        >
          <DialogHeader className="k-mnt-compact-dialog__header">
            <DialogTitle className="k-mnt-compact-dialog__title">
              {DISCARD_KEPT_DRAFT_TITLE}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {keptDraft?.title.trim() ? keptDraft.title.trim() : 'Untitled issue'}
            </DialogDescription>
          </DialogHeader>
          <footer className="k-mnt-compact-dialog__footer">
            <KyumiButton onClick={startAnother} variant="ghost">Discard</KyumiButton>
            <KyumiButton
              onClick={() => setStartAnotherAsk(false)}
              ref={keepKeptDraftRef}
              variant="primary"
            >
              Keep as draft
            </KyumiButton>
          </footer>
        </KyumiMntDialogContent>
      </Dialog>
      {definitionActionNotice.dialog}
    </aside>
  )
}

export const MasterNodeTreeSideCard = MasterNodeTreeSideCardPanel
