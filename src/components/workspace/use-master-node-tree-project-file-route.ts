import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import {
  getProjectPermissionReason,
  useProjectPermissionContext,
} from '@/features/_shared'
import {
  classifyMasterNodeTreeWorkspaceDestination,
  resolveMasterNodeTreeProjectFileDestination,
  type MasterNodeTreeProjectFileRouteOpen,
  type MasterNodeTreeProjectFileResolution,
  type MasterNodeTreeViewerOrigin,
  type MasterNodeTreeWorkspaceLocationLike,
} from '@/features/master-node-tree'
import type {
  PendingWorkspaceCommentTarget,
  WorkspaceLocation,
} from '@/features/workspace-navigation'
import { useFiles } from '@/hooks/use-files'

interface ProjectFileNavigationPort {
  location: WorkspaceLocation
  back: (options?: { skipConfirmation?: boolean }) => Promise<boolean>
  open: (location: WorkspaceLocation, options?: {
    replace?: boolean
    skipConfirmation?: boolean
  }) => Promise<boolean>
  memory: {
    pendingCommentTarget: () => PendingWorkspaceCommentTarget | null
    rememberPendingCommentTarget: (target: PendingWorkspaceCommentTarget | null) => void
  }
}

export function useMasterNodeTreeProjectFileRoute({
  navigation,
  projectId,
}: {
  navigation: ProjectFileNavigationPort
  projectId: string | undefined
}) {
  const navigate = useNavigate()
  const filesRead = useFiles(projectId)
  const projectPermissions = useProjectPermissionContext()
  const [witness, setWitness] = useState<MasterNodeTreeProjectFileRouteOpen | null>(null)
  const [returnOrigin, setReturnOrigin] = useState<MasterNodeTreeViewerOrigin | null>(null)
  const pendingReturnOrigin = useRef<MasterNodeTreeViewerOrigin | null>(null)
  const activeProjectFile = useRef<Extract<WorkspaceLocation, {
    kind: 'project-file'
  }> | null>(null)
  const destination = classifyMasterNodeTreeWorkspaceDestination(
    navigation.location as MasterNodeTreeWorkspaceLocationLike,
  )
  const active = destination.kind === 'project-file'
  const wasActive = useRef(active)
  const pendingTarget = active ? navigation.memory.pendingCommentTarget() : null
  const focusId = destination.kind === 'project-file'
    && pendingTarget?.fileVersionId === destination.fileVersionId
    && !pendingTarget.snapshotScope
    ? pendingTarget.focusId
    : undefined
  const canCreateThreads = projectPermissions.can('threads.write')
  const resolution = useMemo<MasterNodeTreeProjectFileResolution | null>(() => {
    if (destination.kind !== 'project-file') return null
    return resolveMasterNodeTreeProjectFileDestination({
      destination,
      filesRead: {
        status: filesRead.status,
        files: filesRead.data ?? [],
      },
      writeAccess: canCreateThreads
        ? { allowed: true, reason: null }
        : {
            allowed: false,
            reason: getProjectPermissionReason('threads.write'),
          },
    })
  }, [canCreateThreads, destination, filesRead.data, filesRead.status])

  useEffect(() => {
    const routeWasActive = wasActive.current
    if (active && navigation.location.kind === 'project-file') {
      activeProjectFile.current = navigation.location
    } else if (routeWasActive && !active) {
      const previous = activeProjectFile.current
      const witnessedOrigin = previous
        && witness?.fileId === previous.fileId
        && witness.fileVersionId === previous.fileVersionId
        ? witness.origin
        : null
      const nextReturnOrigin = pendingReturnOrigin.current ?? witnessedOrigin
      queueMicrotask(() => setReturnOrigin(nextReturnOrigin))
      pendingReturnOrigin.current = null
    }
    wasActive.current = active
  }, [active, navigation.location, witness])

  const open = useCallback(async (input: MasterNodeTreeProjectFileRouteOpen) => {
    pendingReturnOrigin.current = null
    setReturnOrigin(null)
    setWitness(input)
    const opened = await navigation.open({
      kind: 'project-file',
      fileId: input.fileId,
      fileVersionId: input.fileVersionId,
    }, { replace: false })
    if (!opened) setWitness(null)
    return opened
  }, [navigation])

  const back = useCallback(() => {
    if (!active) return
    if (navigation.location.kind === 'project-file'
      && witness?.fileId === navigation.location.fileId
      && witness.fileVersionId === navigation.location.fileVersionId) {
      pendingReturnOrigin.current = witness.origin
      navigate(-1)
      return
    }
    void navigation.back({ skipConfirmation: true })
  }, [active, navigate, navigation, witness])
  const consumeFocus = useCallback((visibleFocusId: string) => {
    if (destination.kind !== 'project-file') return
    const current = navigation.memory.pendingCommentTarget()
    if (current?.focusId !== visibleFocusId
      || current.fileVersionId !== destination.fileVersionId
      || current.snapshotScope) return
    navigation.memory.rememberPendingCommentTarget(null)
  }, [destination, navigation.memory])
  const retry = useCallback(() => filesRead.refetch(), [filesRead])
  const consumeReturnOrigin = useCallback(() => {
    setReturnOrigin(null)
  }, [])

  if (destination.kind !== 'project-file') {
    return {
      active: false,
      back,
      consumeReturnOrigin,
      consumeFocus,
      focusId: undefined,
      open,
      resolution: null,
      returnOrigin,
      retry,
      routedFileVersionId: null,
    } as const
  }

  return {
    active: true,
    back,
    consumeReturnOrigin,
    consumeFocus,
    focusId,
    open,
    resolution: resolution!,
    returnOrigin,
    retry,
    routedFileVersionId: destination.fileVersionId,
  } as const
}
