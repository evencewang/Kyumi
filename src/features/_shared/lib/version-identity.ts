// The user-facing version identity contract (integrate-version-identity): a file save is
// identified by the version-tree node that pins it (e.g. "Rev B", "Rib stiffening") — never by
// the internal save counter Vn. Saves no node pins fall back to a neutral save identity built
// from the change summary and date. Framework-free; every surface renders through this module
// so identity can never drift between surfaces.
import { format } from 'date-fns'

type VersionIdentityNodeType = 'revision' | 'branch' | 'iteration'
type VersionIdentityNodeStatus =
  | 'in_work'
  | 'in_review'
  | 'released'
  | 'merged'
  | 'abandoned'
  | 'obsolete'
  | 'deleted'

export type VersionNodeIdentity = {
  nodeId: string
  label: string
  nodeType: VersionIdentityNodeType
  nodeStatus: VersionIdentityNodeStatus
}

/** file_version_id → preferred pinning node, as returned by get_version_display_map. */
export type VersionDisplayMap = ReadonlyMap<string, VersionNodeIdentity>

export interface SaveIdentitySource {
  change_summary?: string | null
  created_at: string
}

export type VersionDisplay =
  | { kind: 'node'; label: string; node: VersionNodeIdentity }
  | { kind: 'save'; label: string }

/**
 * Neutral identity for a save no node pins: "{change summary} · Jul 8", falling back to "Change"
 * when the summary is blank. `withTime` appends the clock time for pickers that must
 * distinguish same-day saves.
 */
export function formatSaveIdentity(save: SaveIdentitySource, options?: { withTime?: boolean }): string {
  const summary = save.change_summary?.trim() || 'Change'
  const date = new Date(save.created_at)
  const when = options?.withTime ? format(date, 'MMM d, h:mm a') : format(date, 'MMM d')
  return `${summary} · ${when}`
}

/**
 * Display identity for a file version: the pinning node's label when the display map has one,
 * else the save identity (when the save row is at hand), else a bare "Change" marker. The map is
 * resolved server-side with deterministic preference, so two surfaces can never disagree.
 */
export function resolveVersionDisplay(
  fileVersionId: string,
  map: VersionDisplayMap | undefined,
  save?: SaveIdentitySource,
  options?: { withTime?: boolean },
): VersionDisplay {
  const node = map?.get(fileVersionId)
  if (node) return { kind: 'node', label: node.label, node }
  return { kind: 'save', label: save ? formatSaveIdentity(save, options) : 'Change' }
}
