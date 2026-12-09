import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
// App toasts go through the open viewer's lane first (5.8b, CC102).
import { appToast as toast } from '@/features/cad-viewer-toasts'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { ENTER_KEYCAP, KyumiFieldSlot, pressPrimaryOnEnter } from '@/components/ui/kyumi-forms'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { KyumiIcon } from '@/design-system'
import {
  ApproverPicker,
  carriesFiles,
  FileRowGlyph,
  FilesZone,
  FilesZoneRelated,
  fileTypeForUpload,
  INITIAL_PROJECT_FILE_ACCEPT,
  useArrivalGlow,
  type ApproverCandidate,
  type FilesZoneRelatedRow,
  type FilesZoneSeat,
} from '@/features/_shared'
import {
  deleteDraftFileRuntime,
  newDraftCommandIdentity,
  REMOVE_FAILED_LINE,
  useDraft,
  usePartRevisions,
  type DraftCommandIdentity,
  type DraftDetail,
  type DraftFile,
} from '@/features/drafts'
import { useOrganizationMembers } from '@/features/org-context'
import { initialsFor } from '@/lib/author-utils'
import { cn } from '@/lib/utils'

import {
  COMMIT_WORDS as W,
  DRAFT_GONE_LINE,
  RELEASE_FAILED,
  SEND_FAILED,
  countWord,
  lineMovedLine,
  lineMovedPlainLine,
  refusalLine,
  shortName,
} from './lib/uprev-words'
import type { UprevDraftUpload, UprevDraftUploads } from './lib/draft-uploads'
import { draftOwnFileRows } from './lib/file-rows'
import { readGone, type UprevReadStatus } from './lib/read-status'
import {
  UprevFileRow,
  UprevNotice,
  UprevPersonRow,
  UprevReadState,
  UprevWindowFrame,
  type UprevFootLine,
  type UprevWindowDropHandlers,
} from './UprevWindowFrame'
import {
  alreadyPendingDetails,
  newUprevCommandIdentity,
  sendDraftRuntime,
  staleTargetDetails,
  uprevAnswerLost,
  UprevRuntimeError,
  type UprevCommandIdentity,
  type UprevRequest,
} from './uprev-runtime-client'
import { useUprevRequest } from './use-uprev-request'

/** Files first, down the left, on the New part frame (2B). */
const STEPS = ['Files', 'Note', 'Approvers', 'Send'] as const
const FILES_STEP = 0
const NOTE_STEP = 1
const APPROVERS_STEP = 2
const SEND_STEP = 3
const NOTE_LIMIT = 20_000

export interface UprevSendWindowProps {
  projectId: string
  partId: string
  nodeName: string
  partNumber: string | null
  draftId: string
  /** The sender, left out of the people offered (R42). */
  viewerId: string | null
  organizationId: string | null
  /** The uploads into the draft, run by the host (03c-2); null without the upload capability. */
  uploads: UprevDraftUploads | null
  /** A send or a commit landed: the host refreshes the node and closes the window. */
  onLanded: (ask: UprevRequest) => void
  onClose: () => void
}

/** The Note step's seed: the replace lines joined, or the note kept from a send that came back (R37). */
function noteSeed(draft: DraftDetail): string {
  return draft.sentBackRequestId && draft.note.trim() ? draft.note : draft.noteSeed
}

const isPrimary = (kind: DraftFile['slot'] | UprevDraftUpload['kind']) => kind === 'model' || kind === 'drawing'
const running = (upload: UprevDraftUpload) => upload.status !== 'failed'

/**
 * The step the window opens on: the first one that still needs something.
 * A draft whose ask came back never opens on Send, so one Enter cannot
 * commit it without the approval just asked for: it opens on Approvers when
 * the people asked could not be read back, else on Note with the kept note.
 */
function openingStep(
  draft: DraftDetail,
  uploads: readonly UprevDraftUpload[],
  askedBack: readonly string[] | null,
): number {
  const hasPrimary = draft.files.some((file) => isPrimary(file.slot))
    || uploads.some((upload) => isPrimary(upload.kind) && running(upload))
  if (!hasPrimary) return FILES_STEP
  if (!noteSeed(draft).trim()) return NOTE_STEP
  if (draft.sentBackRequestId) return askedBack && askedBack.length > 0 ? NOTE_STEP : APPROVERS_STEP
  return SEND_STEP
}

/** An upload's meta on its row: its percent while it goes up, then saving. */
function uploadMeta(upload: UprevDraftUpload): string {
  return upload.percent !== null ? W.uploadingRow(upload.percent) : W.saving
}

/**
 * The commit window (03c; tasks.md F1; the spec's "The up-rev window" and
 * "Send"). Files, Note, Approvers, Send down the left, on the New part
 * frame, movable by its head, opening on the first step that still needs
 * something. A revision holds exactly the files added in its draft (Jimmy
 * 8 Oct, ruling 1): Files shows the draft's own rows and its uploads, and
 * Next waits for a model or a drawing of its own. The note is required
 * (Next shows "Enter a note" on an empty one); Enter goes on and Shift+Enter
 * adds a line. With an approver the button reads "Send for approval"; with
 * none "Commit Rev n", which commits at once. Pressed while an upload runs,
 * it waits as "Uploading…" and goes on its own. A refusal reads one line in
 * the foot's row and the same button retries (R83): `already_pending` names
 * who sent it and the button becomes Close, `stale_target` moves the pair and
 * says why in an info box (R337). Cancel, Escape and the backdrop close at
 * once and keep the draft (1C); its uploads go on into it.
 */
export function UprevSendWindow({
  projectId,
  partId,
  nodeName,
  partNumber,
  draftId,
  viewerId,
  organizationId,
  uploads: uploadPort,
  onLanded,
  onClose,
}: UprevSendWindowProps) {
  const draftRead = useDraft(projectId, partId, draftId)
  const revisionsRead = usePartRevisions(projectId, partId)
  const members = useOrganizationMembers(organizationId)
  const draft = draftRead.data?.id === draftId ? draftRead.data : undefined
  // A draft whose ask came back: the people that ask went to are picked again.
  const sentBackId = draft?.sentBackRequestId ?? null
  const askRead = useUprevRequest(projectId, partId, sentBackId)
  const askBack = sentBackId && askRead.data?.id === sentBackId ? askRead.data : undefined
  const askSettled = !draft || !sentBackId || Boolean(askBack) || askRead.isError
  const releases = revisionsRead.data?.partId === partId ? revisionsRead.data.revisions : null
  const latest = releases && releases.length > 0 ? Math.max(...releases.map((release) => release.revisionNumber)) : null
  const readStatus: UprevReadStatus = draft && releases && askSettled ? 'ready'
    : readGone(draftRead.error) ? 'gone'
      : draftRead.isError || revisionsRead.isError ? 'error'
        : 'loading'
  const uploads = uploadPort?.uploads ?? []

  const [step, setStep] = useState<number | null>(null)
  const [typed, setTyped] = useState<string | null>(null)
  const [noteError, setNoteError] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [sending, setSending] = useState(false)
  // The Send step's press waits on the uploads running (8A).
  const [waiting, setWaiting] = useState(false)
  const [line, setLine] = useState<string | null>(null)
  const [filesLine, setFilesLine] = useState<string | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [pendingBy, setPendingBy] = useState<string | null>(null)
  const [moved, setMoved] = useState<{ fromRevision: number; toRevision: number; line: string } | null>(null)
  const [zoneDragging, setZoneDragging] = useState(false)
  const [filesOver, setFilesOver] = useState(false)
  // Files let go outside the Files step: the foot says where they go.
  const [dropOff, setDropOff] = useState(false)
  const dragDepth = useRef(0)

  const sendIdentity = useRef<{ key: string; identity: UprevCommandIdentity } | null>(null)
  const removeIdentities = useRef(new Map<string, DraftCommandIdentity>())
  const windowRef = useRef<HTMLDivElement>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const noteId = useId()
  const noteLineId = `${noteId}-line`
  // A request that ends after the window closed says its line once, as a toast.
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])

  // Opens on the first step that still needs something, once the reads answer;
  // a sent-back draft starts with the people its ask went to (R42 keeps the
  // sender out).
  if (step === null && readStatus === 'ready' && draft) {
    const askedBack = askBack
      ? askBack.approvers.map((person) => person.userId).filter((userId) => userId !== viewerId)
      : null
    if (askedBack && askedBack.length > 0) setPicked(askedBack)
    setStep(openingStep(draft, uploads, askedBack))
  }
  const current = step ?? FILES_STEP

  const fromRevision = moved?.fromRevision ?? draft?.fromRevision ?? null
  const toRevision = moved?.toRevision ?? draft?.toRevision ?? (latest !== null ? latest + 1 : null)
  const seed = draft ? noteSeed(draft) : ''
  const note = typed ?? seed
  const people = (members.data ?? [])
    .filter((member) => member.userId !== viewerId)
    .map((member): ApproverCandidate => ({ userId: member.userId, name: member.name, email: member.email || null }))
  // Approvers read in full everywhere in this window: the rows, Sends to and
  // the sent toast ("Dana Kim", Jimmy 7 Oct; picked.js and its references).
  // Someone asked before who is no longer listed keeps the ask's name.
  const nameOf = (userId: string) => people.find((person) => person.userId === userId)?.name.trim()
    || askBack?.approvers.find((person) => person.userId === userId)?.name?.trim()
    || 'Someone'
  const committing = picked.length === 0

  // What the draft holds of its own, and what is on its way into it.
  const ownFiles = draft?.files ?? []
  const uploadsRunning = uploads.some(running)
  const hasPrimary = ownFiles.some((file) => isPrimary(file.slot))
    || uploads.some((upload) => isPrimary(upload.kind) && running(upload))
  const hasRelated = ownFiles.some((file) => file.slot === 'related')
    || uploads.some((upload) => upload.kind === 'related' && running(upload))
  const filesOff = !hasPrimary
  const busy = sending || waiting

  const nextLive = readStatus !== 'ready' ? false
    : current === FILES_STEP ? !filesOff
      : current === SEND_STEP ? toRevision !== null
        : true
  // The help line stands under a note with content when the draft has
  // replace lines (R37); an error line takes its place.
  const hasReplaceLines = ownFiles.some((file) => Boolean(file.replacedLine?.trim()))
  const help = noteError || !hasReplaceLines || note.trim().length === 0 ? null
    : typed === null ? W.noteHelp : 'Edited'
  // The line moved while the draft was open (R151): said on the Note step.
  const openedMoved = draft?.lineMoved ? lineMovedLine(draft.lineMoved) : null
  const footLine: UprevFootLine | null = pendingBy ? { tone: 'error', text: pendingBy }
    : line ? { tone: 'error', text: line }
      : waiting ? { tone: 'quiet', text: W.waitLine }
        : readStatus === 'ready' && current === FILES_STEP && filesOff
          ? { tone: 'quiet', text: hasRelated ? W.relatedOnly : W.filesOff(toRevision) }
          : dropOff ? { tone: 'quiet', text: W.dropOnFiles }
            : null

  // Each step opens with focus where it belongs: the box on Note, the window
  // itself elsewhere (never the zone, so its dashes are never drawn focused).
  useEffect(() => {
    if (step === null) return
    if (step === NOTE_STEP) {
      noteRef.current?.focus()
      return
    }
    const box = windowRef.current
    if (box && (step === FILES_STEP || !box.contains(document.activeElement))) box.focus()
  }, [step])

  // Leaving keeps the draft, with no question (1C): its uploads go on into it.
  const close = () => {
    setPickerOpen(false)
    onClose()
  }

  const goTo = (next: number) => {
    setPickerOpen(false)
    setNoteError(false)
    setFilesLine(null)
    dragDepth.current = 0
    setZoneDragging(false)
    setFilesOver(false)
    setDropOff(false)
    setStep(next)
  }

  // A `stale_target` whose details did not read: the revisions read is asked
  // again and the pair rewritten from it, so the next press never resends the
  // same stale number.
  const movedFromRead = async () => {
    const fresh = await revisionsRead.refetch()
    const numbers = fresh.data?.revisions.map((release) => release.revisionNumber) ?? []
    if (!draft || numbers.length === 0) return false
    const next = Math.max(...numbers) + 1
    setMoved({ fromRevision: draft.fromRevision, toRevision: next, line: lineMovedPlainLine(next) })
    return true
  }

  const send = async () => {
    if (sending || !draft || toRevision === null) return
    const body = { draftId, note: note.trim(), approverIds: picked, toRevision }
    const key = JSON.stringify([draftId, body.note, [...picked].sort(), toRevision])
    if (sendIdentity.current?.key !== key) sendIdentity.current = { key, identity: newUprevCommandIdentity() }
    const fallback = committing ? RELEASE_FAILED : SEND_FAILED
    const names = picked.map(nameOf).join(', ')
    setSending(true)
    setLine(null)
    try {
      const ask = await sendDraftRuntime({ ...body, identity: sendIdentity.current.identity })
      sendIdentity.current = null
      onLanded(ask)
      toast.success(committing ? W.committed(toRevision) : W.sent(names))
    } catch (error) {
      if (!uprevAnswerLost(error)) sendIdentity.current = null
      const pending = alreadyPendingDetails(error)
      const stale = staleTargetDetails(error)
      const staleUnread = !stale && error instanceof UprevRuntimeError && error.code === 'stale_target'
      const refusal = pending ? `Already sent for approval by ${shortName(pending.sentByName)}`
        : stale || staleUnread ? null : refusalLine(error, fallback)
      if (!open.current) {
        toast.error(refusal ?? fallback)
        return
      }
      if (pending) setPendingBy(refusal)
      else if (stale) {
        setMoved({
          fromRevision: stale.fromRevision,
          toRevision: stale.toRevision,
          line: stale.lineMoved ? lineMovedLine(stale.lineMoved) : lineMovedPlainLine(stale.toRevision),
        })
      } else if (staleUnread) {
        if (!(await movedFromRead().catch(() => false))) setLine(fallback)
      } else setLine(refusal)
    } finally {
      if (open.current) setSending(false)
    }
  }

  // A revision holds exactly its draft's files (8 Oct ruling 1), so nothing
  // is sent from a draft with no model and no drawing of its own: the window
  // goes back to Files, where the foot line says what to add. A just-landed
  // upload leaves the store before the draft is read again, so an empty read
  // is asked once more before it decides.
  const checking = useRef(false)
  const sendWithFiles = async () => {
    if (checking.current || sending || !draft) return
    let holds = draft.files.some((file) => isPrimary(file.slot))
    if (!holds) {
      checking.current = true
      try {
        const fresh = await draftRead.refetch()
        holds = Boolean(fresh.data?.files.some((file) => isPrimary(file.slot)))
      } finally {
        checking.current = false
      }
    }
    if (!open.current) return
    if (!holds) {
      goTo(FILES_STEP)
      return
    }
    await send()
  }

  // The wait (8A): the send fires once the last upload lands; an upload that
  // fails while it waits ends the wait at once and reads its line on Files.
  const sendLatest = useRef(sendWithFiles)
  useEffect(() => {
    sendLatest.current = sendWithFiles
  })
  const failedAtWait = useRef(new Set<string>())
  const failedNow = uploads.some((upload) => upload.status === 'failed' && !failedAtWait.current.has(upload.key))
  useEffect(() => {
    if (!waiting) return
    if (failedNow) {
      setWaiting(false)
      setStep(FILES_STEP)
      return
    }
    if (uploadsRunning) return
    setWaiting(false)
    void sendLatest.current()
  }, [failedNow, uploadsRunning, waiting])

  const go = () => {
    if (pendingBy) {
      close()
      return
    }
    if (!nextLive || busy) return
    setLine(null)
    if (current === NOTE_STEP && note.trim().length === 0) {
      // Next stays live; an empty note says so and takes focus (G4A, G5A).
      setNoteError(true)
      noteRef.current?.focus()
      return
    }
    if (current < SEND_STEP) {
      goTo(current + 1)
      return
    }
    if (!hasPrimary) {
      // Nothing of its own to commit and nothing on its way: back to Files.
      void sendWithFiles()
      return
    }
    if (uploadsRunning) {
      // Failures already on show do not end the wait; only a new one does.
      failedAtWait.current = new Set(uploads.filter((upload) => upload.status === 'failed').map((upload) => upload.key))
      setWaiting(true)
      return
    }
    void sendWithFiles()
  }

  // Enter in a field or the note presses the primary; Shift+Enter adds a
  // line; Enter on another button keeps that button; inside the approver
  // picker the keys are the picker's.
  const onStepKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (pickerOpen) return
    pressPrimaryOnEnter<HTMLDivElement>(() => go(), { textareaEnter: true })(event)
  }
  // The window box itself holds focus between steps (Files, Approvers, Send):
  // Enter there presses the primary too (picked.js enterGoesOn).
  const onWindowKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || pickerOpen) return
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.defaultPrevented) return
    event.preventDefault()
    go()
  }

  // A row of the draft's own comes off the draft (R164); the file and its
  // versions stay in the project. A refusal keeps the row and reads its line;
  // the same × retries with the same identity.
  const removeRow = async (file: DraftFile) => {
    if (removing) return
    const key = `remove:${file.id}`
    const identity = removeIdentities.current.get(key) ?? newDraftCommandIdentity()
    removeIdentities.current.set(key, identity)
    setRemoving(file.id)
    setFilesLine(null)
    try {
      await deleteDraftFileRuntime({ draftId, rowId: file.id, identity })
      removeIdentities.current.delete(key)
      await draftRead.refetch()
      windowRef.current?.focus()
    } catch {
      setFilesLine(REMOVE_FAILED_LINE)
    } finally {
      setRemoving(null)
    }
  }

  // The Files rows: in each slot the draft's own file, or the upload on its
  // way into that slot; then the related rows and their uploads.
  const slotUpload = (slot: 'model' | 'drawing') => uploads.find((upload) => upload.kind === slot) ?? null
  const seats: FilesZoneSeat[] = (['model', 'drawing'] as const).flatMap((slot): FilesZoneSeat[] => {
    const upload = slotUpload(slot)
    if (upload) {
      const failed = upload.status === 'failed'
      return [{
        key: `upload:${slot}`,
        slot,
        name: upload.name,
        fileType: fileTypeForUpload({ name: upload.name }),
        meta: uploadMeta(upload),
        failure: failed ? { line: upload.error, retryLabel: 'Retry', onRetry: upload.retry } : null,
        progress: failed ? null : upload.percent ?? 100,
        onRemove: failed ? upload.cancel : null,
      }]
    }
    const own = ownFiles.find((file) => file.slot === slot)
    return own ? [{
      key: own.id,
      slot,
      name: own.fileName,
      fileType: own.fileType,
      meta: slot,
      onRemove: () => void removeRow(own),
      removeDisabled: removing !== null || sending,
    }] : []
  })
  const relatedRows: FilesZoneRelatedRow[] = [
    ...ownFiles.filter((file) => file.slot === 'related').map((file): FilesZoneRelatedRow => ({
      key: file.id,
      name: file.fileName,
      fileType: file.fileType,
      onRemove: () => void removeRow(file),
      removeDisabled: removing !== null || sending,
    })),
    ...uploads.filter((upload) => upload.kind === 'related').map((upload): FilesZoneRelatedRow => {
      const failed = upload.status === 'failed'
      return {
        key: upload.key,
        name: upload.name,
        fileType: fileTypeForUpload({ name: upload.name }),
        meta: failed ? null : uploadMeta(upload),
        failure: failed ? { meta: 'failed', line: upload.error, retryLabel: 'Retry', onRetry: upload.retry } : null,
        progress: failed ? null : upload.percent ?? 100,
        onRemove: failed ? upload.cancel : null,
      }
    }),
  ]
  const glowingSeats = useArrivalGlow(seats.map((seat) => seat.key))
  const glowingRelated = useArrivalGlow(relatedRows.map((row) => row.key))
  const filesLive = Boolean(uploadPort) && !busy

  const choose = (list: FileList | readonly File[] | null) => {
    const files = list ? Array.from(list) : []
    if (files.length === 0 || !uploadPort) return
    setFilesLine(uploadPort.choose(files))
  }
  const chooseRelated = (list: FileList | null) => {
    const files = list ? Array.from(list) : []
    if (files.length === 0 || !uploadPort) return
    setFilesLine(uploadPort.chooseRelated(files))
  }

  // A drop anywhere on the window adds by type on Files, where the window
  // draws its dashed outline while files are over it. Like New part (02a:
  // only the steps that hold files take a drop), the other steps take none;
  // files brought over them say where they go instead of vanishing.
  const accepting = current === FILES_STEP && readStatus === 'ready' && filesLive
  const refuseDrop = () => {
    if (current !== FILES_STEP && readStatus === 'ready' && uploadPort) setDropOff(true)
  }
  const windowDrop: UprevWindowDropHandlers = {
    onDragEnter: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragDepth.current += 1
      if (accepting) setFilesOver(true)
      else refuseDrop()
    },
    onDragOver: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = accepting ? 'copy' : 'none'
    },
    onDragLeave: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current > 0) return
      setFilesOver(false)
      setZoneDragging(false)
    },
    onDrop: (event: DragEvent<HTMLDivElement>) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      dragDepth.current = 0
      setFilesOver(false)
      setZoneDragging(false)
      if (accepting) choose(event.dataTransfer.files)
      else refuseDrop()
    },
  }

  // One picker, on the prototype's placement: under the Add approver row it
  // opens from, its left edge on the row's left edge, 6 below it.
  const addApprover = (
    <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
      <PopoverTrigger className="k-uprev-window__add" disabled={busy} type="button">
        <KyumiIcon aria-hidden="true" name="plus" />
        Add approver
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="k-uprev-window__picker"
        positionerClassName="k-mnt-v1-9 k-mnt-uprev-popover"
        side="bottom"
        sideOffset={6}
      >
        <ApproverPicker
          candidates={people}
          loading={members.isPending && Boolean(organizationId)}
          onChange={setPicked}
          selectedIds={picked}
        />
      </PopoverContent>
    </Popover>
  )

  const personRow = (userId: string, removable: boolean) => {
    const name = nameOf(userId)
    return (
      <UprevPersonRow
        action={removable ? (
          <button
            aria-label={`Remove ${name}`}
            className="k-uprev-window__remove"
            disabled={busy}
            onClick={() => setPicked((current) => current.filter((id) => id !== userId))}
            type="button"
          >
            <KyumiIcon aria-hidden="true" name="close" />
          </button>
        ) : undefined}
        initials={initialsFor(name)}
        key={userId}
        meta={removable ? undefined : 'approver'}
        name={name}
      />
    )
  }

  const sendRows = draftOwnFileRows(ownFiles)
  const stillOpen = draft?.stillOpen ?? { issues: 0, tasks: 0 }

  const goWord = pendingBy ? 'Close'
    : current < SEND_STEP ? 'Next'
      : waiting ? W.uploading
        : committing
          ? sending ? 'Committing…' : W.commit(toRevision)
          : sending ? 'Sending…' : 'Send for approval'
  const withKey = !waiting

  return (
    <UprevWindowFrame
      className={cn(filesOver && 'is-files-over')}
      current={current}
      dropHandlers={windowDrop}
      foot={(
        <>
          <KyumiButton onClick={close} variant="ghost">Cancel</KyumiButton>
          <div className="k-mnt-uprev-dialog__footer-actions">
            {current > FILES_STEP && !pendingBy ? (
              <KyumiButton disabled={busy} key="back" onClick={() => goTo(current - 1)} variant="ghost">Back</KyumiButton>
            ) : null}
            {/* One element for Next, the send and Close: a refusal leaves focus where it was. */}
            <KyumiButton
              aria-busy={busy || undefined}
              aria-keyshortcuts={withKey ? 'Enter' : undefined}
              disabled={!pendingBy && !nextLive}
              key="primary"
              onClick={go}
              variant="primary"
            >
              <span>{goWord}</span>
              {withKey ? <span aria-hidden="true" className="k-button-key">{ENTER_KEYCAP}</span> : null}
            </KyumiButton>
          </div>
        </>
      )}
      footLine={footLine}
      fromRevision={fromRevision}
      grow={current === SEND_STEP || current === FILES_STEP}
      movable
      nodeName={nodeName}
      onDismiss={close}
      onKeyDown={onWindowKeyDown}
      onStepBack={busy ? undefined : goTo}
      partNumber={partNumber}
      steps={STEPS}
      toRevision={toRevision}
      windowRef={windowRef}
    >
      {readStatus !== 'ready' ? (
        <UprevReadState
          goneLine={DRAFT_GONE_LINE}
          onRetry={() => {
            void draftRead.refetch()
            void revisionsRead.refetch()
          }}
          status={readStatus}
        />
      ) : (
        <div className="k-uprev-window__step-body" onKeyDown={onStepKeyDown}>
          {current === FILES_STEP ? (
            <div className="k-uprev-window__files">
              <FilesZone
                accept={INITIAL_PROJECT_FILE_ACCEPT}
                disabled={!filesLive}
                dragging={zoneDragging}
                line={filesLine}
                onChoose={choose}
                onDraggingChange={setZoneDragging}
                seats={seats.map((seat) => ({ ...seat, glowing: glowingSeats.has(seat.key) }))}
                title={W.filesEmpty}
              />
              <FilesZoneRelated
                disabled={!filesLive || Boolean(uploadPort?.relatedDisabledReason)}
                disabledReason={uploadPort?.relatedDisabledReason ?? undefined}
                onChoose={chooseRelated}
                open={false}
                rows={relatedRows.map((row) => ({ ...row, glowing: glowingRelated.has(row.key) }))}
              />
            </div>
          ) : null}

          {current === NOTE_STEP ? (
            <>
              <div className="k-mnt-uprev-dialog__field">
                <label className="k-mnt-uprev-dialog__label" htmlFor={noteId}>{W.noteLabel}</label>
                <textarea
                  aria-describedby={noteError ? noteLineId : undefined}
                  aria-invalid={noteError || undefined}
                  aria-required="true"
                  className="k-mnt-uprev-dialog__textarea k-uprev-window__textarea"
                  data-short={openedMoved ? true : undefined}
                  id={noteId}
                  maxLength={NOTE_LIMIT}
                  onChange={(event) => {
                    const value = event.target.value
                    setTyped(value === seed ? null : value)
                    // The line goes as soon as the note has text again.
                    if (noteError && value.trim()) setNoteError(false)
                  }}
                  placeholder={toRevision !== null ? W.notePlaceholder(toRevision) : undefined}
                  ref={noteRef}
                  value={note}
                />
                <KyumiFieldSlot error={noteError ? W.noteError : null} id={noteLineId} />
                {help ? <p className="k-uprev-window__help">{help}</p> : null}
              </div>
              {openedMoved ? (
                <UprevNotice atFoot>{openedMoved}</UprevNotice>
              ) : null}
            </>
          ) : null}

          {current === APPROVERS_STEP ? (
            <div className="k-mnt-uprev-dialog__field">
              <span className="k-mnt-uprev-dialog__label">Approvers</span>
              <div className="k-uprev-window__rows">
                {picked.map((userId) => personRow(userId, true))}
                {addApprover}
              </div>
              <p className="k-uprev-window__help">{W.approversHelp(picked.length, toRevision)}</p>
            </div>
          ) : null}

          {current === SEND_STEP ? (
            <>
              <div className="k-mnt-uprev-dialog__field">
                <span className="k-mnt-uprev-dialog__label">{W.noteLabel}</span>
                <p className="k-uprev-window__text">{note.trim()}</p>
              </div>
              <div className="k-mnt-uprev-dialog__field">
                <span className="k-mnt-uprev-dialog__label">{committing ? 'Approvers' : 'Sends to'}</span>
                {committing ? (
                  <p className="k-uprev-window__text">{W.nobody(toRevision)}</p>
                ) : (
                  <div className="k-uprev-window__rows">
                    {picked.map((userId) => personRow(userId, false))}
                  </div>
                )}
              </div>
              {stillOpen.issues > 0 || stillOpen.tasks > 0 ? (
                <div className="k-mnt-uprev-dialog__field">
                  <span className="k-mnt-uprev-dialog__label">Still open</span>
                  <div className="k-uprev-window__chips">
                    {stillOpen.issues > 0 ? (
                      <span className="k-uprev-window__chip">
                        <KyumiIcon aria-hidden="true" name="thread" />
                        {countWord(stillOpen.issues, 'issue')}
                      </span>
                    ) : null}
                    {stillOpen.tasks > 0 ? (
                      <span className="k-uprev-window__chip">
                        <KyumiIcon aria-hidden="true" name="recent" />
                        {countWord(stillOpen.tasks, 'task')}
                      </span>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {sendRows.length > 0 ? (
                <div className="k-mnt-uprev-dialog__field k-uprev-window__foot-field">
                  <span className="k-mnt-uprev-dialog__label">Files</span>
                  <div className="k-uprev-window__rows">
                    {sendRows.map((row) => (
                      <UprevFileRow
                        glyph={<FileRowGlyph fileName={row.file.fileName} fileType={row.file.fileType} />}
                        key={row.key}
                        meta={row.meta}
                        name={row.name}
                      />
                    ))}
                  </div>
                </div>
              ) : null}
              {/* The moved notice (card 03c Send): the refusal's, else the draft's own. */}
              {moved || openedMoved ? <UprevNotice>{moved?.line ?? openedMoved}</UprevNotice> : null}
            </>
          ) : null}
        </div>
      )}
    </UprevWindowFrame>
  )
}
