import { sortDfmItemsByPriority } from '@/lib/dfm-priority'
import type { DfmItem } from '@/types'

export interface SelectReviewDfmItemsInput {
  /** Balloons scoped to the current review session (any status). */
  sessionItems: DfmItem[]
  /**
   * Every DFM balloon in the project - all sessions and the workspace, all
   * file versions, including in-flight pending creations.
   */
  allProjectItems: DfmItem[]
  /** The file versions under review in this round's package. */
  packageFileVersionIds: ReadonlySet<string>
  /** When this round started (review session `requested_at`/`created_at`). */
  roundStartedAt?: string | null
  /** When this round was finalized (decision `decided_at`), if it has been. */
  roundFinalizedAt?: string | null
}

export interface ReviewDfmScope {
  /**
   * The full set of balloons a review round surfaces - its own session items
   * plus the carried-in ones - sorted by priority.
   */
  items: DfmItem[]
  /** How many balloons were carried in (i.e. not raised in this session). */
  carriedInCount: number
}

function parseMs(value?: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

/**
 * Whether a carried-in balloon belongs to this round's surface.
 *
 * Open balloons always do. A resolved balloon only does if it was resolved
 * *during the round's lifetime* - at or after the round started, and (once the
 * round is finalized) no later than its decision. This is the "when was it
 * resolved" rule: a balloon resolved BEFORE the round started is already-closed
 * history and stays out; a balloon resolved DURING the round stays visible
 * (until finalized); a balloon resolved in a LATER round is out (only reachable
 * when viewing an already-finalized round). When the round start is unknown we
 * cannot place the resolution, so resolved balloons are conservatively excluded.
 */
function isCarriedInForRound(item: DfmItem, startMs: number | null, finalizedMs: number | null): boolean {
  if (item.status !== 'resolved') return true
  if (startMs == null) return false
  const resolvedMs = parseMs(item.resolvedAt)
  if (resolvedMs == null || resolvedMs < startMs) return false
  if (finalizedMs != null && resolvedMs > finalizedMs) return false
  return true
}

/**
 * The balloons a review round shows, scoped to the package's reviewed file
 * versions.
 *
 * On top of this session's own items (surfaced as-is, any status - the round
 * owns its feedback), we carry in balloons that sit on a reviewed version and
 * belong to the round per {@link isCarriedInForRound}: every still-open balloon,
 * plus any balloon resolved during the round. Carried-in balloons may come from
 * the workspace (review_session_id null) or an earlier round on the same
 * version.
 *
 * Excluded carry-ins: items already in `sessionItems` (dedup by id), in-flight
 * pending creations (always session-scoped here), balloons resolved before the
 * round started (or after it was finalized), and balloons on versions outside
 * the package (a balloon on STP v1 stays dissociated when the package reviews
 * STP v2).
 */
export function selectReviewDfmItems({
  sessionItems,
  allProjectItems,
  packageFileVersionIds,
  roundStartedAt,
  roundFinalizedAt,
}: SelectReviewDfmItemsInput): ReviewDfmScope {
  const sessionItemIds = new Set(sessionItems.map((item) => item.id))
  const startMs = parseMs(roundStartedAt)
  const finalizedMs = parseMs(roundFinalizedAt)

  const carriedIn = allProjectItems.filter((item) =>
    !item._pendingStatus
    && !sessionItemIds.has(item.id)
    && !!item.file_version_id
    && packageFileVersionIds.has(item.file_version_id)
    && isCarriedInForRound(item, startMs, finalizedMs),
  )

  return {
    items: sortDfmItemsByPriority([...sessionItems, ...carriedIn]),
    carriedInCount: carriedIn.length,
  }
}
