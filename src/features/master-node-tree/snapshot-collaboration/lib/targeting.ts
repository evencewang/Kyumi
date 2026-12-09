import type { MasterNodeTreeCheckinFile } from '../../side-card/types'
import type {
  CreateMasterNodeTreeSnapshotActionsInput,
  MasterNodeTreeSnapshotActions,
  MasterNodeTreeSnapshotTarget,
  MasterNodeTreeTargetedAction,
  MasterNodeTreeIssueAction,
  MasterNodeTreeViewerMode,
} from '../types'
import { masterNodeTreeNoModelTarget } from './no-model'

export const NO_FILES_THREAD_REASON = 'This revision has no file-backed snapshot for issues.'
const CHOOSE_FILE_REASON = 'Choose a file from this revision before starting an issue.'

function modeFor(file: MasterNodeTreeCheckinFile): MasterNodeTreeViewerMode {
  return file.role === 'model' ? '3d' : '2d'
}

function targetFor(
  input: CreateMasterNodeTreeSnapshotActionsInput,
  file: MasterNodeTreeCheckinFile | null,
): MasterNodeTreeSnapshotTarget | null {
  if (!file || input.snapshot.checkinId === null) return null
  return {
    partId: input.partId,
    nodeId: input.snapshot.nodeId,
    revisionNumber: input.snapshot.revisionNumber,
    ...(input.snapshot.draftId ? { draftId: input.snapshot.draftId } : {}),
    checkinId: input.snapshot.checkinId,
    fileId: file.fileId,
    fileVersionId: file.fileVersionId,
    fileName: file.fileName,
    fileType: file.fileType,
    versionNumber: file.versionNumber,
    mimeType: file.mimeType,
    contentHash: file.contentHash,
    createdAt: file.createdAt,
    fileDeletedAt: file.fileDeletedAt,
    writeAccess: input.canWriteIssues
      ? { allowed: true, reason: null }
      : {
          allowed: false,
          reason: input.writeDisabledReason
            ?? 'You do not have permission to add issues.',
        },
    mode: modeFor(file),
  }
}

function noModelTarget(target: MasterNodeTreeSnapshotTarget | null): MasterNodeTreeSnapshotTarget | null {
  return target ? masterNodeTreeNoModelTarget(target) : null
}

function targeted(
  target: MasterNodeTreeSnapshotTarget | null,
  reason: string,
): MasterNodeTreeTargetedAction {
  return target
    ? { enabled: true, reason: null, target }
    : { enabled: false, reason, target: null }
}

function issueAction(
  input: CreateMasterNodeTreeSnapshotActionsInput,
  file: MasterNodeTreeCheckinFile | null,
): MasterNodeTreeIssueAction {
  if (!input.canWriteIssues) {
    return {
      enabled: false,
      reason: input.writeDisabledReason ?? 'You do not have permission to add issues.',
      target: null,
    }
  }
  return {
    enabled: true,
    reason: null,
    target: {
      partId: input.partId,
      nodeId: input.snapshot.nodeId,
      checkinId: input.snapshot.checkinId,
      fileId: file?.fileId ?? null,
      fileVersionId: file?.fileVersionId ?? null,
    },
  }
}

export function createMasterNodeTreeSnapshotActions(
  input: CreateMasterNodeTreeSnapshotActionsInput,
): MasterNodeTreeSnapshotActions {
  const files = input.files.filter((file) => file.fileDeletedAt === null)
  const explicitFile = input.explicitFileVersionId
    ? files.find((file) => file.fileVersionId === input.explicitFileVersionId) ?? null
    : null
  const drawing = files.find((file) => file.role === 'drawing') ?? null
  const model = files.find((file) => file.role === 'model') ?? null
  const lastModeFile = input.lastViewerMode === '2d' ? drawing : model
  const genericFile = lastModeFile ?? model ?? drawing
  const hasFiles = files.length > 0
  const writeReason = !hasFiles
    ? NO_FILES_THREAD_REASON
    : !input.canWriteIssues
      ? input.writeDisabledReason ?? 'You do not have permission to add issues.'
      : CHOOSE_FILE_REASON
  const writeTarget = input.canWriteIssues ? targetFor(input, explicitFile) : null
  const writeAction = targeted(writeTarget, writeReason)

  return {
    compose: issueAction(input, explicitFile),
    pin: writeAction,
    annotation: writeAction,
    markup: writeAction,
    view2d: targeted(targetFor(input, drawing), 'This revision has no 2D drawing.'),
    // A revision with a drawing and no model still offers 3D: the no-model state on the drawing (PK24 A, 49 13A).
    view3d: model
      ? targeted(targetFor(input, model), 'This revision has no 3D model.')
      : targeted(noModelTarget(targetFor(input, drawing)), 'This revision has no 3D model.'),
    open: targeted(targetFor(input, genericFile), 'This revision has no supported viewer file.'),
  }
}
