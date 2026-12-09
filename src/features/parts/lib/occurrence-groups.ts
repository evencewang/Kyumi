import { parseOccurrencePath } from '@/features/_shared'

import type { PartTreeNode } from '../types'

/**
 * View-only facts that decide whether a placement can be summarized with its
 * siblings. None of these values is persisted as Product Structure state.
 */
export interface OccurrenceGroupingState {
  configurationKey?: string | null
  overrideKey?: string | null
  pendingKey?: string | null
  permissionKey?: string | null
  selected?: boolean
  conflicted?: boolean
  forceExpanded?: boolean
}

export interface OccurrenceSiblingGroup {
  /** Synthetic view-state identity; never a Part, Usage, or occurrence key. */
  key: string
  parentRowKey: string
  partId: string
  name: string
  kind: PartTreeNode['kind']
  count: number
  accessibleLabel: string
  rowKeys: string[]
  usageIds: string[]
  occurrencePaths: string[][]
}

export interface OccurrenceSiblingGroupProjection {
  groups: OccurrenceSiblingGroup[]
  groupKeyByRowKey: Map<string, string>
}

interface Candidate {
  node: PartTreeNode & {
    rowKey: string
    parentRowKey: string
    usageId: string
  }
  occurrencePath: string[]
  compatibilityKey: string
}

function segment(value: string | null | undefined): string {
  const normalized = value ?? '<none>'
  return `${normalized.length}:${normalized}`
}

function compatibilityKey(
  node: PartTreeNode,
  state: OccurrenceGroupingState,
): string {
  return [
    node.parentRowKey,
    node.id,
    node.kind,
    node.currentReleaseId,
    state.configurationKey,
    state.overrideKey,
    state.pendingKey ?? String(node.hasOpenChange),
    state.permissionKey,
  ].map(segment).join('|')
}

function syntheticGroupKey(candidate: Candidate): string {
  // encodeURIComponent keeps the value stable and safely separate from the
  // versioned occurrence-key namespace. The length-prefixed source prevents
  // delimiter ambiguity before encoding.
  return `group-v1.${encodeURIComponent(candidate.compatibilityKey)}`
}

/**
 * Find compatible repeated siblings for optional `Name × N` presentation.
 *
 * This deliberately returns an overlay instead of rewriting the tree. Every
 * exact occurrence remains in the authoritative row collection, and every
 * group retains all Usage IDs and paths. Differing transforms and reference
 * designators are placement details and do not split a group; selection,
 * conflict, forced expansion, revisions, overrides, pending state, and
 * permission context do.
 */
export function occurrenceSiblingGroups(
  nodes: readonly PartTreeNode[],
  stateByRowKey: ReadonlyMap<string, OccurrenceGroupingState> = new Map(),
): OccurrenceSiblingGroupProjection {
  const candidatesByCompatibility = new Map<string, Candidate[]>()

  for (const node of nodes) {
    if (!node.rowKey
      || !node.parentRowKey
      || !node.usageId) continue
    const occurrencePath = parseOccurrencePath(node.rowKey)
    if (!occurrencePath
      || occurrencePath.length === 0
      || occurrencePath[occurrencePath.length - 1] !== node.usageId) continue

    const state = stateByRowKey.get(node.rowKey) ?? {}
    if (state.selected || state.conflicted || state.forceExpanded) continue

    const candidate: Candidate = {
      node: node as Candidate['node'],
      occurrencePath,
      compatibilityKey: compatibilityKey(node, state),
    }
    const siblings = candidatesByCompatibility.get(candidate.compatibilityKey)
    if (siblings) siblings.push(candidate)
    else candidatesByCompatibility.set(candidate.compatibilityKey, [candidate])
  }

  const groups: OccurrenceSiblingGroup[] = []
  const groupKeyByRowKey = new Map<string, string>()
  for (const candidates of candidatesByCompatibility.values()) {
    if (candidates.length < 2) continue
    const first = candidates[0]
    const key = syntheticGroupKey(first)
    const group: OccurrenceSiblingGroup = {
      key,
      parentRowKey: first.node.parentRowKey,
      partId: first.node.id,
      name: first.node.name,
      kind: first.node.kind,
      count: candidates.length,
      accessibleLabel: `${first.node.name}, ${candidates.length} placements`,
      rowKeys: candidates.map(({ node }) => node.rowKey),
      usageIds: candidates.map(({ node }) => node.usageId),
      occurrencePaths: candidates.map(({ occurrencePath }) => occurrencePath),
    }
    groups.push(group)
    for (const rowKey of group.rowKeys) groupKeyByRowKey.set(rowKey, key)
  }

  groups.sort((left, right) => left.key.localeCompare(right.key))
  return { groups, groupKeyByRowKey }
}
