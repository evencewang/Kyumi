import type {
  ParsedWorkspaceLocation,
  WorkspaceLevel,
  WorkspaceLocation,
  WorkspaceTransitionDirection,
} from '../types'

import {
  parseOccurrencePath,
  serializeOccurrencePath,
} from '@/features/_shared'

const PARTS_LOCATION = { kind: 'parts' } as const satisfies WorkspaceLocation

/** Omits the keys entirely when nothing is selected, so `{kind:'parts'}` stays
 *  the one shape a bare project URL parses to. */
function partsLocation(
  selectedPartId: string | null,
  selectedOccurrence: string | null,
): WorkspaceLocation {
  if (selectedOccurrence) {
    return selectedPartId
      ? { kind: 'parts', selectedPartId, selectedOccurrence }
      : { kind: 'parts', selectedOccurrence }
  }
  return selectedPartId ? { kind: 'parts', selectedPartId } : PARTS_LOCATION
}

/**
 * An occurrence parameter is either a valid current-version encoding or it is
 * not an occurrence at all — a bare Part or Usage ID is never reinterpreted.
 * Malformed values surface as the incomplete-link issue, exactly like any
 * other unusable parameter combination: the value is dropped, the visible
 * notice says the link was incomplete, and nothing guesses.
 */
function occurrenceParam(params: URLSearchParams, key: string): {
  value: string | null
  malformed: boolean
} {
  const raw = identity(params, key)
  if (!raw) return { value: null, malformed: false }
  const parsed = parseOccurrencePath(raw)
  // Re-serializing keeps only the canonical (lowercase) form in play: row
  // keys are canonical, so an accepted-but-uncanonical link would compare
  // unequal to the very row it names.
  return parsed !== null
    ? { value: serializeOccurrencePath(parsed), malformed: false }
    : { value: null, malformed: true }
}

function paramsFrom(search: string | URLSearchParams) {
  if (search instanceof URLSearchParams) return new URLSearchParams(search)
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
}

function identity(params: URLSearchParams, key: string) {
  const value = params.get(key)?.trim()
  return value || null
}

export function parseWorkspaceLocation(
  search: string | URLSearchParams,
): ParsedWorkspaceLocation {
  const params = paramsFrom(search)
  const selectedPartId = identity(params, 'selected')
  const occurrence = occurrenceParam(params, 'occ')
  const origin = occurrenceParam(params, 'origin')
  const partId = identity(params, 'part')
  const nodeId = identity(params, 'node')
  const checkinId = identity(params, 'checkin')
  const fileId = identity(params, 'file')
  const fileVersionId = identity(params, 'version')
  const projectComments = params.get('comments') === 'project'
  const malformedOccurrence = occurrence.malformed || origin.malformed
  // `occ` names a Product Tree selection; beside `part=` it can do nothing.
  // Valid or malformed, the unusable combination is flagged the same way
  // every other one is. Symmetrically, `origin` is Back context for an open
  // Part — with no `part=` there is nothing it can attach to, and dropping
  // it silently would hide that the link arrived truncated.
  const strayOccurrence = occurrence.value !== null && !!partId
  const strayOrigin = origin.value !== null && !partId
  const withOrigin = <L extends { kind: string }>(location: L): L => (
    origin.value ? { ...location, occurrenceOrigin: origin.value } : location
  )

  if (partId) {
    if (!nodeId) {
      return {
        location: withOrigin({ kind: 'part', partId } as const),
        issue: checkinId || fileId || fileVersionId || projectComments
          || malformedOccurrence || strayOccurrence
          ? 'incomplete-link'
          : null,
      }
    }
    if (!checkinId) {
      return {
        location: withOrigin({ kind: 'node', partId, nodeId } as const),
        issue: fileId || fileVersionId || projectComments || malformedOccurrence
          || strayOccurrence
          ? 'incomplete-link'
          : null,
      }
    }
    if (fileId && fileVersionId) {
      return {
        location: withOrigin({
          kind: 'file',
          partId,
          nodeId,
          checkinId,
          fileId,
          fileVersionId,
        } as const),
        issue: projectComments || malformedOccurrence || strayOccurrence
          ? 'incomplete-link'
          : null,
      }
    }
    return {
      location: withOrigin({
        kind: 'snapshot', partId, nodeId, checkinId,
      } as const),
      issue: fileId || fileVersionId || projectComments || malformedOccurrence
        || strayOccurrence
        ? 'incomplete-link'
        : null,
    }
  }

  if (nodeId || checkinId) {
    return {
      location: partsLocation(selectedPartId, occurrence.value),
      issue: 'incomplete-link',
    }
  }
  if (fileId && fileVersionId) {
    return {
      location: { kind: 'project-file', fileId, fileVersionId },
      issue: projectComments || malformedOccurrence || strayOrigin
        ? 'incomplete-link'
        : null,
    }
  }
  if (fileId || fileVersionId) {
    return {
      location: partsLocation(selectedPartId, occurrence.value),
      issue: 'incomplete-link',
    }
  }
  if (projectComments) {
    return {
      location: { kind: 'project-comments' },
      issue: malformedOccurrence || strayOrigin ? 'incomplete-link' : null,
    }
  }
  return {
    location: partsLocation(selectedPartId, occurrence.value),
    issue: malformedOccurrence || strayOrigin ? 'incomplete-link' : null,
  }
}

export function serializeWorkspaceLocation(location: WorkspaceLocation) {
  const params = new URLSearchParams()
  if (location.kind === 'project-comments') {
    params.set('comments', 'project')
    return params
  }
  if (location.kind === 'project-file') {
    params.set('file', location.fileId)
    params.set('version', location.fileVersionId)
    return params
  }
  if (location.kind === 'parts') {
    if (location.selectedPartId) params.set('selected', location.selectedPartId)
    if (location.selectedOccurrence) params.set('occ', location.selectedOccurrence)
    return params
  }

  params.set('part', location.partId)
  if (location.occurrenceOrigin) params.set('origin', location.occurrenceOrigin)
  if (location.kind === 'part') return params
  params.set('node', location.nodeId)
  if (location.kind === 'node') return params
  params.set('checkin', location.checkinId)
  if (location.kind === 'snapshot') return params
  params.set('file', location.fileId)
  params.set('version', location.fileVersionId)
  return params
}

export function workspaceLocationParent(
  location: WorkspaceLocation,
): WorkspaceLocation | null {
  switch (location.kind) {
    case 'parts':
      // A selection is a refinement of the Product Tree, so its parent is
      // the tree with nothing selected — which is what makes a parts-level
      // unavailable state recoverable ("show the Product Tree"). The bare
      // tree itself is the top: no parent.
      return location.selectedPartId || location.selectedOccurrence
        ? PARTS_LOCATION
        : null
    case 'project-file':
    case 'project-comments':
      return PARTS_LOCATION
    // Back from a Part's Versions lands on the Product Tree *pointing at that
    // Part*, not on an unselected one. Going up a level should not also undo
    // the choice that got you here. When Versions was opened from a specific
    // occurrence, THAT exact row is the return target. The Part parameter
    // preserves definition context but never substitutes a different use.
    case 'part':
    case 'node':
    case 'snapshot':
      return location.occurrenceOrigin
        ? {
          kind: 'parts',
          selectedPartId: location.partId,
          selectedOccurrence: location.occurrenceOrigin,
        }
        : { kind: 'parts', selectedPartId: location.partId }
    case 'file':
      return location.occurrenceOrigin
        ? {
          kind: 'node',
          partId: location.partId,
          nodeId: location.nodeId,
          occurrenceOrigin: location.occurrenceOrigin,
        }
        : { kind: 'node', partId: location.partId, nodeId: location.nodeId }
  }
}

export function workspaceLocationLevel(location: WorkspaceLocation): WorkspaceLevel {
  switch (location.kind) {
    case 'parts':
      return 'parts'
    case 'part':
    case 'node':
    case 'snapshot':
      return 'versions'
    case 'file':
    case 'project-file':
      return 'comments'
    case 'project-comments':
      return 'project-comments'
  }
}

export function workspaceLocationDepth(location: WorkspaceLocation) {
  switch (workspaceLocationLevel(location)) {
    case 'parts':
      return 0
    case 'versions':
    case 'project-comments':
      return 1
    case 'comments':
      return location.kind === 'project-file' ? 1 : 2
  }
}

export function workspaceTransitionDirection(
  from: WorkspaceLocation,
  to: WorkspaceLocation,
): WorkspaceTransitionDirection {
  const difference = workspaceLocationDepth(to) - workspaceLocationDepth(from)
  return difference === 0 ? 0 : difference > 0 ? 1 : -1
}

export function workspaceLocationKey(location: WorkspaceLocation) {
  switch (location.kind) {
    case 'parts':
      // Deliberately *not* keyed on the selection. `open()` compares a target's
      // parent key against the current one to decide whether Back can be a
      // history pop, and the Product Tree treats "no selection" and "the root
      // selected" as the same state while the URL does not — so keying on it
      // made the very first drill-in unable to match its own parent, and Back
      // replaced the URL instead of popping. The user pressed Back, landed on a
      // screen identical to the one they left, and had to press it again.
      //
      // One screen, one key. Which row is selected is a refinement of it, the
      // same way a selected node is a refinement of a Part's Versions.
      return 'parts'
    case 'part':
      return `part:${location.partId}`
    case 'node':
      return `node:${location.partId}:${location.nodeId}`
    case 'snapshot':
      return `snapshot:${location.partId}:${location.nodeId}:${location.checkinId}`
    case 'file':
      return `file:${location.partId}:${location.nodeId}:${location.checkinId}:${location.fileId}:${location.fileVersionId}`
    case 'project-file':
      return `project-file:${location.fileId}:${location.fileVersionId}`
    case 'project-comments':
      return 'project-comments'
  }
}
