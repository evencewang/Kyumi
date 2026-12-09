import { useCallback, useMemo, useState } from 'react'

import type { MasterNodeTreePartAggregate } from '../side-card'
import {
  emptyMasterNodeTreeComparisonSelection,
  projectMasterNodeTreeComparisonCandidates,
  resolveMasterNodeTreeComparisonPair,
  toggleMasterNodeTreeComparisonSelection,
} from './controller'
import type {
  MasterNodeTreeComparisonResolution,
  MasterNodeTreeComparisonSelection,
  MasterNodeTreeHistoryComparisonInteraction,
} from './types'

interface RevisionComparisonSessionState {
  active: boolean
  fileId: string | null
  notice: string | null
  partId: string | null
  selection: MasterNodeTreeComparisonSelection
}

interface UseMasterNodeTreeComparisonSessionInput {
  part: MasterNodeTreePartAggregate | null
  viewerAvailable: boolean
  onOpen: (resolution: Extract<MasterNodeTreeComparisonResolution, { status: 'ready' }>) => void
}

function emptyRevisionComparisonSession(
  partId: string | null,
): RevisionComparisonSessionState {
  return {
    active: false,
    fileId: null,
    notice: null,
    partId,
    selection: emptyMasterNodeTreeComparisonSelection(),
  }
}

export function useMasterNodeTreeComparisonSession({
  part,
  viewerAvailable,
  onOpen,
}: UseMasterNodeTreeComparisonSessionInput): MasterNodeTreeHistoryComparisonInteraction {
  const partId = part?.id ?? null
  const [session, setSession] = useState(() => emptyRevisionComparisonSession(partId))
  if (session.partId !== partId) {
    setSession(emptyRevisionComparisonSession(partId))
  }
  const candidates = useMemo(() => (
    part ? projectMasterNodeTreeComparisonCandidates(part) : []
  ), [part])
  const resolution = useMemo(() => (
    session.selection.revisions.length === 2
      ? resolveMasterNodeTreeComparisonPair(
          session.selection.revisions[0],
          session.selection.revisions[1],
          session.fileId,
        )
      : null
  ), [session.fileId, session.selection.revisions])

  const enter = useCallback(() => {
    if (partId === null) return
    setSession({ ...emptyRevisionComparisonSession(partId), active: true })
  }, [partId])
  const cancel = useCallback(() => {
    setSession(emptyRevisionComparisonSession(partId))
  }, [partId])
  const toggle = useCallback<MasterNodeTreeHistoryComparisonInteraction['onToggle']>((revision) => {
    setSession((current) => {
      if (!current.active || current.partId !== revision.partId) return current
      const result = toggleMasterNodeTreeComparisonSelection(current.selection, revision)
      return {
        ...current,
        fileId: result.selection === current.selection ? current.fileId : null,
        notice: result.notice,
        selection: result.selection,
      }
    })
  }, [])

  return useMemo(() => ({
    active: session.active && session.partId === partId,
    candidates,
    selection: session.selection,
    resolution,
    selectedFileId: session.fileId,
    notice: session.notice,
    openDisabledReason: viewerAvailable
      ? null
      : 'Revision comparison is unavailable in this workspace.',
    onEnter: enter,
    onCancel: cancel,
    onToggle: toggle,
    onFileSelect: (fileId: string | null) => {
      setSession((current) => ({ ...current, fileId, notice: null }))
    },
    onOpen: () => {
      if (resolution?.status === 'ready' && partId !== null && viewerAvailable) {
        onOpen(resolution)
      }
    },
  }), [cancel, candidates, enter, onOpen, partId, resolution, session, toggle, viewerAvailable])
}
