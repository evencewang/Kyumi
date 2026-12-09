import { create } from 'zustand'

export interface DfmReplyDraft extends DfmReplyDraftIdentity {
  text: string
  error: string | null
  sending: boolean
  operation: { text: string; operationId: string } | null
}

interface DfmReplyDraftState {
  drafts: Record<string, DfmReplyDraft>
  setText: (key: string, identity: DfmReplyDraftIdentity, text: string) => void
  setError: (key: string, identity: DfmReplyDraftIdentity, error: string) => void
  beginSend: (key: string) => { text: string; operationId: string } | null
  completeSend: (key: string, operationId: string) => void
  failSend: (key: string, operationId: string, error: string) => void
  clearDraft: (key: string) => void
  reset: () => void
}

export interface DfmReplyDraftIdentity {
  ownerUserId: string
  projectId?: string
  quickReviewItemId?: string
  threadId: string
}

export function dfmReplyDraftKey(identity: DfmReplyDraftIdentity): string {
  if (identity.quickReviewItemId) return [identity.ownerUserId, 'quick-review', identity.quickReviewItemId, identity.threadId].join(':')
  return [identity.ownerUserId, identity.projectId, identity.threadId].join(':')
}

export const useDfmReplyDraftStore = create<DfmReplyDraftState>((set, get) => ({
  drafts: {},

  setText: (key, identity, text) => set((state) => {
    const current = state.drafts[key]
    if (!text && !current?.sending) {
      const { [key]: _removed, ...drafts } = state.drafts
      void _removed
      return { drafts }
    }
    const trimmed = text.trim()
    return {
      drafts: {
        ...state.drafts,
        [key]: {
          ...identity,
          text,
          error: null,
          sending: current?.sending ?? false,
          operation: current?.operation?.text === trimmed ? current.operation : null,
        },
      },
    }
  }),

  setError: (key, identity, error) => set((state) => ({
    drafts: {
      ...state.drafts,
      [key]: {
        ...identity,
        text: state.drafts[key]?.text ?? '',
        error,
        sending: state.drafts[key]?.sending ?? false,
        operation: state.drafts[key]?.operation ?? null,
      },
    },
  })),

  beginSend: (key) => {
    const draft = get().drafts[key]
    const text = draft?.text.trim() ?? ''
    if (!draft || !text || draft.sending) return null
    const operation = draft.operation?.text === text
      ? draft.operation
      : { text, operationId: crypto.randomUUID() }
    set((state) => ({
      drafts: {
        ...state.drafts,
        [key]: { ...draft, error: null, sending: true, operation },
      },
    }))
    return operation
  },

  completeSend: (key, operationId) => set((state) => {
    const draft = state.drafts[key]
    if (!draft || draft.operation?.operationId !== operationId) return state
    const { [key]: _removed, ...drafts } = state.drafts
    void _removed
    return { drafts }
  }),

  failSend: (key, operationId, error) => set((state) => {
    const draft = state.drafts[key]
    if (!draft || draft.operation?.operationId !== operationId) return state
    return {
      drafts: {
        ...state.drafts,
        [key]: { ...draft, error, sending: false },
      },
    }
  }),

  clearDraft: (key) => set((state) => {
    const { [key]: _removed, ...drafts } = state.drafts
    void _removed
    return { drafts }
  }),

  reset: () => set({ drafts: {} }),
}))

export function dfmReplyDraftHasContent(draft: DfmReplyDraft): boolean {
  return draft.text.trim().length > 0
}

export function useHasAnyDfmReplyDraft(): boolean {
  return useDfmReplyDraftStore((state) => Object.values(state.drafts).some(dfmReplyDraftHasContent))
}
