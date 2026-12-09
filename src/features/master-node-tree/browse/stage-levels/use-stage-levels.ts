import { useCallback, useMemo, useState } from 'react'

/** One node's levels, open on the stage (R125, prototype R53). */
interface StageLevelEntry {
  /** The issue level 3 works, or null while only the list is open. */
  issueId: string | null
  /**
   * When this cascade was opened. The newest sits on top, since two cascades
   * may overlap and neither pushes the other aside (prototype R53).
   */
  seq: number
}

type StageLevelEntries = Readonly<Record<string, StageLevelEntry>>

export interface MasterNodeTreeStageLevels {
  /** Whether this node's levels are open, for the card and its blade. */
  isOpen: (partId: string) => boolean
  /** The issue this node's level 3 works, or null. */
  issueOf: (partId: string) => string | null
  /** How high this node's cascade sits over the others. */
  depthOf: (partId: string) => number
  /** The blade's press: open the levels, or close them if they are open. */
  toggle: (partId: string) => void
  /** Opens one issue on the stage (level 3), opening the levels if needed. */
  openIssue: (partId: string, issueId: string) => void
  /** Closes from this level down: 2 takes the cascade, 3 takes the issue.
   * Level 3 is F11c's: nothing opens it until levels 3 and 4 are built. */
  close: (partId: string, level: 2 | 3) => void
  /** Every node whose levels are open, for a host that must close them all. */
  openPartIds: readonly string[]
  /** Closes every cascade: the toggle going off, or the person casting away. */
  closeAll: () => void
  /**
   * The side card took this issue, so the stage lets it go (R55): level 3
   * closes and level 2 stays open with no row selected. F11c's, and unused
   * until the surface can hand an issue over in both directions.
   */
  releaseIssue: (issueId: string) => void
}

function nextSeq(entries: StageLevelEntries): number {
  return Object.values(entries).reduce((high, entry) => Math.max(high, entry.seq), 0) + 1
}

function without(entries: StageLevelEntries, partId: string): StageLevelEntries {
  return Object.fromEntries(
    Object.entries(entries).filter(([id]) => id !== partId),
  )
}

/**
 * The stage's own levels (R125, R289; the prototype's R53 to R66, which the
 * parity ruling R59 makes normative here).
 *
 * One place at a time is the rule that shapes this: the stage holds which node
 * is open and which issue it works, and hands the side card's own door the job
 * of showing comments. Nothing here reads or writes the side card; the surface
 * wires the two together, so neither owns the other.
 */
export function useMasterNodeTreeStageLevels(): MasterNodeTreeStageLevels {
  const [entries, setEntries] = useState<StageLevelEntries>({})

  const openIssue = useCallback((partId: string, issueId: string) => {
    setEntries((current) => ({
      ...current,
      [partId]: { issueId, seq: current[partId]?.seq ?? nextSeq(current) },
    }))
  }, [])

  const toggle = useCallback((partId: string) => {
    setEntries((current) => (current[partId]
      ? without(current, partId)
      : { ...current, [partId]: { issueId: null, seq: nextSeq(current) } }))
  }, [])

  const close = useCallback((partId: string, level: 2 | 3) => {
    setEntries((current) => {
      const entry = current[partId]
      if (!entry) return current
      if (level === 2) return without(current, partId)
      return entry.issueId === null ? current : { ...current, [partId]: { ...entry, issueId: null } }
    })
  }, [])

  const releaseIssue = useCallback((issueId: string) => {
    setEntries((current) => {
      const held = Object.entries(current).filter(([, entry]) => entry.issueId === issueId)
      if (held.length === 0) return current
      const next = { ...current }
      for (const [partId, entry] of held) next[partId] = { ...entry, issueId: null }
      return next
    })
  }, [])

  // Closing what is already closed changes nothing: the empty map keeps its
  // identity, so a host may call this from an effect without looping.
  const closeAll = useCallback(() => {
    setEntries((current) => (Object.keys(current).length === 0 ? current : {}))
  }, [])

  const openPartIds = useMemo(() => Object.keys(entries), [entries])

  // One object per state, not per render, so a host's effects may depend on
  // it and only fire when something they read has really changed.
  return useMemo(() => ({
    isOpen: (partId: string) => Boolean(entries[partId]),
    issueOf: (partId: string) => entries[partId]?.issueId ?? null,
    depthOf: (partId: string) => entries[partId]?.seq ?? 0,
    toggle,
    openIssue,
    close,
    openPartIds,
    closeAll,
    releaseIssue,
  }), [close, closeAll, entries, openIssue, openPartIds, releaseIssue, toggle])
}
