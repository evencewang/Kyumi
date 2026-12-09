import { useMemo, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'

import { CreateComponentDialog, type CreateComponentDialogProps } from './CreateComponentDialog'
import { ManualReuseCatalogPicker } from './ManualReuseCatalogPicker'
import { existingComponentRows } from './lib/existing-component-rows'
import { manualReuseDestinationCandidatesByDefinitionId } from './lib/manual-reuse-destination-eligibility'
import { lostAnswer, refusalCode } from './lib/structure-refusals'
import { occurrenceRows, serializeOccurrencePath, type StructureReadUsage } from './lib/occurrences'
import { ParentAssemblyPicker } from './ParentAssemblyPicker'
import type { PartRevisionLane } from './types'

const PLACE_FAILED = 'Couldn’t place. Try again.'
/** The parent already shows this revision of the part: a second place would be the same reference again. */
const ALREADY_ADDED = 'This revision has already been added.'
/** The §6 refusals a place can meet, in their words; any other reads PLACE_FAILED. */
const PLACE_REFUSALS: Readonly<Record<string, string>> = {
  PARENT_NOT_PLACEABLE: 'This node cannot take children.',
  PIN_NOT_A_RELEASE: 'A place can show only a released revision of its node.',
}

type ReuseDialogProps = CreateComponentDialogProps & {
  usages: readonly StructureReadUsage[]
  /** The released revisions per node, from the tree read's lanes. */
  revisions?: readonly PartRevisionLane[] | null
  rootPartId?: string
}

/**
 * Use existing component (R219, R244, R255): search, the project's parts and
 * components less the parent and its ancestors, the selected row's revision
 * choice, Cancel · Place. Place previews, then executes the preview's plan;
 * a refusal keeps the window open with one line and re-reads the tree, and
 * Place tries again (R83). Cancel and Escape stay live while Place is on its
 * way. With nothing to place the window says so, with no search. A revision
 * of a part the parent already shows is not placed again; the window says so,
 * and the part's other revisions stay placeable.
 */
function UseExistingComponentWindow({
  tool, definitions, destinations, usages, revisions, rootPartId,
  canPlace, placeDisabledReason, onCancelFlow,
}: ReuseDialogProps) {
  const context = tool.addContext
  const [parentPartId, setParentPartId] = useState(
    context?.defaultParentPartId ?? rootPartId ?? '',
  )
  const [query, setQuery] = useState('')
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null)
  const [pinnedReleaseNodeId, setPinnedReleaseNodeId] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [placing, setPlacing] = useState(false)
  const closed = useRef(false)
  const searchRef = useRef<HTMLInputElement>(null)
  // The plan the prepared operation was previewed for: a retry of the same
  // plan executes it again under the same identity, a changed plan previews.
  const preparedPlan = useRef<string | null>(null)

  const candidates = useMemo(() => existingComponentRows({
    definitions, usages, revisions, parentPartId, query: '',
  }), [definitions, parentPartId, revisions, usages])
  const rows = useMemo(() => query.trim() ? existingComponentRows({
    definitions, usages, revisions, parentPartId, query,
  }) : candidates, [candidates, definitions, parentPartId, query, revisions, usages])
  const selected = rows.find((row) => row.definition.partId === selectedPartId) ?? null
  const destinationCandidatesByDefinitionId = useMemo(() => rootPartId
    ? manualReuseDestinationCandidatesByDefinitionId({ rootPartId, definitions, usages })
    : {}, [definitions, rootPartId, usages])
  const parentCandidates = selected
    ? destinationCandidatesByDefinitionId[selected.definition.partId] ?? destinations
    : destinations
  // A changed destination keeps the same focus contract as Move: the first
  // occurrence in the shared projection is the parent row the new place lands
  // under. The opening context stays exact while its original parent is kept.
  const destinationOccurrencePathByPartId = useMemo(() => {
    if (!rootPartId) return new Map<string, string[]>()
    const projection = occurrenceRows({ rootPartId, definitions, usages })
    if ('error' in projection) return new Map<string, string[]>()
    const paths = new Map<string, string[]>()
    for (const row of projection.rows) {
      if (!paths.has(row.partId)) paths.set(row.partId, row.path)
    }
    return paths
  }, [definitions, rootPartId, usages])
  const permissionReason = canPlace ? null : placeDisabledReason ?? 'You cannot place parts in this project.'
  // A place shows its pin, else the node's latest release, as the server reads it.
  const shownReleaseNodeId = pinnedReleaseNodeId ?? selected?.definition.currentReleaseId ?? null
  const alreadyAdded = Boolean(selected && parentPartId && usages.some((usage) => (
    usage.parentAssemblyPartId === parentPartId
    && usage.childPartId === selected.definition.partId
    && (usage.shownReleaseNodeId ?? usage.pinnedReleaseNodeId) === shownReleaseNodeId
  )))
  const busy = placing || tool.isPreviewing || tool.isExecuting
  const canSubmit = Boolean(selected) && !permissionReason && !alreadyAdded && Boolean(parentPartId) && !busy
  const notice = permissionReason ?? (alreadyAdded ? ALREADY_ADDED : failure)

  const cancel = () => {
    closed.current = true
    if (busy) tool.abandon()
    else tool.closeAll()
    onCancelFlow?.()
  }

  // The refusal's line, once the tree is read again: the next Place previews
  // against the structure as it stands.
  const refuse = async (code: string | null) => {
    preparedPlan.current = null
    tool.closePrepared()
    await tool.rereadStructure().catch(() => undefined)
    if (!closed.current) setFailure(code && PLACE_REFUSALS[code] ? PLACE_REFUSALS[code] : PLACE_FAILED)
  }

  const place = async () => {
    if (!selected || !canSubmit || alreadyAdded) return
    const occurrenceContext = parentPartId === context?.defaultParentPartId
      ? context?.occurrenceContext
      : destinationOccurrencePathByPartId.get(parentPartId)
    const plan = JSON.stringify([
      parentPartId,
      selected.definition.partId,
      pinnedReleaseNodeId,
      serializeOccurrencePath(occurrenceContext ?? []),
    ])
    setPlacing(true)
    setFailure(null)
    try {
      const operation = preparedPlan.current === plan && tool.preparedOperation
        ? tool.preparedOperation
        : await tool.prepare({
            title: `Use ${selected.definition.name}`,
            items: [{
              kind: 'place',
              usageId: crypto.randomUUID(),
              parentPartId,
              childPartId: selected.definition.partId,
              pinnedReleaseNodeId,
            }],
            occurrenceContext,
          })
      if (closed.current) return
      preparedPlan.current = plan
      const blocker = operation.preview.blockers[0]?.code ?? null
      if (blocker || operation.preview.missingActions.length > 0) {
        await refuse(blocker?.toLocaleUpperCase() ?? null)
        return
      }
      await tool.executePrepared(operation)
      if (closed.current) return
      // The new place is shown where it landed; no result window follows.
      tool.closeOperationSummary()
    } catch (error) {
      if (closed.current) return
      if (lostAnswer(error)) setFailure(PLACE_FAILED)
      else await refuse(refusalCode(error))
    } finally {
      if (!closed.current) setPlacing(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) cancel() }}>
      <KyumiMntDialogContent
        className="k-mnt-compact-dialog k-mnt-use-existing"
        initialFocus={searchRef}
        showCloseButton={false}
      >
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">Use existing component</DialogTitle>
        </DialogHeader>

        <div className="k-mnt-compact-dialog__body">
          <ParentAssemblyPicker
            candidates={parentCandidates}
            definitions={definitions}
            disabled={busy}
            onChange={(partId) => {
              setParentPartId(partId)
              setFailure(null)
            }}
            rootPartId={rootPartId}
            usages={usages}
            value={parentPartId}
          />
          {candidates.length === 0 ? (
            <p className="k-mnt-pick-list__empty">No other node in this project yet.</p>
          ) : (
            <>
              <input
                aria-label="Search parts"
                className="k-mnt-uprev-dialog__input"
                disabled={busy}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setFailure(null)
                }}
                placeholder="Search parts"
                ref={searchRef}
                type="search"
                value={query}
              />
              <ManualReuseCatalogPicker
                disabled={busy}
                onPin={(releaseNodeId) => {
                  setPinnedReleaseNodeId(releaseNodeId)
                  setFailure(null)
                }}
                onSelect={(partId) => {
                  if (partId !== selectedPartId) setPinnedReleaseNodeId(null)
                  setSelectedPartId(partId)
                  setFailure(null)
                }}
                pinnedReleaseNodeId={pinnedReleaseNodeId}
                rows={rows}
                selectedPartId={selected ? selectedPartId : null}
              />
            </>
          )}
          {notice ? (
            <p className="k-mnt-compact-dialog__error" role="alert">
              <AlertTriangle aria-hidden="true" />
              {notice}
            </p>
          ) : null}
        </div>

        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton onClick={cancel} variant="ghost">Cancel</KyumiButton>
          {candidates.length > 0 ? (
            <KyumiButton disabled={!canSubmit} onClick={() => void place()} variant="primary">
              {busy ? 'Placing…' : 'Place'}
            </KyumiButton>
          ) : null}
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}

/** The rail's stack tiles: New part and New sub-assembly, or Use existing component. */
export function ManualPartReuseDialog(props: ReuseDialogProps) {
  const context = props.tool.addContext
  if (!context) return null
  const contextKey = [
    context.defaultParentPartId ?? '',
    context.parentIsFallback ? 'fallback' : '',
    context.initialIntent ?? '',
    context.initialKind ?? '',
    serializeOccurrencePath(context.occurrenceContext ?? []),
    ...(context.initialFileIds ?? []),
  ].join('|')
  if (context.initialIntent === 'create') {
    return <CreateComponentDialog key={contextKey} {...props} kind={context.initialKind ?? 'part'} />
  }
  if (context.initialIntent === 'existing') {
    return <UseExistingComponentWindow key={contextKey} {...props} />
  }
  return null
}
