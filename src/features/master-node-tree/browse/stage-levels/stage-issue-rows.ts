import type { MasterNodeTreeIssueProjection } from '../../side-card/issue-collaboration'

/**
 * What level 2 draws for one issue (R125; the prototype's R59, R60 and R66).
 *
 * The ring is worked out here, away from the drawing, because its sweep is a
 * rule rather than a look. Order and slot wording are the shared Issue-list
 * helpers used by both the side card and the stage.
 */

/** The circumference the ring's dash array is measured against. */
const STAGE_RING_CIRCUMFERENCE = 54.98

export interface StageIssueRing {
  /** The sweep's dash array, ready for the circle. */
  dashArray: string
}

export function stageIssueRing(issue: MasterNodeTreeIssueProjection): StageIssueRing {
  const counts = issue.task_counts
  const total = (counts?.open ?? 0) + (counts?.completed ?? 0) + (counts?.scrapped ?? 0)
  const done = (counts?.completed ?? 0) + (counts?.scrapped ?? 0)
  const swept = total > 0 ? (done / total) * STAGE_RING_CIRCUMFERENCE : 0
  return { dashArray: `${swept.toFixed(2)} ${STAGE_RING_CIRCUMFERENCE}` }
}
