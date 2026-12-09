import { useSyncExternalStore } from 'react'

import type { SideCardKeptDraft } from './components/SideCardComposeTakeover'

/**
 * The kept composer drafts, as the prototype holds them (R287,
 * `prototype.js:374, 1863-1872`: `drafts[me + ':' + nodeId + '@' + rev]`).
 *
 * They live beside the card rather than inside it, so the guard's sentence is
 * true as written: keep a draft, close the card or select another node, come
 * back, and the Draft tile and the Resume draft foot are still there
 * (smoothness 10). The key carries the person, the node and the revision, so
 * one person's draft is never another's and a draft never crosses a revision.
 * Nothing is written to disk: the drafts live for the session, as the
 * prototype's do, and go with the tab.
 */
const drafts = new Map<string, SideCardKeptDraft>()
const listeners = new Set<() => void>()

function announce() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setMasterNodeTreeIssueDraft(
  key: string,
  draft: SideCardKeptDraft | null,
): void {
  if (draft) drafts.set(key, draft)
  else if (!drafts.delete(key)) return
  announce()
}

/** The draft kept under this key, or null. A null key never holds one. */
export function useMasterNodeTreeIssueDraft(key: string | null): SideCardKeptDraft | null {
  return useSyncExternalStore(
    subscribe,
    () => (key ? drafts.get(key) ?? null : null),
    () => null,
  )
}

/** Drops every kept draft. The tests start from an empty store. */
export function clearMasterNodeTreeIssueDrafts(): void {
  if (drafts.size === 0) return
  drafts.clear()
  announce()
}
