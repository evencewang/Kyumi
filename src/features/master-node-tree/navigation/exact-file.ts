import type { MasterNodeTreeSnapshotTarget } from '../snapshot-collaboration/types'
import {
  masterNodeTreeNoModelTarget,
  masterNodeTreeTargetHasNoModel,
} from '../snapshot-collaboration/lib/no-model'
import type { MasterNodeTreeCheckinFile, MasterNodeTreePartAggregate } from '../side-card/types'
import type {
  MasterNodeTreeExactFileDestination,
  MasterNodeTreeExactFileParent,
  MasterNodeTreeExactFileResolution,
  MasterNodeTreeNodeSnapshot,
  ResolveMasterNodeTreeExactFileDestinationInput,
} from './types'

const FILE_UNAVAILABLE_REASON = (
  'This File Version is no longer available in this saved revision.'
)
const PART_UNAVAILABLE_REASON = 'This Part is no longer available.'
const SNAPSHOT_MISMATCH_REASON = 'This saved revision is no longer available for this Node.'
const HISTORICAL_WRITE_REASON = 'Historical revisions are read only.'
const WORKING_COPY_WRITE_REASON = (
  'Comments are unavailable until this Change has a saved revision.'
)
const DEFAULT_WRITE_REASON = 'You do not have permission to add issues.'

function origin(
  destination: MasterNodeTreeExactFileDestination,
): { occurrenceOrigin?: string } {
  const occurrenceOrigin = destination.context.selection.occurrencePath
  return occurrenceOrigin ? { occurrenceOrigin } : {}
}

function nodeParent(
  destination: MasterNodeTreeExactFileDestination,
): Extract<MasterNodeTreeExactFileParent, { kind: 'node' }> {
  return {
    kind: 'node',
    partId: destination.context.selection.partId,
    nodeId: destination.context.revision.nodeId,
    ...origin(destination),
  }
}

function snapshotParent(
  destination: MasterNodeTreeExactFileDestination,
): Extract<MasterNodeTreeExactFileParent, { kind: 'snapshot' }> {
  return {
    kind: 'snapshot',
    partId: destination.context.selection.partId,
    nodeId: destination.context.revision.nodeId,
    checkinId: destination.context.revision.checkinId,
    ...origin(destination),
    region: 'files',
  }
}

function revisionWriteAccess(
  snapshot: Extract<MasterNodeTreeNodeSnapshot, { status: 'ready' }>,
  isCurrent: boolean,
  requested: MasterNodeTreeSnapshotTarget['writeAccess'],
): MasterNodeTreeSnapshotTarget['writeAccess'] {
  if (snapshot.source === 'working-copy-base') {
    return { allowed: false, reason: WORKING_COPY_WRITE_REASON }
  }
  if (!isCurrent) return { allowed: false, reason: HISTORICAL_WRITE_REASON }
  if (!requested.allowed) {
    return {
      allowed: false,
      reason: requested.reason ?? DEFAULT_WRITE_REASON,
    }
  }
  return { allowed: true, reason: null }
}

export function resolveMasterNodeTreeExactFileDestination<
  TPart extends MasterNodeTreePartAggregate,
>(
  input: ResolveMasterNodeTreeExactFileDestinationInput<TPart>,
): MasterNodeTreeExactFileResolution {
  if (input.partRead.status === 'pending') return { status: 'pending' }
  if (input.partRead.status === 'error') {
    return { status: 'error', reason: 'This Part could not be loaded. Try again.' }
  }

  const part = input.partRead.part
  if (!part || part.id !== input.destination.context.selection.partId) {
    return {
      status: 'unavailable',
      reason: PART_UNAVAILABLE_REASON,
      parent: { kind: 'parts' },
    }
  }

  const { nodeId, checkinId } = input.destination.context.revision
  const snapshot = input.resolveNodeSnapshot(part, nodeId, checkinId)
  if (snapshot.status === 'unavailable') {
    return {
      status: 'unavailable',
      reason: snapshot.reason,
      parent: nodeParent(input.destination),
    }
  }
  if (snapshot.node.id !== nodeId || snapshot.checkin.id !== checkinId) {
    return {
      status: 'unavailable',
      reason: SNAPSHOT_MISMATCH_REASON,
      parent: nodeParent(input.destination),
    }
  }

  const files = snapshot.checkin.files.filter((file) => (
    file.fileId === input.destination.fileId
    && file.fileVersionId === input.destination.fileVersionId
  ))
  const exactFile = files.length === 1 ? files[0]! : null
  if (!exactFile || exactFile.fileDeletedAt !== null) {
    return {
      status: 'unavailable',
      reason: FILE_UNAVAILABLE_REASON,
      parent: snapshotParent(input.destination),
    }
  }

  const isCurrent = snapshot.node.kind === 'release'
    && snapshot.node.id === part.currentReleaseId
    && snapshot.node.promotedCheckinId === snapshot.checkin.id
  return {
    status: 'ready',
    target: {
      partId: part.id,
      nodeId: snapshot.node.id,
      revisionNumber: snapshot.node.revisionNumber,
      checkinId: snapshot.checkin.id,
      fileId: exactFile.fileId,
      fileVersionId: exactFile.fileVersionId,
      fileName: exactFile.fileName,
      fileType: exactFile.fileType,
      versionNumber: exactFile.versionNumber,
      mimeType: exactFile.mimeType,
      contentHash: exactFile.contentHash,
      createdAt: exactFile.createdAt,
      fileDeletedAt: exactFile.fileDeletedAt,
      writeAccess: revisionWriteAccess(snapshot, isCurrent, input.writeAccess),
      mode: exactFile.role === 'model' ? '3d' : '2d',
    },
    parent: snapshotParent(input.destination),
  }
}

/**
 * The same revision's other view (R326): the drawing beside its model, or
 * the model beside its drawing, from the files the revision holds. A drawing
 * with no model beside it has the no-model 3D view as its other (PK24 A,
 * 49 13A), and that view has the drawing. Null when it holds only a model;
 * the viewer's head then keeps its single label.
 */
export function masterNodeTreeViewerAlternate(
  target: MasterNodeTreeSnapshotTarget,
  files: readonly MasterNodeTreeCheckinFile[],
): MasterNodeTreeSnapshotTarget | null {
  const role = target.mode === '3d' ? 'drawing' : 'model'
  const file = files.find((candidate) => candidate.role === role && candidate.fileDeletedAt === null)
  if (!file) {
    return target.mode === '2d' && target.fileType !== 'cad' ? masterNodeTreeNoModelTarget(target) : null
  }
  if (masterNodeTreeTargetHasNoModel(target) && file.fileVersionId === target.fileVersionId) {
    return { ...target, mode: '2d' }
  }
  // The revision's own file, built from the file itself: a target that is a
  // draft's own must not lend it `draftOwn`, which would send the revision's
  // file down the project-file reading (review, code 13).
  return {
    partId: target.partId,
    nodeId: target.nodeId,
    revisionNumber: target.revisionNumber,
    ...(target.draftId ? { draftId: target.draftId } : {}),
    checkinId: target.checkinId,
    writeAccess: target.writeAccess,
    fileId: file.fileId,
    fileVersionId: file.fileVersionId,
    fileName: file.fileName,
    fileType: file.fileType,
    versionNumber: file.versionNumber,
    mimeType: file.mimeType,
    contentHash: file.contentHash,
    createdAt: file.createdAt,
    fileDeletedAt: file.fileDeletedAt,
    mode: role === 'model' ? '3d' : '2d',
  }
}

/**
 * Where an older revision's model is (the revision trip, card 5.11b; 39 P4A, 28.7A): the exact file a pin's file
 * version names, found in the Part's own history (no read of its own). The revision's release node with that number
 * is looked at first, its promoted Check-in before the others; then any node that holds the file version. Null when
 * the Part no longer names it (the file deleted, or a history the read does not hold), so "Open rev N" cannot go.
 */
export function masterNodeTreeRevisionFileLocation(
  part: MasterNodeTreePartAggregate,
  input: { fileVersionId: string; revisionNumber: number },
): { kind: 'file'; partId: string; nodeId: string; checkinId: string; fileId: string; fileVersionId: string } | null {
  const nodes = [
    ...part.nodes.filter((node) => node.kind === 'release' && node.revisionNumber === input.revisionNumber),
    ...part.nodes.filter((node) => !(node.kind === 'release' && node.revisionNumber === input.revisionNumber)),
  ]
  for (const node of nodes) {
    const checkins = [
      ...node.checkins.filter((checkin) => checkin.id === node.promotedCheckinId),
      ...node.checkins.filter((checkin) => checkin.id !== node.promotedCheckinId),
    ]
    for (const checkin of checkins) {
      const file = checkin.files.find((candidate) => candidate.fileVersionId === input.fileVersionId
        && candidate.role === 'model' && candidate.fileDeletedAt === null)
      if (file) {
        return {
          kind: 'file', partId: part.id, nodeId: node.id, checkinId: checkin.id,
          fileId: file.fileId, fileVersionId: file.fileVersionId,
        }
      }
    }
  }
  return null
}
