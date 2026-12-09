import { create } from 'zustand'

import type { useCreateIssueWithAnnotation } from '@/features/_shared'
import type { Stroke } from './types'

export interface MarkupAssociationTarget {
  threadId: string
  projectId: string
  fileVersionId: string
  batchId: string
}

type CreateMarkupInput = Parameters<
  ReturnType<typeof useCreateIssueWithAnnotation>['mutateAsync']
>[0]

export type PendingMarkupSubmission =
  | {
      kind: 'append'
      input: {
        threadId: string
        fileVersionId: string
        projectId: string
        batchId: string
        strokes: Stroke[]
      }
    }
  | {
      kind: 'create'
      input: CreateMarkupInput
      caption: string
    }

export interface MarkupDraft {
  ownerUserId: string
  projectId: string
  fileVersionId: string
  /** Immutable Part/Check-in identity when this draft belongs to a saved node. */
  snapshotScope?: { partId: string; checkinId: string }
  strokes: Stroke[]
  captionPos: { x: number; y: number } | null
  captionText: string
  associationTarget: MarkupAssociationTarget | null
  pendingSubmission: PendingMarkupSubmission | null
  inFlightSubmissionId: string | null
}

interface MarkupDraftState {
  drafts: Record<string, MarkupDraft>
  setDraft: (draftKey: string, draft: MarkupDraft) => void
  clearDraft: (draftKey: string) => void
  reset: () => void
}

export const useMarkupDraftStore = create<MarkupDraftState>((set) => ({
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

export function markupDraftKey(input: {
  ownerUserId: string
  projectId: string
  fileVersionId: string
  snapshotScope?: { partId: string; checkinId: string }
}): string {
  return [
    input.ownerUserId,
    input.projectId,
    input.fileVersionId,
    input.snapshotScope ? 'snapshot' : 'loose',
    input.snapshotScope?.partId,
    input.snapshotScope?.checkinId,
  ].join(':')
}

export function createMarkupDraft(input: {
  ownerUserId: string
  projectId: string
  fileVersionId: string
  snapshotScope?: { partId: string; checkinId: string }
}): MarkupDraft {
  return {
    ...input,
    strokes: [],
    captionPos: null,
    captionText: '',
    associationTarget: null,
    pendingSubmission: null,
    inFlightSubmissionId: null,
  }
}

export function markupDraftHasContent(draft: MarkupDraft): boolean {
  return draft.strokes.length > 0
    || draft.captionText.trim().length > 0
    || draft.pendingSubmission !== null
}

export function applyMarkupDraftIdentity(userId: string | null): void {
  if (!userId) return
  useMarkupDraftStore.setState((state) => ({
    drafts: Object.fromEntries(
      Object.entries(state.drafts).filter(([key, draft]) =>
        draft.ownerUserId === userId && markupDraftKey(draft) === key,
      ),
    ),
  }))
}

export function useHasAnyMarkupDraft(): boolean {
  return useMarkupDraftStore((state) => Object.values(state.drafts).some(markupDraftHasContent))
}
