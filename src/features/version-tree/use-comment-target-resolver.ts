import { useCallback, useEffect, useState } from 'react'

import {
  fetchFileVersionPartContexts,
  type FileVersionPartContext,
} from './file-version-context-runtime-client'
import {
  fileVersionContextDestination,
  resolveFileVersionCommentTarget,
  type CommentSnapshotScope,
  type FileVersionCommentDestination,
  type PreferredSnapshotContext,
} from './lib/resolve-comment-target'

export interface CommentTargetRequest {
  fileVersionId: string | null
  focusId?: string
  preferredContext?: PreferredSnapshotContext
  /** `null` means the thread is unscoped; File-Version threads still resolve in accessible snapshots. */
  snapshotScope?: CommentSnapshotScope | null
}

export interface PendingCommentContextChoice {
  fileId: string
  fileVersionId: string
  contexts: FileVersionPartContext[]
  target: CommentTargetRequest
}

interface UseCommentTargetResolverOptions {
  projectId: string | undefined
  onResolve: (
    destination: FileVersionCommentDestination,
    target: CommentTargetRequest,
  ) => boolean | Promise<boolean>
  onPendingTargetChange?: (target: CommentTargetRequest | null) => void
  onError?: (error: Error) => void
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error('Could not find that comment.')
}

export function useCommentTargetResolver({
  projectId,
  onResolve,
  onPendingTargetChange,
  onError,
}: UseCommentTargetResolverOptions) {
  const [pendingChoice, setPendingChoice] = useState<PendingCommentContextChoice | null>(null)
  const [isResolving, setIsResolving] = useState(false)

  const clearPendingChoice = useCallback(() => {
    setPendingChoice(null)
    onPendingTargetChange?.(null)
  }, [onPendingTargetChange])

  useEffect(() => {
    clearPendingChoice()
  }, [clearPendingChoice, projectId])

  const resolve = useCallback(async (target: CommentTargetRequest): Promise<boolean> => {
    if (target.fileVersionId === null) {
      return onResolve({ kind: 'project-comments' }, target)
    }
    if (!projectId) {
      onError?.(new Error('Open a project before inspecting this comment.'))
      return false
    }

    setIsResolving(true)
    try {
      const projection = await fetchFileVersionPartContexts({
        projectId,
        fileVersionId: target.fileVersionId,
      })
      const resolution = resolveFileVersionCommentTarget(
        projection,
        target.preferredContext,
        target.snapshotScope,
      )
      if (resolution.kind !== 'choose') return await onResolve(resolution, target)

      setPendingChoice({
        fileId: resolution.fileId,
        fileVersionId: resolution.fileVersionId,
        contexts: resolution.contexts,
        target,
      })
      onPendingTargetChange?.(target)
      return true
    } catch (error) {
      onError?.(asError(error))
      return false
    } finally {
      setIsResolving(false)
    }
  }, [onError, onPendingTargetChange, onResolve, projectId])

  const choose = useCallback(async (context: FileVersionPartContext): Promise<boolean> => {
    if (!pendingChoice) return false
    setIsResolving(true)
    try {
      const opened = await onResolve(fileVersionContextDestination(pendingChoice, context), pendingChoice.target)
      if (opened) clearPendingChoice()
      return opened
    } catch (error) {
      onError?.(asError(error))
      return false
    } finally {
      setIsResolving(false)
    }
  }, [clearPendingChoice, onError, onResolve, pendingChoice])

  return {
    resolve,
    choose,
    dismissChoice: clearPendingChoice,
    pendingChoice,
    isResolving,
  }
}
