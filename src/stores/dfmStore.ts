import { create } from 'zustand'
import type { DfmItem, DfmComment, DfmReviewStatus } from '@/types'
import type { ModelArtifactMetadata, UploadLifecycleStatus } from '@/lib/model-processing-adapter'

// --- Undo entry type ---
interface UndoEntry {
  type: 'add' | 'delete'
  item: DfmItem
}

export interface DrawingProcessingState {
  status: UploadLifecycleStatus
  fileVersionId: string | null
  fileSizeBytes: number | null
  jobId: string | null
  artifacts: ModelArtifactMetadata[]
  errorCode: string | null
  errorMessage: string | null
}

export type ProcessingStateMap = Record<string, DrawingProcessingState>

/** Default processing slice - also reset on workspace project change to avoid cross-project Zustand bleed. */
export const initialDrawingProcessingState: DrawingProcessingState = {
  status: 'idle',
  fileVersionId: null,
  fileSizeBytes: null,
  jobId: null,
  artifacts: [],
  errorCode: null,
  errorMessage: null,
}

export function processingStateFor(
  processing: ProcessingStateMap,
  fileVersionId: string | null | undefined,
): DrawingProcessingState {
  return fileVersionId ? (processing[fileVersionId] ?? { ...initialDrawingProcessingState, fileVersionId }) : initialDrawingProcessingState
}

export function hasActiveProcessing(state: DrawingProcessingState): boolean {
  return state.status === 'queued' || state.status === 'processing' || state.status === 'loading' || state.status === 'uploading'
}

// --- Store shape ---
interface DfmState {
  // Data
  dfmItems: DfmItem[]
  reviewStatus: DfmReviewStatus
  currentRound: number

  // UI state
  selectedItemId: string | null
  isPlacingPin: boolean
  newPinPosition: { x: number; y: number } | null

  // Undo
  undoStack: UndoEntry[]

  // Projects
  projects: Array<{
    id: string
    name: string
    partNumber: string
    revision: string
    status: string
    externalPartner: string
    drawingUrl: string | null
  }>

  // Upload lifecycle
  currentUploadProjectId: string | null
  drawingFileUrl: string | null
  drawingFileName: string | null
  drawingIsPdf: boolean
  drawingProcessing: ProcessingStateMap
  stepProcessing: ProcessingStateMap

  // Milestone progress
  dfmMilestoneComplete: boolean
  milestones: Array<{ code: string; status: 'completed' | 'active' | 'upcoming' }>
  milestoneChecks: Array<{ id: string; label: string; completed: boolean }>

  // Actions - data
  addProject: (project: DfmState['projects'][0]) => void
  updateProject: (id: string, updates: Partial<Omit<DfmState['projects'][0], 'id'>>) => void
  setCurrentUploadProjectId: (id: string | null) => void
  setDrawingFile: (url: string, name: string, isPdf: boolean) => void
  clearDrawingFile: () => void
  setDrawingProcessing: (fileVersionId: string, state: Partial<DrawingProcessingState>) => void
  setStepProcessing: (fileVersionId: string, state: Partial<DrawingProcessingState>) => void
  clearDrawingProcessing: (fileVersionId?: string) => void
  clearStepProcessing: (fileVersionId?: string) => void
  addItem: (item: DfmItem) => void
  deleteItem: (itemId: string) => void
  addComment: (itemId: string, comment: DfmComment) => void
  toggleResolve: (itemId: string) => void
  setItemStatus: (itemId: string, status: 'open' | 'resolved') => void
  submitFeedback: () => void
  requestReview: () => void
  completeDfmMilestone: () => void
  toggleMilestoneCheck: (id: string) => void

  // Actions - UI
  setSelectedItem: (id: string | null) => void
  setPlacingPin: (placing: boolean) => void
  placePin: (x: number, y: number) => void
  resetPlacement: () => void

  // Actions - undo
  undo: () => void
}

export const useDfmStore = create<DfmState>((set) => ({
  dfmItems: [],
  reviewStatus: 'idle',
  currentRound: 1,

  projects: [],

  // Upload lifecycle
  currentUploadProjectId: null,
  drawingFileUrl: null,
  drawingFileName: null,
  drawingIsPdf: false,
  drawingProcessing: {},
  stepProcessing: {},

  // Milestone progress
  dfmMilestoneComplete: false,
  milestoneChecks: [
    { id: 'gr-1', label: 'All DFM items reviewed by external partner', completed: false },
    { id: 'gr-2', label: 'Critical priority items addressed with design changes', completed: false },
    { id: 'gr-3', label: 'Medium priority items accepted or resolved', completed: false },
    { id: 'gr-4', label: 'Updated drawing revision uploaded', completed: false },
    { id: 'gr-5', label: 'Engineering sign-off on accepted trade-offs', completed: false },
  ],
  milestones: [
    { code: 'EVT', status: 'active' as const },
    { code: 'DVT', status: 'upcoming' as const },
    { code: 'PVT', status: 'upcoming' as const },
    { code: 'MP', status: 'upcoming' as const },
    { code: 'FVT', status: 'upcoming' as const },
  ],

  // UI
  selectedItemId: null,
  isPlacingPin: false,
  newPinPosition: null,

  // Undo
  undoStack: [],

  // --- Data actions ---
  addProject: (project) =>
    set((state) => ({ projects: [...state.projects, project] })),

  updateProject: (id, updates) =>
    set((state) => ({
      projects: state.projects.map((p) =>
        p.id === id ? { ...p, ...updates } : p
      ),
    })),

  setCurrentUploadProjectId: (id) =>
    set({ currentUploadProjectId: id }),

  setDrawingFile: (url, name, isPdf) =>
    set({ drawingFileUrl: url, drawingFileName: name, drawingIsPdf: isPdf }),

  clearDrawingFile: () =>
    set({
      currentUploadProjectId: null,
      drawingFileUrl: null,
      drawingFileName: null,
      drawingIsPdf: false,
      drawingProcessing: {},
    }),

  setDrawingProcessing: (fileVersionId, state) =>
    set((currentState) => ({
      drawingProcessing: {
        ...currentState.drawingProcessing,
        [fileVersionId]: {
          ...initialDrawingProcessingState,
          ...currentState.drawingProcessing[fileVersionId],
          ...state,
          fileVersionId,
        },
      },
    })),

  setStepProcessing: (fileVersionId, state) =>
    set((currentState) => ({
      stepProcessing: {
        ...currentState.stepProcessing,
        [fileVersionId]: {
          ...initialDrawingProcessingState,
          ...currentState.stepProcessing[fileVersionId],
          ...state,
          fileVersionId,
        },
      },
    })),

  clearDrawingProcessing: (fileVersionId) =>
    set((state) => {
      if (!fileVersionId) return { drawingProcessing: {} }
      const drawingProcessing = { ...state.drawingProcessing }
      delete drawingProcessing[fileVersionId]
      return { drawingProcessing }
    }),

  clearStepProcessing: (fileVersionId) =>
    set((state) => {
      if (!fileVersionId) return { stepProcessing: {} }
      const stepProcessing = { ...state.stepProcessing }
      delete stepProcessing[fileVersionId]
      return { stepProcessing }
    }),

  addItem: (item) =>
    set((state) => ({
      dfmItems: [...state.dfmItems, item],
      undoStack: [...state.undoStack, { type: 'add', item }],
    })),

  deleteItem: (itemId) =>
    set((state) => {
      const item = state.dfmItems.find((i) => i.id === itemId)
      return {
        dfmItems: state.dfmItems.filter((i) => i.id !== itemId),
        selectedItemId: state.selectedItemId === itemId ? null : state.selectedItemId,
        undoStack: item ? [...state.undoStack, { type: 'delete', item }] : state.undoStack,
      }
    }),

  addComment: (itemId, comment) =>
    set((state) => ({
      dfmItems: state.dfmItems.map((item) =>
        item.id === itemId
          ? { ...item, comments: [...item.comments, comment], commentCount: item.comments.length + 1 }
          : item
      ),
    })),

  toggleResolve: (itemId) =>
    set((state) => ({
      dfmItems: state.dfmItems.map((item) =>
        item.id === itemId
          ? { ...item, status: item.status === 'open' ? 'resolved' as const : 'open' as const }
          : item
      ),
    })),

  setItemStatus: (itemId, status) =>
    set((state) => ({
      dfmItems: state.dfmItems.map((item) =>
        item.id === itemId ? { ...item, status } : item
      ),
    })),

  submitFeedback: () =>
    set({ reviewStatus: 'submitted' }),

  requestReview: () =>
    set({ reviewStatus: 'requested' }),

  toggleMilestoneCheck: (id) =>
    set((state) => ({
      milestoneChecks: state.milestoneChecks.map((check) =>
        check.id === id ? { ...check, completed: !check.completed } : check
      ),
    })),

  completeDfmMilestone: () =>
    set({
      dfmMilestoneComplete: true,
      milestones: [
        { code: 'EVT', status: 'completed' as const },
        { code: 'DVT', status: 'active' as const },
        { code: 'PVT', status: 'upcoming' as const },
        { code: 'MP', status: 'upcoming' as const },
        { code: 'FVT', status: 'upcoming' as const },
      ],
    }),

  // --- UI actions ---
  setSelectedItem: (id) => set({ selectedItemId: id }),

  setPlacingPin: (placing) =>
    set({ isPlacingPin: placing, newPinPosition: placing ? null : null }),

  placePin: (x, y) => set({ newPinPosition: { x, y } }),

  resetPlacement: () =>
    set({ isPlacingPin: false, newPinPosition: null }),

  // --- Undo ---
  undo: () =>
    set((state) => {
      if (state.undoStack.length === 0) return state
      const last = state.undoStack[state.undoStack.length - 1]
      const remaining = state.undoStack.slice(0, -1)

      if (last.type === 'add') {
        return {
          dfmItems: state.dfmItems.filter((i) => i.id !== last.item.id),
          selectedItemId: state.selectedItemId === last.item.id ? null : state.selectedItemId,
          undoStack: remaining,
        }
      } else {
        return {
          dfmItems: [...state.dfmItems, last.item],
          selectedItemId: last.item.id,
          undoStack: remaining,
        }
      }
    }),
}))
