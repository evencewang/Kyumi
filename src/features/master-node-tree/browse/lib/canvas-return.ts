import {
  expandMasterNodeTreePart,
  openMasterNodeTreePath,
  projectMasterNodeTree,
  scopeMasterNodeTree,
} from '../../lib/projection'
import {
  resolveMasterNodeTreeOccurrenceAnchor,
  type MasterNodeTreeOccurrenceAnchor,
  type MasterNodeTreeOccurrenceAnchorSegment,
} from '../../lib/snapshot-projection'
import type {
  MasterNodeTreeCameraTarget,
  MasterNodeTreeCanvasReturn,
  MasterNodeTreeInput,
  MasterNodeTreeModel,
  MasterNodeTreePresentationStorage,
  MasterNodeTreeProjectionState,
  MasterNodeTreeSelection,
} from '../../types'
import type { MasterNodeTreeSideCardRegion } from '../../side-card/types'
import { initialRailExpansion } from '../browse-controller-support'
import { masterNodeTreeOccurrenceChain } from './view-model'

// Card 5.22: the canvas as it was left for a part's viewer comes back on the way back (Back, the browser's Back, any
// return from that viewer). The viewer's return origin carries it in memory; a reload on the viewer loses that
// origin, so the tab also keeps one copy, with the camera, for that part, until the way back takes it.

export interface MasterNodeTreeCanvasRestore {
  projectionState: MasterNodeTreeProjectionState
  expandedOccurrencePaths: readonly string[]
  scopeAnchor: MasterNodeTreeOccurrenceAnchor | null
}

function kept(values: readonly string[], valid: ReadonlySet<string>): string[] {
  return [...new Set(values.filter((value) => valid.has(value)))]
}

/**
 * The canvas as left, on the structure as it is now: what someone else deleted while the viewer was open is dropped,
 * and a selected card that was drawn when left but moved since is revealed where it is now. Nothing is selected here:
 * the selection stays the route's, so a part that is gone is never picked back.
 */
export function restoreMasterNodeTreeCanvas({
  canvas,
  current,
  model,
  selection,
  structure,
  childLimit,
}: {
  canvas: MasterNodeTreeCanvasReturn
  current: MasterNodeTreeProjectionState
  model: MasterNodeTreeModel
  selection: MasterNodeTreeSelection
  structure: MasterNodeTreeInput
  childLimit: number
}): MasterNodeTreeCanvasRestore {
  const partIds = new Set(model.cards.map(({ definition }) => definition.partId))
  const occurrencePaths = new Set(model.occurrences.map(({ occurrencePath }) => occurrencePath))
  let projectionState: MasterNodeTreeProjectionState = {
    ...current,
    expandedPartIds: kept(canvas.expandedPartIds, partIds),
    collapsedPartIds: kept(canvas.collapsedPartIds, partIds),
    expandedListPartIds: kept(canvas.expandedListPartIds, partIds),
  }
  let expandedOccurrencePaths = kept(canvas.expandedOccurrencePaths, occurrencePaths)

  const selectedCard = selection.partId
    ? model.cards.find(({ definition }) => definition.partId === selection.partId)
    : undefined
  const selectionOccurrencePaths = selectedCard
    ? selection.occurrencePath
      ? [selection.occurrencePath]
      : selectedCard.occurrences.map(({ occurrencePath }) => occurrencePath)
    : []
  // The panel's focus comes back while it still stands and still holds the selection; else the whole tree shows.
  const scopePath = resolveMasterNodeTreeOccurrenceAnchor(structure, canvas.scopeAnchor)
  const scopeHolds = (occurrencePath: string) => masterNodeTreeOccurrenceChain(model, occurrencePath)
    .some((occurrence) => occurrence.occurrencePath === scopePath)
  const scopeKept = scopePath !== null && occurrencePaths.has(scopePath)
    && (!selection.partId || selectionOccurrencePaths.some(scopeHolds))
  const scopePartId = scopeKept
    ? model.occurrences.find(({ occurrencePath }) => occurrencePath === scopePath)?.partId ?? null
    : null

  const drawnIn = (state: MasterNodeTreeProjectionState) => projectMasterNodeTree(
    model,
    scopePartId ? scopeMasterNodeTree(state, scopePartId) : state,
    { childLimit },
  ).cards.some(({ definition }) => definition.partId === selection.partId)
  if (canvas.selectionShown && selectedCard && selectionOccurrencePaths.length > 0 && !drawnIn(projectionState)) {
    const revealPath = scopePartId
      ? selectionOccurrencePaths.find(scopeHolds)
      : selectionOccurrencePaths[0]
    if (revealPath) {
      // Its new parents open and every other branch stays as left; only a card the parents' shown children leave
      // out takes the opened path, which adds it to its parent for this visit (01f 2A).
      const opened = masterNodeTreeOccurrenceChain(model, revealPath).slice(0, -1)
        .filter(({ partId }) => partId !== model.rootPartId && partId !== scopePartId)
        .reduce((state, { partId }) => expandMasterNodeTreePart(state, partId), projectionState)
      projectionState = drawnIn(opened)
        ? opened
        : openMasterNodeTreePath(model, projectionState, revealPath, { childLimit })
      expandedOccurrencePaths = [...new Set([
        ...expandedOccurrencePaths,
        ...initialRailExpansion(model, { partId: selectedCard.definition.partId, occurrencePath: revealPath }),
      ])]
    }
  }
  return {
    projectionState,
    expandedOccurrencePaths,
    scopeAnchor: scopeKept ? canvas.scopeAnchor : null,
  }
}

function strings(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function anchorSegment(value: unknown): value is MasterNodeTreeOccurrenceAnchorSegment {
  if (!value || typeof value !== 'object') return false
  const segment = value as Record<string, unknown>
  return typeof segment.partId === 'string' && nullableText(segment.occurrenceName)
    && nullableText(segment.referenceDesignator) && Number.isInteger(segment.siblingIndex)
    && Number.isInteger(segment.partSiblingCount)
}

/** A kept canvas as the tab's storage holds it, or null for anything else (an older shape, a hand-made value). */
export function readMasterNodeTreeCanvasReturn(value: unknown): MasterNodeTreeCanvasReturn | null {
  if (!value || typeof value !== 'object') return null
  const canvas = value as Record<string, unknown>
  if (!strings(canvas.expandedPartIds) || !strings(canvas.collapsedPartIds)
    || !strings(canvas.expandedListPartIds) || !strings(canvas.expandedOccurrencePaths)
    || !(canvas.scopeAnchor === null || (Array.isArray(canvas.scopeAnchor) && canvas.scopeAnchor.every(anchorSegment)))
    || typeof canvas.selectionShown !== 'boolean') return null
  return {
    expandedPartIds: canvas.expandedPartIds,
    collapsedPartIds: canvas.collapsedPartIds,
    expandedListPartIds: canvas.expandedListPartIds,
    expandedOccurrencePaths: canvas.expandedOccurrencePaths,
    scopeAnchor: canvas.scopeAnchor as MasterNodeTreeOccurrenceAnchor | null,
    selectionShown: canvas.selectionShown,
  }
}

export interface MasterNodeTreeCanvasReturnKeeper {
  projectId: string
  userId: string
  /** The tab's own storage (sessionStorage by default), so a reload keeps it and another tab never sees it. */
  tabStorage?: MasterNodeTreePresentationStorage | null
}

function tabStorage(keeper: MasterNodeTreeCanvasReturnKeeper): MasterNodeTreePresentationStorage | null {
  if (keeper.tabStorage !== undefined) return keeper.tabStorage
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function masterNodeTreeCanvasReturnKey(userId: string, projectId: string): string {
  return `kyumi:mnt:canvas-return:v1:${encodeURIComponent(userId)}:${encodeURIComponent(projectId)}`
}

export interface MasterNodeTreeKeptCanvasReturn {
  canvas: MasterNodeTreeCanvasReturn
  camera: MasterNodeTreeCameraTarget | null
  /**
   * Card 5.31 (batch 10 smoke O1): the side card's region as left, and the focus that goes with it, so a way back
   * after a reload keeps the Issues tab as every other way back does. Absent in a copy kept before 5.31.
   */
  region?: MasterNodeTreeSideCardRegion
  focusKey?: string | null
}

const REGIONS: readonly MasterNodeTreeSideCardRegion[] = ['threads', 'files', 'structure', 'history', 'activity']
const readRegion = (value: unknown): MasterNodeTreeSideCardRegion | null => (
  REGIONS.find((region) => region === value) ?? null
)

function readCamera(value: unknown): MasterNodeTreeCameraTarget | null {
  if (!value || typeof value !== 'object') return null
  const { x, y, scale } = value as Record<string, unknown>
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    && typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? { x, y, scale } : null
}

/** Keeps the canvas left for a part's viewer, one per tab and project: the next viewer opened replaces it. */
export function keepMasterNodeTreeCanvasReturn(
  keeper: MasterNodeTreeCanvasReturnKeeper,
  partId: string,
  kept: MasterNodeTreeKeptCanvasReturn,
): void {
  try {
    tabStorage(keeper)?.setItem(
      masterNodeTreeCanvasReturnKey(keeper.userId, keeper.projectId),
      JSON.stringify({
        partId, canvas: kept.canvas, camera: kept.camera,
        ...(kept.region ? { region: kept.region, focusKey: kept.focusKey ?? null } : {}),
      }),
    )
  } catch {
    // A full or blocked storage keeps nothing: only a reload on the viewer loses the canvas, as before.
  }
}

/**
 * The part a kept canvas was left for, without taking it (01f, Jimmy 1A): a canvas mounting while the tab holds one is
 * a way back from that part's viewer, known before the way back's origin lands, so a place that went meanwhile never
 * flashes the recovery.
 */
export function peekMasterNodeTreeCanvasReturnPartId(keeper: MasterNodeTreeCanvasReturnKeeper): string | null {
  try {
    const raw = tabStorage(keeper)?.getItem(masterNodeTreeCanvasReturnKey(keeper.userId, keeper.projectId))
    if (raw === null || raw === undefined) return null
    const value = JSON.parse(raw) as { partId?: unknown } | null
    return typeof value?.partId === 'string' ? value.partId : null
  } catch {
    return null
  }
}

/**
 * Takes the kept canvas off the tab on a way back: it is returned only for the part the way back names. Every way
 * back takes it, so a later visit never finds an old one.
 */
export function takeMasterNodeTreeCanvasReturn(
  keeper: MasterNodeTreeCanvasReturnKeeper,
  partId: string | null,
): MasterNodeTreeKeptCanvasReturn | null {
  try {
    const storage = tabStorage(keeper)
    const key = masterNodeTreeCanvasReturnKey(keeper.userId, keeper.projectId)
    const raw = storage?.getItem(key)
    if (!storage || raw === null || raw === undefined) return null
    storage.removeItem(key)
    const value = JSON.parse(raw) as {
      partId?: unknown, canvas?: unknown, camera?: unknown, region?: unknown, focusKey?: unknown
    } | null
    const canvas = partId !== null && value?.partId === partId ? readMasterNodeTreeCanvasReturn(value.canvas) : null
    if (!canvas) return null
    const region = readRegion(value?.region)
    return {
      canvas,
      camera: readCamera(value?.camera),
      ...(region ? { region, focusKey: typeof value?.focusKey === 'string' ? value.focusKey : null } : {}),
    }
  } catch {
    return null
  }
}
