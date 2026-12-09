import { useEffect, useRef, type RefObject } from 'react'

import { KyumiButton, KyumiIconButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'
import {
  THREAD_ATTACHMENT_MAX_FILE_BYTES,
  threadAttachmentMimeType,
} from '@/features/_shared'
import { ImageGlyph } from './SideCardGlyphs'

export type IssueImageIntentState = 'ready' | 'uploading' | 'uploaded' | 'failed'

/** The three image types the upload accepts; every other file is refused here. */
const ISSUE_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

/**
 * The two refusals a picked file can carry, said in the composer before Post
 * is pressed rather than after the Issue exists (G4 fix 15, code 15). The
 * limits are the upload client's own: its image types, and its file ceiling.
 */
const ISSUE_IMAGE_TYPE_REFUSAL = 'Images only: PNG, JPEG or WebP.'
const ISSUE_IMAGE_SIZE_REFUSAL = 'That image is too large.'

function issueImageRefusal(file: File): string | null {
  const mimeType = threadAttachmentMimeType(file)
  if (!mimeType || !ISSUE_IMAGE_MIME_TYPES.has(mimeType)) return ISSUE_IMAGE_TYPE_REFUSAL
  if (file.size > THREAD_ATTACHMENT_MAX_FILE_BYTES) return ISSUE_IMAGE_SIZE_REFUSAL
  return null
}

export interface IssueImageIntent {
  id: string
  operationId: string
  file: File
  state: IssueImageIntentState
  error: string | null
  attachmentId?: string
}

function ImagePreview({ file }: { file: File }) {
  const imageRef = useRef<HTMLImageElement>(null)
  useEffect(() => {
    if (typeof URL.createObjectURL !== 'function') return undefined
    const nextUrl = URL.createObjectURL(file)
    if (imageRef.current) imageRef.current.src = nextUrl
    return () => {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(nextUrl)
    }
  }, [file])
  return <img ref={imageRef} alt="" />
}

export function IssueImageQueue({
  addDisabled,
  disabled,
  intents,
  inputRef,
  onAdd,
  onRefuse,
  onRemove,
  onRetry,
  showAdd = true,
}: {
  addDisabled?: boolean
  disabled?: boolean
  intents: readonly IssueImageIntent[]
  inputRef?: RefObject<HTMLInputElement | null>
  onAdd: (files: readonly File[]) => void
  /** The first refused file's line, or null once a pick is all images. */
  onRefuse?: (line: string | null) => void
  onRemove: (intent: IssueImageIntent) => void
  onRetry?: (intent: IssueImageIntent) => void
  showAdd?: boolean
}) {
  const localInputRef = useRef<HTMLInputElement>(null)
  const resolvedInputRef = inputRef ?? localInputRef
  return (
    <div className="k-mnt-side-card__image-queue">
      <input
        accept="image/*"
        aria-label="Choose images"
        className="sr-only"
        disabled={disabled || addDisabled}
        multiple
        onChange={(event) => {
          // A file the upload would refuse is refused here, in one line, and
          // never disappears in silence (code 15).
          const picked = [...(event.target.files ?? [])]
          const taken = picked.filter((file) => !issueImageRefusal(file))
          const refused = picked.map(issueImageRefusal).find(Boolean) ?? null
          if (taken.length > 0) onAdd(taken)
          onRefuse?.(refused)
          event.target.value = ''
        }}
        ref={resolvedInputRef}
        type="file"
      />
      {intents.map((intent) => intent.state === 'failed' ? (
        <div className="k-mnt-side-card__image-failure" key={intent.id} role="alert">
          <span className="k-mnt-side-card__image-failure-glyph"><ImageGlyph /></span>
          <span className="k-mnt-side-card__image-failure-copy">
            <strong>{intent.file.name}</strong>
            <span>{intent.error ?? 'Could not upload this image.'}</span>
          </span>
          <span className="k-mnt-side-card__image-failure-actions">
            {onRetry ? (
              <KyumiButton disabled={disabled} onClick={() => onRetry(intent)} variant="secondary">
                Retry
              </KyumiButton>
            ) : null}
            <KyumiButton onClick={() => onRemove(intent)} variant="ghost">
              Remove
            </KyumiButton>
          </span>
        </div>
      ) : (
        <div className="k-mnt-side-card__image-intent" key={intent.id}>
          <span className="k-mnt-side-card__image-preview">
            <ImagePreview file={intent.file} />
            {intent.state === 'uploading' ? <span className="k-mnt-loading" /> : null}
            {intent.state === 'uploaded' ? <KyumiIcon aria-hidden="true" name="check" /> : null}
          </span>
          <span className="k-mnt-side-card__image-name">{intent.file.name}</span>
          {/* The remove hit is there at every stage (smoothness 17, code 17):
              waiting, uploading, and once uploaded. Mid-flight it aborts the
              transfer and cancels the reservation through the caller. */}
          <KyumiIconButton
            label={`Remove ${intent.file.name}`}
            onClick={() => onRemove(intent)}
          >
            <KyumiIcon name="close" />
          </KyumiIconButton>
        </div>
      ))}
      {showAdd ? <button
        aria-disabled={disabled || addDisabled ? 'true' : undefined}
        aria-label="Add image"
        className="k-mnt-side-card__image-add"
        disabled={disabled || addDisabled}
        onClick={() => resolvedInputRef.current?.click()}
        title={addDisabled ? 'Images can be added after posting.' : undefined}
        type="button"
      >
        <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 16 16">
          <path d="M7.2 2.4h1.6v4.8h4.8v1.6H8.8v4.8H7.2V8.8H2.4V7.2h4.8z" />
        </svg>
      </button> : null}
    </div>
  )
}
