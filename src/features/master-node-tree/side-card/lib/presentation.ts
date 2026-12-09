import { ageWord } from '@/lib/format-time'

import type {
  MasterNodeTreeHistoryEntry,
  MasterNodeTreeHistoryNode,
  MasterNodeTreeResolvedRevision,
} from '../types'


/**
 * The ledger's and the revision detail's date (MNT Card Regions 3A-a, 3E-a),
 * the rebuild's one date word since R341: "26 Aug" this year, "26 Aug 2025"
 * from another. The exact moment stays in the time's tooltip.
 */
export function masterNodeTreeShortDate(value: string): string {
  return ageWord(value) || value
}

/**
 * The letter or number a revision label carries, for the detail's standing
 * pair (3E-a): "Rev C" and "Revision 2" read "C" and "2"; any other label
 * stands whole.
 */
export function masterNodeTreeRevisionMark(label: string): string {
  return /^rev(?:ision)?\s+(\S+)$/i.exec(label.trim())?.[1] ?? label
}

/**
 * The release an entry follows, for the detail's delta title (3E-a): the
 * nearest older release in the ledger, whatever governed changes sit
 * between. The oldest release, and a change with no release before it,
 * have none.
 */
export function masterNodeTreeEarlierRelease(
  entry: Pick<MasterNodeTreeHistoryEntry, 'nodeId'>,
  entries: readonly MasterNodeTreeHistoryEntry[],
): MasterNodeTreeHistoryEntry | null {
  const index = entries.findIndex((candidate) => candidate.nodeId === entry.nodeId)
  if (index < 0) return null
  return entries.slice(index + 1).find((candidate) => candidate.kind === 'release') ?? null
}

export function masterNodeTreeChangeContext(node: Pick<MasterNodeTreeHistoryNode, 'kind' | 'state'>): string | null {
  if (node.kind !== 'change') return null
  const status = node.state.replaceAll('_', ' ')
  return `Change · ${status.charAt(0).toUpperCase()}${status.slice(1)}`
}

function masterNodeTreeHistoryLabel(
  node: Pick<MasterNodeTreeHistoryNode, 'label' | 'kind' | 'revisionNumber'>,
): string {
  const label = node.label?.trim()
  if (label) return label
  if (node.kind === 'change') return 'Change'
  return node.revisionNumber === null ? 'Revision' : `Revision ${node.revisionNumber}`
}

/**
 * The ledger's spelling (Card Regions 3A-a, 3E-a): "Rev 3", the same word the
 * card head uses. The wire labels a release "Revision 3"; a label that already
 * reads "Rev B" or names a change is left as it is.
 */
export function masterNodeTreeLedgerLabel(
  node: Pick<MasterNodeTreeHistoryNode, 'label' | 'kind' | 'revisionNumber'>,
): string {
  return masterNodeTreeHistoryLabel(node).replace(/^Revision\b/, 'Rev')
}

export function masterNodeTreeRevisionLabel(
  revision: MasterNodeTreeResolvedRevision,
): string {
  if (revision.status === 'unavailable') return 'Revision unavailable'
  return masterNodeTreeHistoryLabel(revision.node)
}

export function masterNodeTreeRevisionNumber(
  revision: MasterNodeTreeResolvedRevision,
): number | null {
  if (revision.status === 'unavailable') return null
  return revision.node.revisionNumber
}
