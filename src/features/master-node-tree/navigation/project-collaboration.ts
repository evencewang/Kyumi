import { viewableFileType } from '@/features/_shared'
import type { FileRecord, FileVersion } from '@/types'

import type {
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeViewerMode,
} from '../snapshot-collaboration/types'
import type { MasterNodeTreeWorkspaceDestination } from './types'

const PROJECT_FILE_UNAVAILABLE_REASON = (
  'This file version is no longer available. Existing comments remain readable.'
)

/** A file of a type no viewer renders (R334): the door says so, once. */
const PROJECT_FILE_NO_PREVIEW_REASON = (
  'This file has no preview. Download it to open it.'
)

export type MasterNodeTreeProjectFileDestination = Extract<
  MasterNodeTreeWorkspaceDestination,
  { kind: 'project-file' }
>

export interface MasterNodeTreeProjectFileTarget {
  file: FileRecord
  version: FileVersion
  mode: MasterNodeTreeViewerMode
  writeAccess: MasterNodeTreeSnapshotTarget['writeAccess']
}

export interface ResolveMasterNodeTreeProjectFileDestinationInput {
  destination: MasterNodeTreeProjectFileDestination
  filesRead: {
    status: 'pending' | 'success' | 'error'
    files: readonly FileRecord[]
  }
  writeAccess: MasterNodeTreeSnapshotTarget['writeAccess']
}

export type MasterNodeTreeProjectFileResolution =
  | { status: 'pending' }
  | { status: 'error'; reason: string }
  | {
      status: 'ready'
      target: MasterNodeTreeProjectFileTarget
      parent: { kind: 'parts' }
    }
  | {
      status: 'unavailable'
      reason: string
      commentsReadable: true
      parent: { kind: 'parts' }
    }
  /**
   * The file is there and readable; no viewer renders its type (R334). Not an
   * error: nothing failed and a second try would do the same.
   */
  | {
      status: 'no-preview'
      reason: string
      commentsReadable: true
      parent: { kind: 'parts' }
    }

function unavailableProjectFile(): Extract<
  MasterNodeTreeProjectFileResolution,
  { status: 'unavailable' }
> {
  return {
    status: 'unavailable',
    reason: PROJECT_FILE_UNAVAILABLE_REASON,
    commentsReadable: true,
    parent: { kind: 'parts' },
  }
}

export function resolveMasterNodeTreeProjectFileDestination(
  input: ResolveMasterNodeTreeProjectFileDestinationInput,
): MasterNodeTreeProjectFileResolution {
  if (input.filesRead.status === 'pending') return { status: 'pending' }
  if (input.filesRead.status === 'error') {
    return { status: 'error', reason: 'Project files could not be loaded. Try again.' }
  }

  const file = input.filesRead.files.find(
    (candidate) => candidate.id === input.destination.fileId,
  )
  const version = file?.versions?.find((candidate) => (
    candidate.id === input.destination.fileVersionId
    && candidate.file_id === input.destination.fileId
  ))
  if (!file || !version) return unavailableProjectFile()
  // An `other` file has no 2D and no 3D: the door says so rather than opening
  // an empty frame on it (R334).
  if (viewableFileType(file.file_type) === null) {
    return {
      status: 'no-preview',
      reason: PROJECT_FILE_NO_PREVIEW_REASON,
      commentsReadable: true,
      parent: { kind: 'parts' },
    }
  }

  return {
    status: 'ready',
    target: {
      file,
      version,
      mode: file.file_type === 'cad' ? '3d' : '2d',
      writeAccess: input.writeAccess,
    },
    parent: { kind: 'parts' },
  }
}
