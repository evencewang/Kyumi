import type { IssueProjectionWire } from '@/features/_shared'

/**
 * The four kinds (21-issues-tasks B9): the wire's `thread_type` names them
 * as the tiles and the composer do, so a kind is its wire type.
 */
export type MasterNodeTreeIssueKind = IssueProjectionWire['thread_type']

export type MasterNodeTreeIssueType = MasterNodeTreeIssueKind

const KINDS = new Set<string>(['question', 'finding', 'blocker', 'note'])

/** A type the wire grows later reads as a Note rather than as nothing, so a tile never loses its glyph. */
export function issueKind(issueType: MasterNodeTreeIssueType): MasterNodeTreeIssueKind {
  return KINDS.has(issueType) ? issueType : 'note'
}

/** The four kinds in the order the composer's KIND row draws them. */
export const MASTER_NODE_TREE_ISSUE_KINDS = [
  'question',
  'finding',
  'blocker',
  'note',
] as const satisfies readonly MasterNodeTreeIssueKind[]

const KIND_LABEL: Record<MasterNodeTreeIssueKind, string> = {
  blocker: 'Blocker',
  finding: 'Finding',
  note: 'Note',
  question: 'Question',
}

export function issueKindLabel(kind: MasterNodeTreeIssueKind): string {
  return KIND_LABEL[kind]
}
