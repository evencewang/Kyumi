import { useCallback, useRef, useState, type ReactNode } from 'react'

import { useProjectCommentTargets } from '@/features/dfm'
import { VersionHistoryModal } from '@/features/files'
import { useFileVersions } from '@/hooks/use-files'
import type { FileRecord, FileVersion } from '@/types'

export interface FileVersionHistoryBridgeRequest {
  projectId: string
  fileId: string
  fileVersionId: string
  fileName: string
  fileType: FileRecord['file_type']
  fileCreatedAt: string
  focusOrigin: HTMLElement | null
  onSelectVersion?: (fileId: string, versionId: string) => void
}

interface FileVersionHistorySession {
  request: FileVersionHistoryBridgeRequest
  onReturn: () => void
}

export interface FileVersionHistoryBridge {
  open: (
    request: FileVersionHistoryBridgeRequest,
    onReturn: () => void,
  ) => void
  dialog: ReactNode
}

function latestVersionId(versions: readonly FileVersion[]): string | undefined {
  return versions.reduce<FileVersion | null>((latest, version) => (
    !latest || version.version_number > latest.version_number ? version : latest
  ), null)?.id
}

export function useFileVersionHistoryBridge(): FileVersionHistoryBridge {
  const activeSessionRef = useRef<FileVersionHistorySession | null>(null)
  const [session, setSession] = useState<FileVersionHistorySession | null>(null)
  const versions = useFileVersions(session?.request.fileId)
  const comments = useProjectCommentTargets(
    session?.request.projectId,
    [],
    Boolean(session),
  )

  const open = useCallback((
    request: FileVersionHistoryBridgeRequest,
    onReturn: () => void,
  ) => {
    const nextSession = { request, onReturn }
    activeSessionRef.current = nextSession
    setSession(nextSession)
  }, [])

  const close = useCallback(() => {
    const activeSession = activeSessionRef.current
    if (!activeSession) return
    activeSessionRef.current = null
    setSession(null)
    activeSession.onReturn()
    queueMicrotask(() => {
      if (activeSession.request.focusOrigin?.isConnected) {
        activeSession.request.focusOrigin.focus()
      }
    })
  }, [])

  const selectVersion = useCallback((fileId: string, versionId: string) => {
    const onSelectVersion = activeSessionRef.current?.request.onSelectVersion
    if (!onSelectVersion) return
    close()
    onSelectVersion(fileId, versionId)
  }, [close])

  const file = session ? {
    id: session.request.fileId,
    project_id: session.request.projectId,
    name: session.request.fileName,
    file_type: session.request.fileType,
    current_version_id: latestVersionId(versions.data ?? []),
    created_at: session.request.fileCreatedAt,
    versions: versions.data ?? [],
  } : null

  return {
    open,
    dialog: session && file ? (
      <VersionHistoryModal
        file={file}
        initialVersionId={session.request.fileVersionId}
        dfmItems={comments.items}
        versionsLoading={versions.isPending}
        versionsError={versions.error}
        versionsRetrying={versions.isFetching}
        onRetryVersions={() => { void versions.refetch() }}
        commentsLoading={comments.isPending}
        commentsError={comments.error}
        commentsRetrying={comments.isFetching}
        onRetryComments={() => { void comments.refetch() }}
        onSelectVersion={session.request.onSelectVersion ? selectVersion : undefined}
        onClose={close}
      />
    ) : null,
  }
}
