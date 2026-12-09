import { listNodeParentId } from './layout'
import type {
  MasterNodeTreePoint,
  MasterNodeTreePresentationCamera,
  MasterNodeTreePresentationContext,
  MasterNodeTreePresentationState,
  MasterNodeTreePresentationStorage,
} from '../types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function retainedStrings(value: unknown, valid: ReadonlySet<string>): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    return null
  }
  return [...new Set(value.filter((item) => valid.has(item)))]
}

function retainedPoints(
  value: unknown,
  validPartIds: ReadonlySet<string>,
): Record<string, MasterNodeTreePoint> | null {
  if (!isRecord(value)) return null
  const points: Record<string, MasterNodeTreePoint> = {}
  for (const [key, point] of Object.entries(value)) {
    // A key is a part id, or a list node's key under the parent it hangs from:
    // both go stale with the part they name.
    const parentPartId = listNodeParentId(key)
    if (!validPartIds.has(parentPartId ?? key)) continue
    if (!isRecord(point) || !finiteNumber(point.x) || !finiteNumber(point.y)) continue
    points[key] = { x: point.x, y: point.y }
  }
  return points
}

function retainedCamera(value: unknown): MasterNodeTreePresentationCamera | null {
  if (!isRecord(value)) return null
  const { x, y, scale } = value
  return finiteNumber(x) && finiteNumber(y) && finiteNumber(scale) && scale > 0
    ? { x, y, scale }
    : null
}

function retainedPartSelections(
  value: unknown,
  validPartIds: ReadonlySet<string>,
): Record<string, string[]> | null {
  if (!isRecord(value)) return null
  const selections: Record<string, string[]> = {}
  for (const [parentPartId, childPartIds] of Object.entries(value)) {
    if (!validPartIds.has(parentPartId)) continue
    const retained = retainedStrings(childPartIds, validPartIds)
    if (!retained) return null
    selections[parentPartId] = retained
  }
  return selections
}

export function createMasterNodeTreePresentationState(
  structureVersion: string,
): MasterNodeTreePresentationState {
  return {
    version: 1,
    structureVersion,
    expandedPartIds: [],
    collapsedPartIds: [],
    expandedOccurrencePaths: [],
    expandedListPartIds: [],
    chosenChildPartIdsByParent: {},
    manualOffsets: {},
    camera: null,
  }
}

export function serializeMasterNodeTreePresentationState(
  state: MasterNodeTreePresentationState,
): string {
  return JSON.stringify(state)
}

// What was open and the camera come back on return, in this browser (01f,
// Jimmy 3 Oct 2026, replacing the owner's 9 Sep "per visit"): the stage's
// opened parts (and a closed root), the rail's open rows, the opened list
// nodes and the camera, less what no longer exists. A stored camera means a
// return, which lands where it was left instead of fitting. Choices and
// positions persist as before. A position is an offset from the card's home
// (`manualOffsets`); the absolute `manualPositions` an older build wrote are
// ignored, never migrated, since the layout they were measured in is gone.
// The shape stays version 1: `collapsedPartIds` is optional and a malformed
// expansion or camera reads as none.
export function parseMasterNodeTreePresentationState(
  raw: string,
  context: MasterNodeTreePresentationContext,
): MasterNodeTreePresentationState {
  const fallback = createMasterNodeTreePresentationState(context.structureVersion)
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return fallback
  }
  if (!isRecord(value)
    || value.version !== 1
    || typeof value.structureVersion !== 'string') return fallback

  const validPartIds = new Set(context.validPartIds)
  const chosenChildPartIdsByParent = retainedPartSelections(
    value.chosenChildPartIdsByParent,
    validPartIds,
  )
  const manualOffsets = value.manualOffsets === undefined
    ? {}
    : retainedPoints(value.manualOffsets, validPartIds)
  if (!chosenChildPartIdsByParent || !manualOffsets) return fallback

  const validOccurrencePaths = new Set(context.validOccurrencePaths)
  return {
    version: 1,
    structureVersion: context.structureVersion,
    expandedPartIds: retainedStrings(value.expandedPartIds, validPartIds) ?? [],
    collapsedPartIds: retainedStrings(value.collapsedPartIds, validPartIds) ?? [],
    expandedOccurrencePaths: retainedStrings(
      value.expandedOccurrencePaths,
      validOccurrencePaths,
    ) ?? [],
    expandedListPartIds: retainedStrings(value.expandedListPartIds, validPartIds) ?? [],
    chosenChildPartIdsByParent,
    manualOffsets,
    camera: retainedCamera(value.camera),
  }
}

export function masterNodeTreePresentationKey(
  userId: string,
  projectId: string,
): string {
  return `kyumi:mnt:presentation:v1:${encodeURIComponent(userId)}:${
    encodeURIComponent(projectId)
  }`
}

export function loadMasterNodeTreePresentationState(
  storage: MasterNodeTreePresentationStorage,
  userId: string,
  projectId: string,
  context: MasterNodeTreePresentationContext,
): MasterNodeTreePresentationState {
  const raw = storage.getItem(masterNodeTreePresentationKey(userId, projectId))
  return raw
    ? parseMasterNodeTreePresentationState(raw, context)
    : createMasterNodeTreePresentationState(context.structureVersion)
}

export function saveMasterNodeTreePresentationState(
  storage: MasterNodeTreePresentationStorage,
  userId: string,
  projectId: string,
  state: MasterNodeTreePresentationState,
): void {
  storage.setItem(
    masterNodeTreePresentationKey(userId, projectId),
    serializeMasterNodeTreePresentationState(state),
  )
}
