import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import {
  shortName,
  uprevRequestQueryOptions,
  type UprevDecision,
  type UprevRequest,
} from '@/features/uprev'
import { draftQueryOptions, type DraftStageFootMessage } from '@/features/drafts'

import type {
  MasterNodeTreeReviewAnswered,
  MasterNodeTreeSnapshotCollaborationPort,
} from '../snapshot-collaboration/types'

import { useMasterNodeTreeDrafts } from './use-master-node-tree-drafts'
import { useWorkspaceDeepLink, type WorkspaceLandingDoors } from './use-workspace-deep-link'
import { useWorkspacePins, type WorkspacePinsPort } from './use-workspace-pins'
import { useWorkspaceWindows, type OpenUprevWindow } from './workspace-windows'

/**
 * The browse workspace's windows over the selected node (R319's seam): its
 * drafts (10-drafts) and the up-rev windows (20-uprev), with the one door
 * the bar, the card, the drafts window, the stage's tag and the Queue's
 * deep-link reader call: the reader is mounted here, on the hook's own
 * `openUprevWindow`, and `openIssue` ends the returned object (30-queue F4,
 * 21 F3).
 */
export function useMasterNodeTreeWorkspace({
  projectId,
  partId,
  viewerId,
  reviewDock,
  landing,
  pins,
}: {
  projectId: string | null
  /** The selected node. */
  partId: string | null
  /** The signed-in person: the door opens Review when they are a waiting approver. */
  viewerId?: string | null
  /** Open in 3D's docked review (20-uprev F5), from the collaboration port. */
  reviewDock?: MasterNodeTreeSnapshotCollaborationPort['uprevDock']
  /** The surface's doors for the Queue's landing (30-queue F4). */
  landing: WorkspaceLandingDoors
  /** The issue commands and the viewer's placement, for the pin door (21 F9). */
  pins?: WorkspacePinsPort
}) {
  const queryClient = useQueryClient()
  const drafts = useMasterNodeTreeDrafts({ projectId, partId })
  const windows = useWorkspaceWindows()
  const { uprevWindow, closeUprevWindow } = windows

  // The drafts window gives way to an up-rev window.
  const closeDraftsWindow = drafts.closeWindow
  const openWindow = windows.openUprevWindow
  const openUprevWindow = useCallback<OpenUprevWindow>((kind, ids) => {
    closeDraftsWindow()
    openWindow(kind, ids)
  }, [closeDraftsWindow, openWindow])

  // A Send or Sent back window on a draft someone else deleted or released
  // closes; the stage says so once for the draft on show. A Pending or
  // Review window stays: its ask's read says how it ended (Q3 a).
  if (uprevWindow?.draftId && (uprevWindow.kind === 'send' || uprevWindow.kind === 'sent-back')
    && drafts.draftsPartId === uprevWindow.partId
    && drafts.draftsReadAt >= uprevWindow.at
    && !drafts.drafts.some((draft) => draft.id === uprevWindow.draftId)) {
    closeUprevWindow()
  }

  // The viewer's own send, release or withdraw landed: the window closes,
  // then the node is refreshed (and a released draft let go), with the
  // answer's line on the node when it has one to say.
  const settle = drafts.settleUprev
  const settleUprev = useCallback(async (
    forPartId: string,
    ask: Pick<UprevRequest, 'draftId' | 'state'>,
    say?: DraftStageFootMessage,
  ) => {
    closeUprevWindow()
    await settle(forPartId, ask, say)
  }, [closeUprevWindow, settle])
  // An approve the window shows as Approved: the node refreshes behind it and
  // the window stays until Done.
  const refreshUprev = useCallback(async (forPartId: string, ask: Pick<UprevRequest, 'draftId' | 'state'>) => {
    await settle(forPartId, ask)
  }, [settle])

  // The door to a sent draft's ask (G4 fix 9), decided before a window
  // opens: the draft read names the ask, the ask read names its approvers,
  // both from their cached queries; a waiting approver gets Review, everyone
  // else Pending. While they read the door is busy; a read that fails opens
  // Pending, whose own read says why with Retry.
  const [askDoorPartId, setAskDoorPartId] = useState<string | null>(null)
  const askDoorBusy = useRef(false)
  const openAsk = useCallback(async (forPartId: string, draftId: string) => {
    if (!projectId || askDoorBusy.current) return
    askDoorBusy.current = true
    setAskDoorPartId(forPartId)
    try {
      const draft = await queryClient.fetchQuery(draftQueryOptions(projectId, forPartId, draftId))
      const requestId = draft.pendingRequestId
      const ask = requestId ? await queryClient.fetchQuery(uprevRequestQueryOptions(projectId, forPartId, requestId)) : null
      const waiting = ask?.state === 'pending'
        && ask.approvers.some((approver) => approver.userId === viewerId && approver.answer === null)
      openUprevWindow(waiting ? 'review' : 'pending', { partId: forPartId, draftId, requestId: requestId ?? undefined })
    } catch {
      openUprevWindow('pending', { partId: forPartId, draftId })
    } finally {
      askDoorBusy.current = false
      setAskDoorPartId(null)
    }
  }, [openUprevWindow, projectId, queryClient, viewerId])

  // An answer given in the dock that lands after the viewer was left: the
  // canvas is up, so it settles and says its line now, closing a window only
  // when it is the one on that ask.
  const openWindowNow = useRef(uprevWindow)
  useLayoutEffect(() => { openWindowNow.current = uprevWindow }, [uprevWindow])
  const settleLate = useCallback((answered: MasterNodeTreeReviewAnswered) => {
    const shown = openWindowNow.current
    if (shown && (shown.requestId === answered.ask.id || shown.draftId === answered.ask.draftId)) closeUprevWindow()
    void settle(answered.partId, answered.ask, uprevAnswerLine(answered.ask, answered.decision))
  }, [closeUprevWindow, settle])
  const listen = reviewDock?.listen
  useEffect(() => listen?.(settleLate), [listen, settleLate])

  // Back from the viewer (20-uprev F5, R152): the canvas mounts again and
  // takes the docked review once, before its first paint. It reopens on the
  // step, pick and text it was left with, or the answer given there settles
  // as the window's does.
  const takeReturn = reviewDock?.takeReturn
  const returnTaken = useRef(false)
  useLayoutEffect(() => {
    if (returnTaken.current || !takeReturn) return
    returnTaken.current = true
    const back = takeReturn()
    if (back?.kind === 'answered') {
      void settleUprev(back.partId, back.ask, back.shown ? undefined : uprevAnswerLine(back.ask, back.decision))
    } else if (back) {
      openUprevWindow('review', {
        partId: back.review.partId,
        draftId: back.review.draftId ?? undefined,
        requestId: back.review.requestId,
        resume: back.review.state,
      })
    }
  }, [openUprevWindow, settleUprev, takeReturn])

  useWorkspaceDeepLink({ ...landing, drafts, openUprevWindow })
  // Place pin and Remove pin: the Issues region head's button and the issue
  // ⋯ menu call these, through the side card (21 F9).
  const { placePin, removePin, repinIssue, clearViewerPinSource } = useWorkspacePins(projectId, pins)

  return {
    drafts,
    uprevWindow,
    openUprevWindow,
    closeUprevWindow,
    settleUprev,
    refreshUprev,
    openAsk,
    /** The node whose door is reading its ask: the bar's verb shows busy. */
    askDoorPartId,
    placePin,
    removePin,
    repinIssue,
    clearViewerPinSource,
    openIssue: landing.openIssue,
  }
}

/**
 * What the node says once an answer lands where no window shows it: "Sent
 * back to Alex C.", or "Rev 3 approved." (every answer says it landed).
 */
export function uprevAnswerLine(ask: UprevRequest, decision: UprevDecision): DraftStageFootMessage {
  return decision === 'sent_back'
    ? { kind: 'sent-back', to: shortName(ask.sentByName) }
    : { kind: 'approved', revision: ask.targetRevisionNumber }
}
