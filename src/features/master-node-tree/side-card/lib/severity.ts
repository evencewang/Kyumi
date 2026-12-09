import type { MasterNodeTreeRevisionSummary } from '../../lib/revision-summary-query'
import type { IssuePinSeverityWire, IssueProjectionWire } from '@/features/_shared'

export interface MasterNodeTreeSeverityCounts {
  critical: number
  major: number
  minor: number
}

const MASTER_NODE_TREE_SEVERITIES = ['critical', 'major', 'minor'] as const

export type MasterNodeTreeSeverity = typeof MASTER_NODE_TREE_SEVERITIES[number]

export const issueSeverityName: Record<IssuePinSeverityWire, string> = {
  crit: 'Critical',
  maj: 'Major',
  min: 'Minor',
}

/**
 * A tile's severity, as its glyph draws it (G5c, Jimmy: "A · Coloured
 * glyph"): critical, major or minor; none (or unassessed) keeps the grey.
 */
export function issueTileSeverity(
  issue: Pick<IssueProjectionWire, 'severity'>,
): 'critical' | 'major' | 'minor' | undefined {
  return issue.severity === 'crit' ? 'critical'
    : issue.severity === 'maj' ? 'major'
      : issue.severity === 'min' ? 'minor' : undefined
}

/** The server resolves legacy pin/DFM values. Unknown stays visibly unknown. */
export function issueSeverityLabel(issue: Pick<IssueProjectionWire, 'severity'>): string {
  return issue.severity ? issueSeverityName[issue.severity] : 'Not assessed'
}

/**
 * The Issue severity buckets as the card and side-card head draw them.
 * Revision summaries count each assessed open, non-archived Issue once,
 * pinned or unpinned. Unknown legacy values contribute to the total but no
 * severity bucket. No summary, no counts: the issue list never substitutes.
 */
export function shownSeverities(
  summary: MasterNodeTreeRevisionSummary | undefined,
): MasterNodeTreeSeverity[] {
  const counts = summary?.priorityCounts
  return counts ? MASTER_NODE_TREE_SEVERITIES.filter((severity) => counts[severity] > 0) : []
}

/** One chip's own name, for its tooltip: "2 minor" (G6a fix 9). */
export function severityChipLabel(counts: MasterNodeTreeSeverityCounts, severity: MasterNodeTreeSeverity): string {
  return `${counts[severity]} ${severity}`
}

/**
 * The counts spoken as drawn: only the severities that show ("Open issues: 1
 * critical, 2 minor"), since the chips hide a zero and differ by colour alone
 * (the prototype's dots have no shape or letter; G6a fix 9).
 */
export function severityCountsLabel(counts: MasterNodeTreeSeverityCounts): string {
  const shown = MASTER_NODE_TREE_SEVERITIES.filter((severity) => counts[severity] > 0)
  return `Open issues: ${shown.map((severity) => severityChipLabel(counts, severity)).join(', ')}`
}
