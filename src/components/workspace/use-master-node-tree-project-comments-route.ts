import { useCallback } from 'react'

import {
  getProjectPermissionReason,
  useProjectPermissionContext,
} from '@/features/_shared'
import {
  classifyMasterNodeTreeWorkspaceDestination,
  type MasterNodeTreeWorkspaceLocationLike,
} from '@/features/master-node-tree'
import type {
  PendingWorkspaceCommentTarget,
  WorkspaceLocation,
} from '@/features/workspace-navigation'

interface ProjectCommentsNavigationPort {
  location: WorkspaceLocation
  back: (options?: { skipConfirmation?: boolean }) => Promise<boolean>
  memory: {
    pendingCommentTarget: () => PendingWorkspaceCommentTarget | null
    rememberPendingCommentTarget: (target: PendingWorkspaceCommentTarget | null) => void
  }
}

export function useMasterNodeTreeProjectCommentsRoute({
  navigation,
}: {
  navigation: ProjectCommentsNavigationPort
}) {
  const projectPermissions = useProjectPermissionContext()
  const destination = classifyMasterNodeTreeWorkspaceDestination(
    navigation.location as MasterNodeTreeWorkspaceLocationLike,
  )
  const active = destination.kind === 'project-comments'
  const pendingTarget = active ? navigation.memory.pendingCommentTarget() : null
  const canWrite = projectPermissions.can('threads.write')
  const canComment = projectPermissions.can('threads.comment') || canWrite
  const back = useCallback(() => {
    if (!active) return
    void navigation.back({ skipConfirmation: true })
  }, [active, navigation])
  const focusId = pendingTarget?.fileVersionId === null
    && !pendingTarget.snapshotScope
    ? pendingTarget.focusId
    : undefined
  const consumeFocus = useCallback((visibleFocusId: string) => {
    const current = navigation.memory.pendingCommentTarget()
    if (!active
      || current?.focusId !== visibleFocusId
      || current.fileVersionId !== null
      || current.snapshotScope) return
    navigation.memory.rememberPendingCommentTarget(null)
  }, [active, navigation.memory])

  return {
    active,
    back,
    consumeFocus,
    focusId,
    commentAccess: canComment
      ? { allowed: true, reason: null }
      : { allowed: false, reason: getProjectPermissionReason('threads.comment') },
    writeAccess: canWrite
      ? { allowed: true, reason: null }
      : {
          allowed: false,
          reason: getProjectPermissionReason('threads.write'),
        },
  }
}
