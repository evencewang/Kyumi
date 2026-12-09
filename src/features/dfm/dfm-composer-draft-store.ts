import { create } from 'zustand'

import type { Pin3dDraft } from './types'
import {
  createPinCreationFormValues,
  pinCreationFormHasContent,
  type PinCreationFormValues,
} from './lib/pin-creation-form'

export interface DfmComposerDraft {
  ownerUserId: string
  projectId: string
  fileVersionId: string
  viewMode: '2d' | '3d'
  /** Optional host workflow namespace (for example, a review session). */
  scopeId?: string
  /** Immutable Part/Check-in identity when this draft belongs to a saved node. */
  snapshotScope?: { partId: string; checkinId: string }
  pinPosition: { x: number; y: number } | null
  pin3dPosition: Pin3dDraft | null
  values: PinCreationFormValues
  markupStrokes: unknown[]
}

interface DfmComposerDraftState {
  drafts: Record<string, DfmComposerDraft>
  setDraft: (draftKey: string, draft: DfmComposerDraft) => void
  clearDraft: (draftKey: string) => void
  reset: () => void
}

export const useDfmComposerDraftStore = create<DfmComposerDraftState>((set) => ({
  drafts: {},
  setDraft: (draftKey, draft) => set((state) => ({
    drafts: { ...state.drafts, [draftKey]: draft },
  })),
  clearDraft: (draftKey) => set((state) => {
    const { [draftKey]: _removed, ...drafts } = state.drafts
    void _removed
    return { drafts }
  }),
  reset: () => set({ drafts: {} }),
}))

export function dfmComposerDraftKey(input: {
  ownerUserId: string
  projectId: string
  fileVersionId: string
  viewMode: '2d' | '3d'
  scopeId?: string
  snapshotScope?: { partId: string; checkinId: string }
}): string {
  return [
    input.ownerUserId,
    input.projectId,
    input.fileVersionId,
    input.viewMode,
    input.scopeId ?? 'workspace',
    input.snapshotScope ? 'snapshot' : 'loose',
    input.snapshotScope?.partId,
    input.snapshotScope?.checkinId,
  ].join(':')
}

export function createDfmComposerDraft(input: {
  ownerUserId: string
  projectId: string
  fileVersionId: string
  viewMode: '2d' | '3d'
  scopeId?: string
  snapshotScope?: { partId: string; checkinId: string }
}): DfmComposerDraft {
  return {
    ...input,
    pinPosition: null,
    pin3dPosition: null,
    values: createPinCreationFormValues(),
    markupStrokes: [],
  }
}

export function dfmComposerDraftHasContent(draft: DfmComposerDraft): boolean {
  return pinCreationFormHasContent(draft.values) || draft.markupStrokes.length > 0
}

/** Any account-owned comment composer whose text, files, metadata, or ink need an unload warning. */
export function useHasAnyDfmComposerDraft(): boolean {
  return useDfmComposerDraftStore((state) => Object.values(state.drafts).some(dfmComposerDraftHasContent))
}
