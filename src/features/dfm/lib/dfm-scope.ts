import { fileTypeForVersion } from '@/lib/file-version'
import type { PendingDfmPin } from '../pending-pin-draft-store'
import type { DfmItem, FileRecord, FileVersion } from '@/types'

import type { DfmStatusFilter } from '../types'

/**
 * Pure DFM scoping/derivation helpers - the rules that decide which balloons
 * appear on which surface, how pins are numbered, and how 3D pin data is built.
 *
 * Extracted verbatim from the Workspace orchestration so the rules are unit
 * tested directly. Framework-free: no React, no hooks. See
 * docs/architecture/workspace-feature-slices.md.
 */

// `fileTypeForVersion` is a neutral file/version helper (its canonical home is
// `@/lib/file-version`). Re-exported here so the dfm barrel keeps exposing it for
// existing consumers and so the scoping helpers below can use it.
export { fileTypeForVersion }

/** Whether an item passes the sidebar/canvas status filter. */
export function matchesDfmStatusFilter(item: DfmItem, filter: DfmStatusFilter): boolean {
  return filter === 'resolved' ? item.status === 'resolved' : item.status !== 'resolved'
}

/** Filter a list of items by the status filter. */
export function filterDfmItemsByStatus(items: DfmItem[], filter: DfmStatusFilter): DfmItem[] {
  return items.filter((item) => matchesDfmStatusFilter(item, filter))
}

/**
 * Items scoped to the currently displayed surface version. Version-less items
 * follow the displayed surface only when not inspecting a non-baseline version.
 * No displayed version → fall back to the revision-package set.
 */
export function selectActiveFileDfmItems(
  dfmItems: DfmItem[],
  params: {
    displayedVersionId: string | null | undefined
    isInspectingVersion: boolean
    revisionPackageDfmItems: DfmItem[]
  },
): DfmItem[] {
  const { displayedVersionId, isInspectingVersion, revisionPackageDfmItems } = params
  if (!displayedVersionId) return revisionPackageDfmItems
  return dfmItems.filter((item) => {
    if (!item.file_version_id) return !isInspectingVersion
    return item.file_version_id === displayedVersionId
  })
}

/**
 * Items for the 2D canvas overlay. With a displayed version, use the active-file
 * set; otherwise (no specific version) keep version-less items and any item whose
 * file is a 2D type (pdf/image/unknown).
 */
export function selectDrawingDfmItems(
  dfmItems: DfmItem[],
  params: {
    files: FileRecord[]
    displayedVersionId: string | null | undefined
    activeFileDfmItems: DfmItem[]
  },
): DfmItem[] {
  const { files, displayedVersionId, activeFileDfmItems } = params
  if (displayedVersionId) return activeFileDfmItems
  return dfmItems.filter((item) => {
    if (!item.file_version_id) return true
    const fileType = fileTypeForVersion(files, item.file_version_id)
    return fileType === 'unknown' || fileType === 'pdf' || fileType === 'image'
  })
}

/** Items for the 3D model overlay: on the displayed model version and matching the filter. */
export function selectModelDfmItems(
  dfmItems: DfmItem[],
  params: { stepVersionId: string | null | undefined; statusFilter: DfmStatusFilter },
): DfmItem[] {
  const { stepVersionId, statusFilter } = params
  return dfmItems.filter(
    (item) => item.file_version_id === stepVersionId && matchesDfmStatusFilter(item, statusFilter),
  )
}

/**
 * Next pin number for a freshly placed pin: one above the max existing/ pending
 * pin number, scoped to the active pin file version (or all items when no
 * version is active).
 */
export function computeNextDisplayPinNumber(
  dfmItems: DfmItem[],
  pendingPins: readonly { pinNumber: number }[],
  activePinFileVersionId: string | null | undefined,
): number {
  const scopedItems = activePinFileVersionId
    ? dfmItems.filter((item) => item.file_version_id === activePinFileVersionId)
    : dfmItems
  return (
    Math.max(
      scopedItems.reduce((max, item) => Math.max(max, item.pinNumber), 0),
      pendingPins.reduce((max, pin) => Math.max(max, pin.pinNumber), 0),
    ) + 1
  )
}

/**
 * Split DFM items into the two version-compare panels. The lower version_number
 * is "old", the higher is "new" - mirroring the VersionCompare file-url ordering.
 */
export function splitCompareDfmItems(
  dfmItems: DfmItem[],
  params: { compareWithVersion: FileVersion | null | undefined; activeVersion: FileVersion | null | undefined },
): { oldItems: DfmItem[]; newItems: DfmItem[] } {
  const { compareWithVersion, activeVersion } = params
  if (!compareWithVersion || !activeVersion) return { oldItems: [], newItems: [] }
  const oldId =
    compareWithVersion.version_number < activeVersion.version_number ? compareWithVersion.id : activeVersion.id
  const newId =
    compareWithVersion.version_number < activeVersion.version_number ? activeVersion.id : compareWithVersion.id
  return {
    oldItems: dfmItems.filter((item) => item.file_version_id === oldId),
    newItems: dfmItems.filter((item) => item.file_version_id === newId),
  }
}

export interface SnapshotDfmScope {
  partId: string
  checkinId: string
  /** The revision's release node, which its Issues are read by (21-issues-tasks F0). */
  releaseNodeId: string
  /** The revision's number, which an item raised on it is keyed by; null off a release. */
  revisionNumber: number | null
  fileVersionId: string
}

/** Where a DFM item on a snapshot is raised: the snapshot's scope without its file. */
/** The scope a comment is raised in: the snapshot, and the draft shown over it when one is. */
export type SnapshotDfmCommentScope = Omit<SnapshotDfmScope, 'fileVersionId'> & { draftId?: string | null }

/** A draft is either loose or belongs to one exact immutable Check-in. */
export function pendingPinMatchesSnapshotScope(
  pin: PendingDfmPin,
  scope?: SnapshotDfmScope,
): boolean {
  const partId = typeof pin.rpcInput.p_part_id === 'string'
    ? pin.rpcInput.p_part_id
    : undefined
  const checkinId = typeof pin.rpcInput.p_checkin_id === 'string'
    ? pin.rpcInput.p_checkin_id
    : undefined
  return scope
    ? partId === scope.partId
      && checkinId === scope.checkinId
      && pin.fileVersionId === scope.fileVersionId
    : partId === undefined && checkinId === undefined
}

/** Workspace pending pins for this project and snapshot, excluding review pins. */
export function selectProjectPendingPins(
  allPendingPins: readonly PendingDfmPin[],
  projectId: string | undefined,
  ownerUserId: string | undefined,
  snapshotScope?: SnapshotDfmScope,
): PendingDfmPin[] {
  if (!ownerUserId) return []
  return allPendingPins.filter((p) => (
    p.ownerUserId === ownerUserId
    && p.projectId === projectId
    && !p.rpcInput.p_review_session_id
    && pendingPinMatchesSnapshotScope(p, snapshotScope)
  ))
}

/** Project pending pins scoped to the active pin file version (all when no version). */
export function selectActiveVersionPendingPins(
  projectPendingPins: readonly PendingDfmPin[],
  activePinFileVersionId: string | null | undefined,
): PendingDfmPin[] {
  return projectPendingPins.filter(
    (pin) => !activePinFileVersionId || pin.fileVersionId === activePinFileVersionId,
  )
}
