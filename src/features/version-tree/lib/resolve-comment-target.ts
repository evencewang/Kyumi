import type {
  FileVersionPartContext,
  FileVersionPartContexts,
} from '../file-version-context-runtime-client'

export interface PreferredSnapshotContext {
  partId: string
  nodeId: string
  checkinId: string
}

export interface CommentSnapshotScope {
  partId: string
  checkinId: string
}

export type FileVersionCommentDestination =
  | { kind: 'project-comments' }
  | { kind: 'project-file'; fileId: string; fileVersionId: string }
  | {
      kind: 'file'
      partId: string
      nodeId: string
      checkinId: string
      fileId: string
      fileVersionId: string
    }

export interface FileVersionCommentChoice {
  kind: 'choose'
  fileId: string
  fileVersionId: string
  contexts: FileVersionPartContext[]
}

export type FileVersionCommentResolution =
  | FileVersionCommentDestination
  | FileVersionCommentChoice

export function fileVersionContextDestination(
  projection: Pick<FileVersionPartContexts, 'fileId' | 'fileVersionId'>,
  context: FileVersionPartContext,
): FileVersionCommentDestination {
  return {
    kind: 'file',
    partId: context.partId,
    nodeId: context.nodeId,
    checkinId: context.checkinId,
    fileId: projection.fileId,
    fileVersionId: projection.fileVersionId,
  }
}

function matchesPreferredContext(
  context: FileVersionPartContext,
  preferred: PreferredSnapshotContext,
): boolean {
  return context.partId === preferred.partId
    && context.nodeId === preferred.nodeId
    && context.checkinId === preferred.checkinId
}

export function resolveFileVersionCommentTarget(
  projection: FileVersionPartContexts,
  preferred?: PreferredSnapshotContext,
  sourceScope?: CommentSnapshotScope | null,
): FileVersionCommentResolution {
  const contexts = sourceScope
    ? projection.contexts.filter((context) => (
        context.partId === sourceScope.partId
        && context.checkinId === sourceScope.checkinId
      ))
    : projection.contexts

  if (contexts.length === 0) {
    return {
      kind: 'project-file',
      fileId: projection.fileId,
      fileVersionId: projection.fileVersionId,
    }
  }

  const preferredContext = preferred
    ? contexts.find((context) => matchesPreferredContext(context, preferred))
    : undefined
  if (preferredContext) return fileVersionContextDestination(projection, preferredContext)

  if (contexts.length === 1) {
    return fileVersionContextDestination(projection, contexts[0])
  }

  return {
    kind: 'choose',
    fileId: projection.fileId,
    fileVersionId: projection.fileVersionId,
    contexts,
  }
}
