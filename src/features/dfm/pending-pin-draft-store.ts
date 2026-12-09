import { create } from 'zustand'

import type { Annotation3dVector, AnnotationCategory, IssuePriority } from '@/types'

export interface PendingDfmPinCreatedResult {
  thread_id: string
  message_id: string | null
  annotation_id: string | null
  dfm_pin_number: number | null
}

export interface PendingDfmPin {
  tempId: string
  ownerUserId: string
  projectId: string
  fileVersionId: string
  viewMode: '2d' | '3d'
  status: 'saving' | 'failed'
  error?: string
  pinNumber: number
  priority: IssuePriority
  title: string
  description: string
  category: AnnotationCategory
  location: string
  pinX: number
  pinY: number
  position?: Annotation3dVector
  normal?: Annotation3dVector
  cameraState?: { position: Annotation3dVector; target: Annotation3dVector; zoom?: number }
  attachments?: File[]
  attachmentOperationIds?: string[]
  markupStrokes?: unknown[]
  markupBatchId?: string
  createdResult?: PendingDfmPinCreatedResult
  completedAttachmentOperationIds?: string[]
  markupLinked?: boolean
  rpcInput: Record<string, unknown>
}

interface PendingDfmPinDraftState {
  activeUserId: string | null
  pendingPins: PendingDfmPin[]
  applyAuthIdentity: (userId: string | null) => void
  addPendingPin: (pin: PendingDfmPin) => void
  updatePendingPinStatus: (
    tempId: string,
    ownerUserId: string,
    status: 'saving' | 'failed',
    error?: string,
  ) => void
  recordPendingPinCreatedResult: (
    tempId: string,
    ownerUserId: string,
    result: PendingDfmPinCreatedResult,
  ) => void
  markPendingPinAttachmentComplete: (
    tempId: string,
    ownerUserId: string,
    operationId: string,
  ) => void
  markPendingPinMarkupComplete: (tempId: string, ownerUserId: string) => void
  claimPendingPinRetry: (tempId: string, ownerUserId: string) => PendingDfmPin | null
  removePendingPin: (tempId: string, ownerUserId: string) => void
}

export const usePendingDfmPinDraftStore = create<PendingDfmPinDraftState>((set, get) => ({
  activeUserId: null,
  pendingPins: [],

  applyAuthIdentity: (userId) => set((state) => {
    if (state.activeUserId === userId) return state
    if (userId === null) {
      return {
        activeUserId: null,
        pendingPins: state.pendingPins.map((pin) =>
          pin.ownerUserId === state.activeUserId && pin.status === 'saving'
            ? {
                ...pin,
                status: 'failed' as const,
                error: 'Save paused when your session ended. Sign in again to retry.',
              }
            : pin,
        ),
      }
    }
    return {
      activeUserId: userId,
      pendingPins: state.pendingPins.filter((pin) => pin.ownerUserId === userId),
    }
  }),

  addPendingPin: (pin) => set((state) =>
    pin.ownerUserId === state.activeUserId
      ? { pendingPins: [...state.pendingPins, pin] }
      : state,
  ),

  updatePendingPinStatus: (tempId, ownerUserId, status, error) => set((state) => ({
    pendingPins: state.pendingPins.map((pin) =>
      pin.tempId === tempId
        && pin.ownerUserId === ownerUserId
        && ownerUserId === state.activeUserId
        ? { ...pin, status, error }
        : pin,
    ),
  })),

  recordPendingPinCreatedResult: (tempId, ownerUserId, result) => set((state) => ({
    pendingPins: state.pendingPins.map((pin) =>
      pin.tempId === tempId
        && pin.ownerUserId === ownerUserId
        && ownerUserId === state.activeUserId
        ? { ...pin, createdResult: pin.createdResult ?? result }
        : pin,
    ),
  })),

  markPendingPinAttachmentComplete: (tempId, ownerUserId, operationId) => set((state) => ({
    pendingPins: state.pendingPins.map((pin) => {
      if (
        pin.tempId !== tempId
        || pin.ownerUserId !== ownerUserId
        || ownerUserId !== state.activeUserId
      ) return pin
      const completed = pin.completedAttachmentOperationIds ?? []
      return completed.includes(operationId)
        ? pin
        : { ...pin, completedAttachmentOperationIds: [...completed, operationId] }
    }),
  })),

  markPendingPinMarkupComplete: (tempId, ownerUserId) => set((state) => ({
    pendingPins: state.pendingPins.map((pin) =>
      pin.tempId === tempId
        && pin.ownerUserId === ownerUserId
        && ownerUserId === state.activeUserId
        ? { ...pin, markupLinked: true }
        : pin,
    ),
  })),

  claimPendingPinRetry: (tempId, ownerUserId) => {
    const state = get()
    if (state.activeUserId !== ownerUserId) return null
    const pin = state.pendingPins.find((candidate) =>
      candidate.tempId === tempId && candidate.ownerUserId === ownerUserId,
    )
    if (!pin || pin.status !== 'failed') return null

    const claimed = { ...pin, status: 'saving' as const, error: undefined }
    set({
      pendingPins: state.pendingPins.map((candidate) => candidate === pin ? claimed : candidate),
    })
    return claimed
  },

  removePendingPin: (tempId, ownerUserId) => set((state) => ({
    pendingPins: state.pendingPins.filter((pin) =>
      pin.tempId !== tempId
      || pin.ownerUserId !== ownerUserId
      || ownerUserId !== state.activeUserId,
    ),
  })),
}))

export function applyPendingDfmPinDraftIdentity(userId: string | null): void {
  usePendingDfmPinDraftStore.getState().applyAuthIdentity(userId)
}

export function useHasPendingDfmPinDraft(): boolean {
  return usePendingDfmPinDraftStore((state) => state.pendingPins.length > 0)
}
