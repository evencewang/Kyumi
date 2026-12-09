import {
  isArchivedLineageNode,
  lineageOrder,
} from '@/features/_shared'

import type { MasterNodeTreeCheckinFile } from '../side-card'
import type { MasterNodeTreePartAggregate } from '../side-card'
import type {
  MasterNodeTreeComparisonCandidate,
  MasterNodeTreeComparisonResolution,
  MasterNodeTreeComparisonRevision,
  MasterNodeTreeComparisonSelection,
  MasterNodeTreeComparisonSelectionResult,
} from './types'

export function projectMasterNodeTreeComparisonCandidates(
  part: MasterNodeTreePartAggregate,
): MasterNodeTreeComparisonCandidate[] {
  const checkins = new Map(part.nodes.flatMap((node) => (
    node.checkins.map((checkin) => [checkin.id, checkin] as const)
  )))

  return lineageOrder(part.nodes).flatMap((node) => {
    if (node.kind !== 'release') return []
    const promotedCheckinId = node.promotedCheckinId
    const checkin = promotedCheckinId ? checkins.get(promotedCheckinId) : null
    if (!checkin) return []
    return [{
      label: node.label ?? (
        node.revisionNumber === null ? 'Release' : `Revision ${node.revisionNumber}`
      ),
      state: node.state,
      archived: isArchivedLineageNode(node)
        || node.state === 'obsolete'
        || node.state === 'deleted',
      isCurrent: node.id === part.currentReleaseId,
      revision: {
        partId: part.id,
        nodeId: node.id,
        checkinId: checkin.id,
        files: checkin.files,
      },
    }]
  })
}

function sameRevision(
  left: MasterNodeTreeComparisonRevision,
  right: MasterNodeTreeComparisonRevision,
) {
  return left.partId === right.partId
    && left.nodeId === right.nodeId
    && left.checkinId === right.checkinId
}

export function emptyMasterNodeTreeComparisonSelection(): MasterNodeTreeComparisonSelection {
  return { partId: null, revisions: [] }
}

export function toggleMasterNodeTreeComparisonSelection(
  current: MasterNodeTreeComparisonSelection,
  candidate: MasterNodeTreeComparisonRevision,
): MasterNodeTreeComparisonSelectionResult {
  if (current.partId !== null && current.partId !== candidate.partId) {
    return {
      selection: { partId: candidate.partId, revisions: [candidate] },
      notice: null,
    }
  }

  const selectedIndex = current.revisions.findIndex((revision) => (
    sameRevision(revision, candidate)
  ))
  if (selectedIndex >= 0) {
    const revisions = current.revisions.filter((_, index) => index !== selectedIndex)
    return {
      selection: {
        partId: revisions.length > 0 ? candidate.partId : null,
        revisions,
      },
      notice: null,
    }
  }

  if (current.revisions.length >= 2) {
    return {
      selection: current,
      notice: 'Compare already has two revisions selected.',
    }
  }

  return {
    selection: {
      partId: candidate.partId,
      revisions: [...current.revisions, candidate],
    },
    notice: null,
  }
}

function isComparableDrawing(file: MasterNodeTreeCheckinFile) {
  return file.fileDeletedAt === null
    && file.role === 'drawing'
    && file.fileType !== 'cad'
}

function isComparableModel(file: MasterNodeTreeCheckinFile) {
  return file.fileDeletedAt === null
    && file.role === 'model'
    && file.fileType === 'cad'
}

function comparisonOrder(
  left: MasterNodeTreeCheckinFile,
  right: MasterNodeTreeCheckinFile,
) {
  return left.versionNumber - right.versionNumber
    || left.createdAt.localeCompare(right.createdAt)
    || left.fileVersionId.localeCompare(right.fileVersionId)
}

export function resolveMasterNodeTreeComparisonPair(
  first: MasterNodeTreeComparisonRevision,
  second: MasterNodeTreeComparisonRevision,
  selectedFileId: string | null,
): MasterNodeTreeComparisonResolution {
  if (first.partId !== second.partId) {
    return { status: 'unavailable', reason: 'Compare revisions from the same Part.' }
  }
  if (sameRevision(first, second)) {
    return { status: 'unavailable', reason: 'Choose two different saved revisions.' }
  }

  const firstByFileId = new Map(
    first.files
      .filter(isComparableDrawing)
      .map((file) => [file.fileId, file] as const),
  )
  const common = second.files
    .filter(isComparableDrawing)
    .flatMap((file) => {
      const firstFile = firstByFileId.get(file.fileId)
      return firstFile ? [{ fileId: file.fileId, firstFile, secondFile: file }] : []
    })
    .sort((left, right) => (
      left.secondFile.fileName.localeCompare(right.secondFile.fileName)
      || left.fileId.localeCompare(right.fileId)
    ))

  if (common.length === 0) {
    const firstModelIds = new Set(
      first.files.filter(isComparableModel).map((file) => file.fileId),
    )
    const anyDrawing = first.files.some(isComparableDrawing)
      || second.files.some(isComparableDrawing)
    if (!anyDrawing && second.files.some((file) => (
      isComparableModel(file) && firstModelIds.has(file.fileId)
    ))) {
      return {
        status: 'unavailable',
        reason: '3D comparison is not available yet.',
      }
    }
    return {
      status: 'unavailable',
      reason: 'These revisions do not share a comparable 2D drawing.',
    }
  }

  const selected = common.length === 1
    ? common[0]
    : common.find((candidate) => candidate.fileId === selectedFileId)
  if (!selected) {
    return {
      status: 'needs-file-selection',
      reason: 'Choose which shared drawing to compare.',
      options: common.map(({ fileId, secondFile }) => ({
        fileId,
        fileName: secondFile.fileName,
      })),
    }
  }

  if (selected.firstFile.fileVersionId === selected.secondFile.fileVersionId) {
    return {
      status: 'unavailable',
      reason: 'These revisions use the same saved drawing version.',
    }
  }

  const firstIsOlder = comparisonOrder(selected.firstFile, selected.secondFile) <= 0
  return {
    status: 'ready',
    fileId: selected.fileId,
    fileName: firstIsOlder
      ? selected.secondFile.fileName
      : selected.firstFile.fileName,
    oldRevision: firstIsOlder ? first : second,
    newRevision: firstIsOlder ? second : first,
    oldFile: firstIsOlder ? selected.firstFile : selected.secondFile,
    newFile: firstIsOlder ? selected.secondFile : selected.firstFile,
  }
}
