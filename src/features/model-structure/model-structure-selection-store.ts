import { create } from 'zustand'
import type { ChangeType, InstanceId } from './types'

/** A future 'diff' mode is a new case here (additive) — the reflect effect switches
 * on this and already owns the per-instance color channel it would write. */
export type AssemblyIsolationMode = 'default' | 'reveal' | 'exclusive'

interface AssemblySelectionState {
  mode: AssemblyIsolationMode
  /** Source of truth for isolation — a SET of instance ids from day one, so a later
   * per-instance subset (3 of 4 propellers) needs no store or effect rework. */
  selected: ReadonlySet<InstanceId>
  /** RESERVED for the future cross-version diff: `mode:'diff'` reads this and colors
   * each instance by change type. Never written in v1 — keep the slot. */
  decoration: ReadonlyMap<InstanceId, ChangeType> | undefined
  reveal: (ids: InstanceId[]) => void
  exclusiveShow: (ids: InstanceId[]) => void
  clear: () => void
}

/** Ephemeral UI state ONLY — the meeting point of tree, context menu, and viewport.
 * Holds no manifest-derived data (server-derived state stays out of zustand; the
 * manifest maps live in use-assembly-maps). Actions take already-resolved
 * InstanceId[]: `resolve(ctx)` lives in the gesture dispatch layer, not here, so the
 * store never imports the manifest. */
export const useModelStructureSelectionStore = create<AssemblySelectionState>((set) => ({
  mode: 'default',
  selected: new Set<InstanceId>(),
  decoration: undefined,
  reveal: (ids) => set({ selected: new Set(ids), mode: 'reveal' }),
  exclusiveShow: (ids) => set({ selected: new Set(ids), mode: 'exclusive' }),
  clear: () => set({ selected: new Set<InstanceId>(), mode: 'default' }),
}))
