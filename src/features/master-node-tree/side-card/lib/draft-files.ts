import type { DraftDetail, DraftFile, DraftKeptFile } from '@/features/drafts'

import type { MasterNodeTreeFilesRegionModel } from '../types'

/**
 * One 2D/3D slot of a draft (R248, R263): the draft's own rows, else the
 * from-revision's file it keeps by reference, else nothing.
 */
export interface MasterNodeTreeDraftSlot {
  slot: 'model' | 'drawing'
  own: readonly DraftFile[]
  kept: DraftKeptFile | null
}

export function masterNodeTreeDraftSlots(draft: DraftDetail) {
  const slot = (name: 'model' | 'drawing', kept: DraftKeptFile | null): MasterNodeTreeDraftSlot => {
    const own = draft.files.filter((file) => file.slot === name)
    return { slot: name, own, kept: own.length > 0 ? null : kept }
  }
  return {
    model: slot('model', draft.keptModel),
    drawing: slot('drawing', draft.keptDrawing),
    related: draft.files
      .filter((file) => file.slot === 'related')
      .toSorted((left, right) => new Date(right.addedAt).getTime() - new Date(left.addedAt).getTime()),
  }
}

export function masterNodeTreeDraftSlotCount(slot: MasterNodeTreeDraftSlot): number {
  return slot.own.length > 0 ? slot.own.length : slot.kept ? 1 : 0
}

/** The Files tab's figure: every row the region draws with a file in it. */
export function masterNodeTreeFilesCount(files: MasterNodeTreeFilesRegionModel): number {
  if (files.draft) {
    if (!files.draft.draft) return 0
    const slots = masterNodeTreeDraftSlots(files.draft.draft)
    return masterNodeTreeDraftSlotCount(slots.model)
      + masterNodeTreeDraftSlotCount(slots.drawing)
      + slots.related.length
  }
  return files.items.length + (files.related?.length ?? 0)
}
