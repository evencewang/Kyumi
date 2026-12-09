import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'

import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import {
  KyumiMenu,
  KyumiMenuItem,
  KyumiMenuTrigger,
} from '@/components/ui/kyumi-overlays'
import { KyumiMntDialogContent, KyumiMntMenuContent } from '@/components/ui/kyumi-mnt-overlays'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { KyumiIcon } from '@/design-system'
import { useIssueCommand } from '../lib/use-issue-command'

import type { MasterNodeTreeCheckinFile } from '../types'
import type { MasterNodeTreeSideCardCreateIssueInput } from '../../snapshot-collaboration/side-card-interaction'
import { MasterNodeTreeSideCardDraftGuardContext } from '../draft-guard-context'
import { useIssueHeadBack } from '../../issue-detail/issue-head-back'
import {
  MASTER_NODE_TREE_ISSUE_KINDS,
  issueKindLabel,
  type MasterNodeTreeIssueKind,
} from '../lib/issue-kind'
import { IssueKindGlyph } from './IssueKindGlyph'
import { TaskFieldLabel } from './TaskFormParts'
import { ImageGlyph } from './SideCardGlyphs'
import { TakeoverHeader } from './SideCardTakeovers'
import { IssueImageQueue, type IssueImageIntent } from './IssueImageQueue'
import { useMentionField } from './MentionField'
import type { MentionPerson, MentionRecord } from '../lib/mentions'
import type { IssuePinSeverityWire } from '@/features/_shared'
import { IssueSeverityChoice } from '@/features/_shared'
import type { PendingIssuePublicationRecord } from '../../snapshot-collaboration/lib/pending-issue-publication-store'

/** Everything the composer holds: what a kept draft carries, and what a from-file entry prefills. */
export interface SideCardComposeDraft {
  kind: MasterNodeTreeIssueKind | null
  severity: IssuePinSeverityWire | null
  title: string
  body: string
  fileVersionId: string | null
  operationId?: string
  /**
   * The images picked and not yet posted. They are local files holding no
   * reservation, so a kept draft keeps them; once the Issue is posted there
   * is no draft to keep and every reservation still pending is released.
   */
  images?: readonly IssueImageIntent[]
  /** The people the body has named, kept with its text (R287). */
  mentions?: readonly MentionRecord[]
}

/** A draft the card keeps after the composer closes, with the moment it was kept. */
export interface SideCardKeptDraft extends SideCardComposeDraft {
  keptAt: string
}

export type SideCardComposePost = Required<
  Pick<MasterNodeTreeSideCardCreateIssueInput, 'title' | 'body' | 'issueType' | 'severity'>
> & {
  fileVersionId: string | null
  operationId: string
  /** The people the body still names, read from its text at Post (R122, R248). */
  mentions: readonly string[]
}

export interface SideCardComposeTakeoverProps {
  /** The revision's live files: the ABOUT chip names one and lists the rest. */
  files: readonly MasterNodeTreeCheckinFile[]
  /** The org's members, the people menu's only rows (R194). */
  mentionPeople?: readonly MentionPerson[]
  /** The viewer, who is never a row in that menu. */
  viewerId?: string | null
  /** A from-file entry or a resumed draft. Absent fields take the composer's defaults. */
  initial?: Partial<SideCardComposeDraft> | null
  onClose: () => void
  /** The guard's Keep as draft: the caller stores the draft and closes the composer. */
  onKeepDraft: (draft: SideCardComposeDraft) => void
  /** The guard's Discard: the caller clears any kept draft and closes the composer. */
  onDiscardDraft: () => void
  onPost?: (input: SideCardComposePost) => Promise<void | { issueId: string }>
  /** G11's atomic pin publication path; ordinary composer behavior stays unchanged when absent. */
  publication?: {
    record: PendingIssuePublicationRecord | null
    publish: (
      input: SideCardComposePost,
      files: readonly File[],
    ) => Promise<void | { issueId: string }>
    cancel: () => Promise<boolean>
    removeImage: (file: File) => Promise<boolean>
    keepPendingAndLeave: (leaveHost: boolean) => void
  }
  onComplete?: () => void
  /**
   * A pin placed in the 3D viewer (card 5.3; 39 P1A, 31.9A): About is locked to the pinned file (the badge, no
   * chooser) with this target line under it ("15x5 (1 of 4), on a face"), and Cancel or Back asks the discard
   * question only once something is typed (C8) or the publication has begun.
   */
  pinTarget?: string | null
  onDraftPresentationChange?: (input: {
    title: string
    severity: IssuePinSeverityWire | null
  }) => void
  onRemoveImageIntent?: (input: {
    issueId: string
    messageId: null
    operationId: string
    attachmentId?: string
  }) => Promise<void>
  onUploadImage?: (input: {
    issueId: string
    messageId: null
    operationId: string
    file: File
    /** Aborted when the thumbnail is removed or the composer leaves. */
    signal?: AbortSignal
  }) => Promise<{ attachment_id: string }>
}

/**
 * Post is never dead for a missing field (principle 13: the client greys
 * nothing it cannot prove, principle 12: no explanatory text under buttons).
 * It stays pressable, and a press with something missing says which one
 * thing is missing, in the composer's own line, and puts the caret there
 * (smoothness 7).
 */
const POST_MISSING_LINES = {
  kind: 'Pick a kind.',
  severity: 'Pick a severity.',
  title: 'Add a title.',
  body: 'Add some detail.',
} as const

type ComposeMissingField = keyof typeof POST_MISSING_LINES

export const KEEP_DRAFT_TITLE = 'Keep this draft?'
/**
 * The same question the other way round, asked by "Start another" while a
 * draft is already kept: there is one kept draft per person, node and
 * revision (smoothness 16).
 */
export const DISCARD_KEPT_DRAFT_TITLE = 'Discard the kept draft?'
export const KEEP_DRAFT_DESCRIPTION = 'Escape leaves the composer. The draft stays on the issue list, marked Draft, and the region foot reads Resume draft.'

export const IMAGES_AFTER_POSTING_REASON = 'Images can be added after posting.'

/** IMAGES is never required, and says so beside the cell. */
const IMAGES_OPTIONAL_HELP = 'Optional'

const TITLE_PLACEHOLDER = 'What is the issue about?'

/** The pin mark the 3D issue list draws before a pin line's words (`IssuePinFoot`'s glyph), before About's target. */
function PinTargetGlyph() {
  return <svg aria-hidden="true" className="mnt-viewer-issue-list__pin-glyph" fill="currentColor" focusable="false"
    viewBox="0 0 16 16">
    <path fillRule="evenodd" d="M8 1.4a4.3 4.3 0 0 0-4.3 4.3c0 3.1 4.3 8.9 4.3 8.9s4.3-5.8 4.3-8.9A4.3 4.3 0 0 0 8 1.4zm0 2.5a1.85 1.85 0 1 1 0 3.7 1.85 1.85 0 0 1 0-3.7z" />
  </svg>
}
const BODY_PLACEHOLDER = 'Add detail, @mention a collaborator, attach an image'

/**
 * The compose takeover (MNT Side Card v2 6C-a): ABOUT names the optional file
 * scope and is a chooser, never a remove. A file-independent saved revision
 * omits ABOUT entirely. KIND is the four small tabs; TITLE and BODY are the
 * sheet's input and textarea; IMAGES is the dashed add cell.
 * The foot carries the image hit, Cancel and Post. Post is always pressable
 * and dead only while it runs: a press with a kind, a title or a body still
 * missing says which one, in the composer's line, and puts the caret in it.
 * A pin placed in the viewer is an Issue of its own, so the composer holds
 * none (R126).
 */
export function SideCardComposeTakeover({
  files,
  initial,
  mentionPeople,
  viewerId,
  onClose,
  onDiscardDraft,
  onKeepDraft,
  onPost,
  publication,
  onComplete,
  pinTarget = null,
  onDraftPresentationChange,
  onRemoveImageIntent,
  onUploadImage,
}: SideCardComposeTakeoverProps) {
  const ids = useId()
  const aboutLabelId = `${ids}-about`
  const aboutValueId = `${ids}-about-value`
  const kindLabelId = `${ids}-kind`
  const titleId = `${ids}-title`
  const bodyId = `${ids}-body`
  const imagesLabelId = `${ids}-images`
  const guardTitleId = `${ids}-guard-title`
  const guardDescriptionId = `${ids}-guard-description`

  // ABOUT is pre-filled with the file the composer was opened about (6C-c),
  // else the revision's model, else its first file.
  const [fileVersionId, setFileVersionId] = useState<string | null>(() => {
    const wanted = initial?.fileVersionId
    if (wanted && files.some((file) => file.fileVersionId === wanted)) return wanted
    return files.find((file) => file.role === 'model')?.fileVersionId
      ?? files[0]?.fileVersionId
      ?? null
  })
  const [kind, setKind] = useState<MasterNodeTreeIssueKind | null>(initial?.kind ?? null)
  const [severity, setSeverity] = useState<IssuePinSeverityWire | null>(initial?.severity ?? null)
  const [title, setTitle] = useState(initial?.title ?? '')
  const [body, setBody] = useState(initial?.body ?? '')
  useEffect(() => {
    onDraftPresentationChange?.({ title, severity })
  }, [onDraftPresentationChange, severity, title])
  // An image sent again after the raise landed: the composer is busy for
  // that too, though the Issue itself is already in.
  const [uploadingImage, setUploadingImage] = useState(false)
  const [operationId] = useState(() => initial?.operationId ?? crypto.randomUUID())
  const [images, setImages] = useState<readonly IssueImageIntent[]>(initial?.images ?? [])
  const [imageRefusal, setImageRefusal] = useState<string | null>(null)
  const [missingField, setMissingField] = useState<ComposeMissingField | null>(null)
  const [postedIssueId, setPostedIssueId] = useState<string | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const kindGroupRef = useRef<HTMLDivElement>(null)
  const keepDraftRef = useRef<HTMLButtonElement>(null)
  // One controller per image in flight: a removed thumbnail stops its own
  // bytes, and an unmounted composer stops all of them (code 17).
  const uploadAborts = useRef(new Map<string, AbortController>())
  useEffect(() => {
    const inFlight = uploadAborts.current
    return () => {
      for (const controller of inFlight.values()) controller.abort()
      inFlight.clear()
    }
  }, [])
  /**
   * The raise is a command like every other verb of the side card (G5 fix
   * 1): the composer's own identity is held across its retries, the pending
   * flag stops a second press, and the refusal reads its §6 line under the
   * foot, where the same button sends it again (principle 13).
   */
  const raise = useIssueCommand('raise', async () => {
    if (publication) {
      const created = await publication.publish({
        title: title.trim(),
        body: body.trim(),
        issueType: kind!,
        severity: severity!,
        fileVersionId,
        operationId,
        mentions: mention.mentions,
      }, images.map((image) => image.file))
      if (created?.issueId) onComplete?.()
      return
    }
    const created = postedIssueId
      ? { issueId: postedIssueId }
      : await onPost!({
          title: title.trim(),
          body: body.trim(),
          issueType: kind!,
          severity: severity!,
          fileVersionId,
          operationId,
          mentions: mention.mentions,
        })
    const issueId = created?.issueId ?? null
    if (!issueId || images.length === 0 || !onUploadImage) {
      onComplete?.()
      return
    }
    setPostedIssueId(issueId)
    await uploadPostedImages(issueId)
  })
  const publicationBusy = publication?.record?.status === 'publishing'
  const submitting = raise.pending || uploadingImage || publicationBusy
  const publicationLocked = Boolean(publication?.record
    && publication.record.status !== 'definite_noncommit')
  const editingDisabled = submitting || publicationLocked
  const unresolvedPublication = publication?.record?.status === 'unresolved'
  const error = raise.line ?? publication?.record?.error ?? null
  // BODY takes an "@" like the two comment fields; the post carries the
  // people its text still names (R122, R248).
  const mention = useMentionField({
    disabled: editingDisabled || Boolean(postedIssueId),
    initialRecords: initial?.mentions,
    onChange: setBody,
    people: mentionPeople,
    value: body,
    viewerId,
  })

  const file = files.find((candidate) => candidate.fileVersionId === fileVersionId) ?? null
  // Once the Issue is posted there is no draft: what is left in the composer
  // is its images, which have their own remove and whose reservations are
  // released when the composer leaves (code 16).
  const posted = Boolean(postedIssueId)
  // Only typed words make a draft: a chosen kind or file alone is nothing to
  // keep, so Cancel and Escape close without a guard (7B-b).
  // A 3D pin's publication (5.3) asks once there is typed text or a publication under way (P1A cell A5).
  const typed = Boolean(title.trim() || body.trim() || images.length)
  const hasDraft = publication ? pinTarget === null || typed || Boolean(publication.record)
    : !posted && Boolean(title.trim() || body.trim() || images.length || severity)
  const missing: ComposeMissingField | null = !kind
    ? 'kind'
    : !severity
      ? 'severity'
    : !title.trim()
      ? 'title'
      : !body.trim()
        ? 'body'
        : null
  // The named field is still empty, so the line still stands; filling it
  // takes the line away with no second press.
  const shownMissing = missingField && missingField === missing ? missingField : null
  const postLine = error ?? (shownMissing ? POST_MISSING_LINES[shownMissing] : null)

  // The guard (7C-a): a window over the composer on a scoped dim, asked by
  // the composer's own Cancel, Escape and back hit, and by any transition the
  // card guards (a tab switch, a layer, closing). Keep as draft hands the
  // draft to the caller; Discard clears it; both leave the composer.
  const { registerDraftGuard, registerDraftSubmit } = useContext(MasterNodeTreeSideCardDraftGuardContext)
  const [guardOpen, setGuardOpen] = useState(false)
  const pendingLeaves = useRef<Array<(allowed: boolean) => void>>([])
  const askToKeep = useCallback((): Promise<boolean> => {
    if (!hasDraft) return Promise.resolve(true)
    return new Promise((resolve) => {
      pendingLeaves.current.push(resolve)
      setGuardOpen(true)
    })
  }, [hasDraft])
  useEffect(() => registerDraftGuard(askToKeep), [askToKeep, registerDraftGuard])
  useEffect(() => () => {
    // An unmounted composer has nothing left to guard.
    for (const resolve of pendingLeaves.current.splice(0)) resolve(true)
  }, [])
  useEffect(() => {
    if (!publication || !hasDraft) return undefined
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasDraft, publication])
  /**
   * Every image the Issue has not taken gives its reservation back: the
   * composer is leaving, so nothing is left PENDING for nobody (code 16).
   */
  const releasePendingImages = () => {
    if (publication) return
    if (!postedIssueId) return
    for (const image of images) {
      if (image.state === 'uploaded') continue
      uploadAborts.current.get(image.id)?.abort()
      uploadAborts.current.delete(image.id)
      void onRemoveImageIntent?.({
        issueId: postedIssueId,
        messageId: null,
        operationId: image.operationId,
        ...(image.attachmentId ? { attachmentId: image.attachmentId } : {}),
      })
    }
  }
  const finishLeave = () => {
    setGuardOpen(false)
    for (const resolve of pendingLeaves.current.splice(0)) resolve(true)
  }
  const keepComposer = () => {
    if (unresolvedPublication) {
      // Clear only the visible composer/temporary geometry. A host transition
      // waiting on this guard still performs its own navigation after the
      // pending request has been retained.
      publication!.keepPendingAndLeave(pendingLeaves.current.length === 0)
      finishLeave()
      return
    }
    releasePendingImages()
    onKeepDraft({
      kind,
      severity,
      title,
      body,
      fileVersionId,
      operationId,
      images,
      mentions: mention.records,
    })
    finishLeave()
  }
  const discardComposer = async () => {
    if (publication) {
      const cancelled = await publication.cancel()
      if (!cancelled) {
        setImageRefusal('This publication could not be discarded yet. Try again.')
        return
      }
    } else releasePendingImages()
    onDiscardDraft()
    finishLeave()
  }
  /** Escape or the backdrop: the guard goes and the composer stays open. */
  const dismissGuard = () => {
    setGuardOpen(false)
    for (const resolve of pendingLeaves.current.splice(0)) resolve(false)
  }
  const requestClose = () => {
    if (!hasDraft) {
      releasePendingImages()
      onClose()
      return
    }
    setGuardOpen(true)
  }
  // The lab head's "‹ Issues" on a 3D screen is this form's back: it asks its own guard (5.8b; CC2).
  useIssueHeadBack(requestClose, { guarded: true })
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // A held Enter acts once (5.14): when it found Kind or Severity missing, focus moved to that group's first radio,
    // and its repeats must not pick it (a button clicks on Enter).
    if (event.key === 'Enter' && event.repeat && event.target instanceof Element
      && event.target.closest('[role="radio"]')) {
      event.preventDefault()
      return
    }
    if (event.key !== 'Escape' || event.defaultPrevented) return
    // The guard is up: Escape is the dialog's own dismiss, not the
    // composer's (smoothness 11).
    if (guardOpen) return
    // The ABOUT chooser closes itself on Escape; the composer stays.
    if (event.target instanceof Element && event.target.closest('[role="menu"]')) return
    event.preventDefault()
    event.stopPropagation()
    requestClose()
  }
  /** Post with something missing: the line, and the caret in the gap. */
  const showMissing = (field: ComposeMissingField) => {
    raise.clearLine()
    setMissingField(field)
    if (field === 'kind') {
      kindGroupRef.current?.querySelector<HTMLButtonElement>('[role="radio"]')?.focus()
      return
    }
    if (field === 'severity') {
      document.querySelector<HTMLButtonElement>('[aria-label="New issue"] [data-issue-severity] [role="radio"]')?.focus()
      return
    }
    const id = field === 'title' ? titleId : bodyId
    document.getElementById(id)?.focus()
  }
  /**
   * Post (Publish for a pin), whoever asks: the foot's button, Title's own Enter (its native submit), Body's Enter and,
   * for a pin's form, Enter over the viewer (card 5.14). A field missing says which on the form's line and puts the
   * caret there; a raise already out takes no second one (the command's own gate, read at the press).
   */
  const submit = () => {
    // A pick is what Enter means while the people menu is open.
    if (mention.open) return
    if (submitting) return
    if (missing || !kind) {
      if (missing) showMissing(missing)
      return
    }
    setMissingField(null)
    void raise.run()
  }
  const post = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit()
  }
  // A pin's form answers Enter over the viewer too (2.48's `host.submitDraft`, call 16): the screen around it holds the
  // latest Publish. The MNT side card's form hands nothing over (its card brings no register).
  const latestSubmit = useRef(submit)
  useLayoutEffect(() => { latestSubmit.current = submit })
  const pinForm = Boolean(publication)
  // In the commit that adds or removes the form, so a press never reaches a form already gone (5.14 review fix 3).
  useLayoutEffect(
    () => (pinForm ? registerDraftSubmit?.(() => latestSubmit.current()) : undefined),
    [pinForm, registerDraftSubmit],
  )
  /**
   * Body's keys (card 5.14; batch-1 R3 4A, R6 4A, R6 5A): Enter publishes as Post does, by the form's own rule, so a
   * field still missing, Body included, is named on the form's line and gets the caret. As in the reply box (DF16):
   * Shift+Enter and Alt+Enter keep the field's own new line and Cmd/Ctrl+Enter puts one at the caret. The people menu
   * takes Enter first (a pick). Nothing happens while an input method is composing, Enter that ends it included
   * (Safari's keyCode 229), or on a held Enter's repeats (as the lab's form, 2.48).
   */
  const caretAfterBreak = useRef<number | null>(null)
  useLayoutEffect(() => {
    const caret = caretAfterBreak.current
    if (caret === null) return
    caretAfterBreak.current = null
    const field = document.getElementById(bodyId)
    if (field instanceof HTMLTextAreaElement) field.setSelectionRange(caret, caret)
  }, [body, bodyId])
  const handleBodyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Before the people menu: Safari's Enter that ends a composition has isComposing false and keyCode 229.
    if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) return
    mention.fieldProps.onKeyDown(event)
    if (event.defaultPrevented || event.key !== 'Enter') return
    if (event.shiftKey || event.altKey) return
    event.preventDefault()
    if (event.metaKey || event.ctrlKey) {
      const field = event.currentTarget
      if (field.readOnly || field.disabled) return
      const start = field.selectionStart ?? field.value.length
      const end = field.selectionEnd ?? start
      caretAfterBreak.current = start + 1
      mention.fieldProps.onChange({
        target: { value: `${field.value.slice(0, start)}\n${field.value.slice(end)}`, selectionStart: start + 1 },
      })
      return
    }
    if (event.repeat) return
    submit()
  }
  /**
   * The images of an Issue that has just landed. Each row says where it is
   * as it goes, and the composer closes once every one of them is up.
   */
  async function uploadPostedImages(issueId: string) {
    const uploadOne = async (image: IssueImageIntent) => {
      const controller = new AbortController()
      uploadAborts.current.set(image.id, controller)
      setImages((current) => current.map((item) => item.id === image.id
        ? { ...item, state: 'uploading', error: null }
        : item))
      try {
        const attachment = await onUploadImage!({
          issueId,
          messageId: null,
          operationId: image.operationId,
          file: image.file,
          signal: controller.signal,
        })
        setImages((current) => current.map((item) => item.id === image.id
          ? { ...item, state: 'uploaded', attachmentId: attachment.attachment_id, error: null }
          : item))
        return true
      } catch (cause) {
        // A removed thumbnail aborted this one: its row is gone already.
        if (controller.signal.aborted) return false
        setImages((current) => current.map((item) => item.id === image.id
          ? {
              ...item,
              state: 'failed',
              error: cause instanceof Error ? cause.message : 'Could not upload this image.',
            }
          : item))
        return false
      } finally {
        uploadAborts.current.delete(image.id)
      }
    }
    const candidates = images.filter((image) => image.state === 'ready' || image.state === 'failed')
    const results = await Promise.all(candidates.map(uploadOne))
    if (results.every(Boolean)) onComplete?.()
  }

  const presentedImages = publication?.record
    ? images.map((image) => {
        const staged = publication.record!.preparation.files.find((candidate) => candidate.file === image.file)
        if (!staged) return image
        return {
          ...image,
          state: staged.state === 'uploading' || staged.state === 'hashing'
            ? 'uploading' as const
            : staged.state === 'ready'
              ? 'uploaded' as const
              : staged.state === 'failed'
                ? 'failed' as const
                : 'ready' as const,
          error: staged.error,
          ...(staged.stageFileId ? { attachmentId: staged.stageFileId } : {}),
        }
      })
    : images

  return (
    <section
      aria-label="New issue"
      className="k-mnt-takeover k-mnt-side-card__compose"
      onKeyDown={handleKeyDown}
    >
      <div className="k-mnt-side-card__compose-stage" inert={guardOpen || undefined}>
        <TakeoverHeader
          autoFocusBack={false}
          backLabel="Back to issues"
          onBack={requestClose}
          title="New issue"
        />
        <form className="k-mnt-side-card__compose-form" onSubmit={(event) => { void post(event) }}>
          <div className="k-mnt-takeover__body k-mnt-side-card__compose-body">
            {files.length > 0 ? (
              <div className="k-mnt-side-card__field">
                <span className="k-mnt-side-card__rail-label" id={aboutLabelId}>About</span>
                {file && pinTarget !== null ? (
                  <>
                    <span
                      aria-labelledby={`${aboutLabelId} ${aboutValueId}`}
                      className="k-mnt-side-card__badge"
                    >
                      <KyumiIcon aria-hidden="true" name={file.role === 'model' ? 'part' : 'drawing'} />
                      <span id={aboutValueId}>{file.fileName}</span>
                    </span>
                    <span className="k-mnt-side-card__field-help k-mnt-side-card__pin-target">
                      <PinTargetGlyph />
                      {pinTarget}
                    </span>
                  </>
                ) : file ? (
                  <KyumiMenu>
                    <KyumiMenuTrigger
                      aria-labelledby={`${aboutLabelId} ${aboutValueId}`}
                      className="k-mnt-side-card__badge k-mnt-side-card__badge--hit"
                      type="button"
                    >
                      <KyumiIcon aria-hidden="true" name={file.role === 'model' ? 'part' : 'drawing'} />
                      <span id={aboutValueId}>{file.fileName}</span>
                    </KyumiMenuTrigger>
                    <KyumiMntMenuContent align="start" aria-label="About">
                      {files.map((candidate) => {
                        const current = candidate.fileVersionId === fileVersionId
                        return (
                          <KyumiMenuItem
                            aria-current={current ? 'true' : undefined}
                            disabled={editingDisabled}
                            key={candidate.fileVersionId}
                            onClick={() => {
                              if (candidate.fileVersionId === fileVersionId) return
                              setFileVersionId(candidate.fileVersionId)
                            }}
                          >
                            <KyumiIcon
                              aria-hidden="true"
                              name={candidate.role === 'model' ? 'part' : 'drawing'}
                            />
                            <span>{candidate.fileName}</span>
                            {current ? (
                              <KyumiIcon
                                aria-hidden="true"
                                className="k-mnt-side-card__menu-tick"
                                name="check"
                              />
                            ) : null}
                          </KyumiMenuItem>
                        )
                      })}
                    </KyumiMntMenuContent>
                  </KyumiMenu>
                ) : null}
              </div>
            ) : null}

            {/* E3: the required marks show while a field is unmet and go
                once it is filled (a kind or severity picked, a title or body
                with more than spaces); they come back when it is emptied. */}
            <div className="k-mnt-side-card__field">
              <TaskFieldLabel id={kindLabelId} label="Kind" note="(pick below)" required={!kind} />
              <div
                aria-labelledby={kindLabelId}
                aria-required="true"
                className="k-mnt-side-card__kind-tabs k-mnt-side-card__ink-tabs"
                ref={kindGroupRef}
                role="radiogroup"
              >
                {MASTER_NODE_TREE_ISSUE_KINDS.map((candidate) => (
                  <button
                    aria-checked={kind === candidate}
                    className="k-mnt-side-card__kind-tab"
                    disabled={editingDisabled}
                    key={candidate}
                    onClick={() => setKind(candidate)}
                    role="radio"
                    type="button"
                  >
                    <IssueKindGlyph kind={candidate} />
                    {issueKindLabel(candidate)}
                  </button>
                ))}
              </div>
            </div>

            <IssueSeverityChoice disabled={editingDisabled} onChange={setSeverity} required tone value={severity} />

            <div className="k-mnt-side-card__field">
              <TaskFieldLabel htmlFor={titleId} label="Title" required={!title.trim()} />
              <input
                aria-required="true"
                autoFocus
                className="k-input k-mnt-side-card__compose-input"
                disabled={editingDisabled && !unresolvedPublication}
                id={titleId}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={TITLE_PLACEHOLDER}
                readOnly={unresolvedPublication}
                value={title}
              />
            </div>

            <div className="k-mnt-side-card__field">
              <TaskFieldLabel htmlFor={bodyId} label="Body" required={!body.trim()} />
              <div className="k-mnt-side-card__mention-anchor">
                <textarea
                  aria-required="true"
                  className="k-input k-mnt-side-card__compose-textarea"
                  id={bodyId}
                  placeholder={BODY_PLACEHOLDER}
                  value={body}
                  {...mention.fieldProps}
                  onKeyDown={handleBodyKeyDown}
                  disabled={editingDisabled && !unresolvedPublication}
                  readOnly={unresolvedPublication}
                />
                {mention.tokens}
                {mention.menu}
              </div>
            </div>

            <div className="k-mnt-side-card__field">
              <span className="k-mnt-side-card__rail-label" id={imagesLabelId}>Images</span>
              <IssueImageQueue
                addDisabled={Boolean(postedIssueId)
                  || (publication ? publicationLocked : !onUploadImage)}
                disabled={submitting}
                inputRef={imageInputRef}
                intents={presentedImages}
                onRefuse={setImageRefusal}
                onAdd={(filesToAdd) => setImages((current) => [
                  ...current,
                  ...filesToAdd.map((image) => ({
                    id: crypto.randomUUID(),
                    operationId: crypto.randomUUID(),
                    file: image,
                    state: 'ready' as const,
                    error: null,
                  })),
                ])}
                onRemove={(image) => {
                  if (publicationLocked) {
                    void publication!.removeImage(image.file).then((removed) => {
                      if (removed) {
                        setImages((current) => current.filter((item) => item.file !== image.file))
                        setImageRefusal(null)
                      } else setImageRefusal('This staged image could not be removed yet. Try again.')
                    })
                    return
                  }
                  // Removable at every stage: waiting, uploading, uploaded
                  // and failed. Mid-flight the bytes stop first, then the
                  // reservation is cancelled (code 17, smoothness 17).
                  uploadAborts.current.get(image.id)?.abort()
                  uploadAborts.current.delete(image.id)
                  if (postedIssueId) {
                    void onRemoveImageIntent?.({
                      issueId: postedIssueId,
                      messageId: null,
                      operationId: image.operationId,
                      ...(image.attachmentId ? { attachmentId: image.attachmentId } : {}),
                    })
                  }
                  setImages((current) => current.filter((item) => item.id !== image.id))
                }}
                onRetry={publication && publication.record ? () => {
                  if (!submitting) void raise.run()
                } : postedIssueId && onUploadImage ? async (image) => {
                  setUploadingImage(true)
                  setImages((current) => current.map((item) => item.id === image.id
                    ? { ...item, state: 'uploading', error: null }
                    : item))
                  try {
                    const attachment = await onUploadImage({
                      issueId: postedIssueId,
                      messageId: null,
                      operationId: image.operationId,
                      file: image.file,
                    })
                    setImages((current) => current.map((item) => item.id === image.id
                      ? { ...item, state: 'uploaded', attachmentId: attachment.attachment_id, error: null }
                      : item))
                    if (!images.some((item) => item.id !== image.id && item.state === 'failed')) onComplete?.()
                  } catch (cause) {
                    setImages((current) => current.map((item) => item.id === image.id
                      ? {
                          ...item,
                          state: 'failed',
                          error: cause instanceof Error ? cause.message : 'Could not upload this image.',
                        }
                      : item))
                  } finally {
                    setUploadingImage(false)
                  }
                } : undefined}
              />
              <span className="k-mnt-side-card__field-help">{IMAGES_OPTIONAL_HELP}</span>
              {!publication && !onUploadImage ? (
                <span className="k-mnt-side-card__field-help">{IMAGES_AFTER_POSTING_REASON}</span>
              ) : null}
              {imageRefusal ? (
                <p className="k-mnt-side-card__action-reason" role="alert">{imageRefusal}</p>
              ) : null}
            </div>

            {postLine ? (
              <p className="k-mnt-side-card__action-reason" role="alert">{postLine}</p>
            ) : null}
          </div>

          <footer className="k-mnt-side-card__compose-foot">
            <KyumiIconButton
              aria-disabled={!publication && !onUploadImage ? 'true' : undefined}
              className="k-mnt-side-card__hit k-mnt-side-card__compose-image"
              label="Add image"
              onClick={() => {
                if (publication || onUploadImage) imageInputRef.current?.click()
              }}
              title={!publication && !onUploadImage ? IMAGES_AFTER_POSTING_REASON : undefined}
            >
              <ImageGlyph />
            </KyumiIconButton>
            <span className="k-mnt-side-card__compose-actions">
              {/* Dead only while the raise itself is out. Once the Issue
                  exists, leaving is allowed even with pictures still
                  uploading: their bytes stop and their reservations go
                  back (code 16, code 17). */}
              <KyumiButton
                className="k-mnt-side-card__compose-cancel"
                disabled={submitting && !posted}
                onClick={requestClose}
                variant="ghost"
              >
                Cancel
              </KyumiButton>
              {/* Post is dead only while it is running: a missing field is
                  said in a line, never in a grey button (smoothness 7). */}
              <KyumiButton
                aria-keyshortcuts="Enter"
                className="k-mnt-side-card__compose-post"
                disabled={submitting}
                type="submit"
                variant="primary"
              >
                {publication?.record?.status === 'unresolved' ? 'Retry' : publication ? 'Publish' : 'Post'}
              </KyumiButton>
            </span>
          </footer>
        </form>
      </div>
      {/* The guard on the side card's own compact confirm recipe, the one
          Delete and Remove file use (R278, principle 12, smoothness 11): it
          brings the focus trap and the dismiss with it, so Tab stays inside
          and Escape means "go back to the composer", not "keep". Focus
          lands on Keep as draft and returns to whatever asked. */}
      <Dialog open={guardOpen} onOpenChange={(open) => { if (!open) dismissGuard() }}>
        <KyumiMntDialogContent
          aria-describedby={guardDescriptionId}
          aria-labelledby={guardTitleId}
          className="k-mnt-compact-dialog"
          initialFocus={keepDraftRef}
          role="alertdialog"
          showCloseButton={false}
        >
          <DialogHeader className="k-mnt-compact-dialog__header">
            <DialogTitle className="k-mnt-compact-dialog__title" id={guardTitleId}>
              {publication
                ? unresolvedPublication ? 'Publication outcome unknown' : 'Discard this issue?'
                : KEEP_DRAFT_TITLE}
            </DialogTitle>
            <DialogDescription
              className="k-mnt-compact-dialog__subtitle"
              id={guardDescriptionId}
            >
              {publication
                ? unresolvedPublication
                  ? 'Creation may have succeeded. Stay here, or keep it pending and leave so the same request can be reconciled later.'
                  : 'Continue keeps the composer open. Discard cancels its unadopted upload stage and clears the temporary pin.'
                : KEEP_DRAFT_DESCRIPTION}
            </DialogDescription>
          </DialogHeader>
          <footer className="k-mnt-compact-dialog__footer">
            <KyumiButton
              className="k-mnt-side-card__compose-cancel"
              onClick={() => { if (publication && unresolvedPublication) dismissGuard(); else void discardComposer() }}
              variant="ghost"
            >
              {publication ? unresolvedPublication ? 'Stay' : 'Discard' : 'Discard'}
            </KyumiButton>
            <KyumiButton
              className="k-mnt-side-card__compose-post"
              onClick={() => { if (publication && !unresolvedPublication) dismissGuard(); else keepComposer() }}
              ref={keepDraftRef}
              variant="primary"
            >
              {publication
                ? unresolvedPublication ? 'Keep pending and leave' : 'Continue'
                : 'Keep as draft'}
            </KyumiButton>
          </footer>
        </KyumiMntDialogContent>
      </Dialog>
    </section>
  )
}
