import { useRef, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'
import { cn } from '@/lib/utils'

import { fileGlyphName } from '../lib/file-glyph'
import type { WireFileType } from '../lib/file-type'
import { carriesFiles } from './files-zone-state'
import { ImageGlyph } from './ImageGlyph'

import './files-zone.css'

/**
 * The Files zone the create windows share (03c-1): New part / New
 * sub-assembly, the commit window and the New project window. Presentational
 * only; each caller keeps its own data (staged files, a draft's rows, a
 * project draft's uploads) and hands rows and callbacks in. The zone's root
 * carries `k-files-zone`, which scopes its CSS (`files-zone.css`) in any
 * window inside `.k-mnt-v1-9`.
 */

export type FilesZoneSlot = 'model' | 'drawing'

/** What the waiting half of the slot is still open to. */
const MISSING_SLOT_LABEL: Record<FilesZoneSlot, string> = {
  model: 'Add a model',
  drawing: 'Add a drawing',
}
/**
 * The types each half takes, as `initial-project-file.ts` accepts them: a STEP
 * model (.step .stp), a PDF or image drawing (.pdf .png .jpg .jpeg).
 */
const SLOT_TYPES_LINE: Record<FilesZoneSlot, string> = {
  model: 'STEP',
  drawing: 'PDF, PNG or JPG',
}
const EMPTY_ZONE_TYPES_LINE = 'STEP model · PDF, PNG or JPG drawing'
const PAIR_LABEL = 'Model and drawing'
const RELATED_LABEL = 'Related files (optional)'
const ADD_RELATED_LABEL = 'Add related files'

/**
 * The glyph a file row wears, read from the file itself through the shared
 * helper, so a name reads the same family everywhere. An image has a drawn
 * glyph rather than one from the set.
 */
export function FileRowGlyph({ fileName, fileType }: { fileName: string; fileType: WireFileType }) {
  const name = fileGlyphName({ fileName, fileType })
  return name ? (
    <KyumiIcon aria-hidden="true" className="k-uprev-window__row-glyph" name={name} />
  ) : (
    <span aria-hidden="true" className="k-uprev-window__row-glyph k-create-window__seat-glyph">
      <ImageGlyph />
    </span>
  )
}

/** A failed upload on its row: the line it reads and the press that tries again. */
export interface FilesZoneFailure {
  line: string | null
  retryLabel: string
  /** Null when the same file would meet the same refusal: no retry is drawn. */
  onRetry: (() => void) | null
}

/** One seated model or drawing. */
export interface FilesZoneSeat {
  key: string
  slot: FilesZoneSlot
  name: string
  fileType: WireFileType
  /** The tag at the right: the kind it took, or what its upload is doing. */
  meta: string
  /** An upload that failed, read on its row with its retry. */
  failure?: FilesZoneFailure | null
  /** The server named this one in a refusal. */
  rejected?: boolean
  glowing?: boolean
  /** While it uploads, the share sent (0-100) drawn as a 2px bar under the row. */
  progress?: number | null
  /** Takes the row off; null draws no remove (while it uploads). */
  onRemove: (() => void) | null
  removeDisabled?: boolean
}

/** One related file's row. */
export interface FilesZoneRelatedRow {
  key: string
  name: string
  fileType: WireFileType
  /** A word at the right (an upload's percent); null draws none. */
  meta?: string | null
  /** The kind menu at the right, for a window that keeps a kind. */
  kindMenu?: ReactNode
  failure?: (FilesZoneFailure & { meta: string }) | null
  rejected?: boolean
  glowing?: boolean
  progress?: number | null
  onRemove: (() => void) | null
  removeDisabled?: boolean
}

function RemoveButton({ name, onRemove, disabled }: { name: string; onRemove: () => void; disabled?: boolean }) {
  return (
    <button
      aria-label={`Remove ${name}`}
      className="k-uprev-window__remove"
      disabled={disabled}
      onClick={onRemove}
      type="button"
    >
      <KyumiIcon aria-hidden="true" name="close" />
    </button>
  )
}

/** The 2px bar a row draws while its file goes up (03c `.x-up`). */
function progressStyle(progress: number | null | undefined) {
  return progress === null || progress === undefined
    ? undefined
    : { '--k-files-zone-pct': `${Math.max(0, Math.min(100, progress))}%` } as CSSProperties
}

/**
 * A seated file reads as a short file row (5D-c), the up-rev row's own: the
 * glyph its name and type give it, the name, the kind it took, and the
 * remove. An upload reads its progress where the kind is, and a failed one
 * says so and tries again where it stands.
 */
function SeatRow({ seat }: { seat: FilesZoneSeat }) {
  const failed = Boolean(seat.failure)
  const uploading = seat.progress !== null && seat.progress !== undefined
  return (
    <div
      className={cn(
        'k-mnt-uprev-dialog__file-row k-uprev-window__row k-create-window__seat',
        (failed || seat.rejected) && 'is-rejected',
        seat.glowing && 'is-glowing',
        uploading && 'k-files-zone__uploading',
      )}
      style={progressStyle(seat.progress)}
    >
      {failed
        ? <AlertTriangle aria-hidden="true" className="k-uprev-window__row-glyph" />
        : <FileRowGlyph fileName={seat.name} fileType={seat.fileType} />}
      <span className="k-uprev-window__row-label k-create-window__seat-name" title={seat.name}>
        {seat.name}
      </span>
      {seat.failure ? (
        <>
          <span className="k-create-window__seat-line">{seat.failure.line}</span>
          {seat.failure.onRetry ? (
            <KyumiButton disabled={seat.removeDisabled} onClick={seat.failure.onRetry} variant="ghost">
              {seat.failure.retryLabel}
            </KyumiButton>
          ) : null}
        </>
      ) : (
        <span className="k-uprev-window__row-meta k-create-window__seat-tag">{seat.meta}</span>
      )}
      {seat.onRemove ? (
        <RemoveButton disabled={seat.removeDisabled} name={seat.name} onRemove={seat.onRemove} />
      ) : null}
    </div>
  )
}

/**
 * One row of the Related block (5E-b, 5E-c): the glyph, the name, a word or
 * the kind menu at the right, the remove cross. A failed one reads failed and
 * tries again where it stands.
 */
function RelatedRow({ row }: { row: FilesZoneRelatedRow }) {
  const uploading = row.progress !== null && row.progress !== undefined
  return (
    <div
      className={cn(
        'k-mnt-uprev-dialog__file-row k-uprev-window__row k-create-window__related-row',
        (row.failure || row.rejected) && 'is-rejected',
        row.glowing && 'is-glowing',
        uploading && 'k-files-zone__uploading',
      )}
      style={progressStyle(row.progress)}
    >
      <FileRowGlyph fileName={row.name} fileType={row.fileType} />
      <span className="k-uprev-window__row-label" title={row.name}>{row.name}</span>
      {row.meta ? <span className="k-uprev-window__row-meta">{row.meta}</span> : null}
      {row.kindMenu ?? null}
      {row.failure ? (
        <>
          <span className="k-uprev-window__row-meta">{row.failure.meta}</span>
          {row.failure.line ? <span className="k-create-window__seat-line">{row.failure.line}</span> : null}
          {row.failure.onRetry ? (
            <KyumiButton disabled={row.removeDisabled} onClick={row.failure.onRetry} variant="ghost">
              {row.failure.retryLabel}
            </KyumiButton>
          ) : null}
        </>
      ) : null}
      {row.onRemove ? (
        <RemoveButton disabled={row.removeDisabled} name={row.name} onRemove={row.onRemove} />
      ) : null}
    </div>
  )
}

export interface FilesZoneProps {
  /** The empty zone's title: "Drop a STEP model or drawing" (New part), "Drop a new model or drawing" (commit). */
  title: string
  /** Model first, then the drawing; empty draws the 220px zone. */
  seats: readonly FilesZoneSeat[]
  /** Files over the zone or its waiting row: it tints. The window takes the drop. */
  dragging: boolean
  onDraggingChange: (dragging: boolean) => void
  /** The zone and its chooser take nothing (busy, or no upload right). */
  disabled: boolean
  /** Why nothing can be uploaded, as the zone's title; undefined while uploads are allowed. */
  disabledReason?: string
  /** The chooser's accepted types. */
  accept: string
  onChoose: (files: FileList | null) => void
  /** One line at most under the zone: the latest pick's refusal. */
  line?: string | null
}

/**
 * The model-and-drawing half (02a, 03f W1): the 220 zone while nothing is in;
 * once a file is in, its row on top and the other kind waiting as one 32px
 * row. Clicking the zone or the waiting row opens the chooser.
 */
export function FilesZone({
  title,
  seats,
  dragging,
  onDraggingChange,
  disabled,
  disabledReason,
  accept,
  onChoose,
  line = null,
}: FilesZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const missing: FilesZoneSlot | null = seats.length !== 1
    ? null
    : seats[0]!.slot === 'model' ? 'drawing' : 'model'
  // The zone and the waiting half open the chooser and tint while files are
  // over them; the window takes the drop.
  const target = {
    onClick: () => inputRef.current?.click(),
    onDragEnter: (event: DragEvent<HTMLButtonElement>) => {
      if (carriesFiles(event) && !disabled) onDraggingChange(true)
    },
    onDragLeave: (event: DragEvent<HTMLButtonElement>) => {
      const to = event.relatedTarget
      if (to instanceof Node && event.currentTarget.contains(to)) return
      onDraggingChange(false)
    },
  }

  return (
    <div className="k-files-zone k-files-zone--slot">
      {seats.length === 0 ? (
        <button
          className={cn(
            'k-mnt-add-file-dialog__dropzone',
            'k-create-window__dropzone',
            'k-create-window__dropzone--empty',
            dragging && 'is-dragging',
          )}
          disabled={disabled}
          title={disabledReason}
          type="button"
          {...target}
        >
          <KyumiIcon aria-hidden="true" className="k-create-window__drop-glyph" name="import" />
          <span className="k-mnt-add-file-dialog__dropzone-copy">
            <strong>{dragging ? 'Release to add the file' : title}</strong>
            <span>
              {dragging ? EMPTY_ZONE_TYPES_LINE : (
                <>or <span className="k-create-window__browse">browse</span> · {EMPTY_ZONE_TYPES_LINE}</>
              )}
            </span>
          </span>
        </button>
      ) : (
        <div className="k-mnt-uprev-dialog__field">
          <span className="k-mnt-uprev-dialog__label">{PAIR_LABEL}</span>
          <div className="k-create-window__slots">
            <div className="k-uprev-window__rows">
              {seats.map((seat) => <SeatRow key={seat.key} seat={seat} />)}
            </div>
            {missing ? (
              <button
                className={cn(
                  'k-mnt-add-file-dialog__dropzone',
                  'k-create-window__dropzone',
                  'k-create-window__dropzone--rest',
                  dragging && 'is-dragging',
                )}
                disabled={disabled}
                title={disabledReason}
                type="button"
                {...target}
              >
                <KyumiIcon aria-hidden="true" name="plus" />
                <span>{MISSING_SLOT_LABEL[missing]}</span>
                {/* A space for the name read aloud; a flex box draws none. */}
                {' '}
                <span className="k-create-window__accept">{SLOT_TYPES_LINE[missing]}</span>
              </button>
            ) : null}
          </div>
        </div>
      )}
      <input
        accept={accept}
        aria-label="Choose a file"
        className="k-mnt-add-file-dialog__input"
        disabled={disabled}
        hidden
        multiple
        onChange={(event) => {
          onChoose(event.target.files)
          event.currentTarget.value = ''
        }}
        ref={inputRef}
        type="file"
      />
      {line ? <p className="k-mnt-uprev-dialog__field-error" role="alert">{line}</p> : null}
    </div>
  )
}

export interface FilesZoneRelatedProps {
  rows: readonly FilesZoneRelatedRow[]
  /** Files over the window: the tile grows into the zone that says what a release does (01c). */
  open: boolean
  disabled: boolean
  disabledReason?: string
  onChoose: (files: FileList | null) => void
  /** The picks the chooser refused (a type or size), one line each. */
  errors?: readonly string[]
}

/** The related block (R336, 01c): the rows, then the add tile with "or drop them here". */
export function FilesZoneRelated({
  rows,
  open,
  disabled,
  disabledReason,
  onChoose,
  errors = [],
}: FilesZoneRelatedProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="k-files-zone k-files-zone--related">
      <div className="k-mnt-uprev-dialog__field">
        <span className="k-mnt-uprev-dialog__label">{RELATED_LABEL}</span>
        <div className="k-uprev-window__rows">
          {rows.map((row) => <RelatedRow key={row.key} row={row} />)}
          {/* At rest the add tile; while files are over the window it grows into
              the zone that says what a release does (01c). */}
          <button
            className={cn('k-uprev-window__add k-create-window__related-tile', open && 'is-open')}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            title={disabledReason}
            type="button"
          >
            <span className="k-create-window__related-face">
              <KyumiIcon aria-hidden="true" name="plus" />
              {ADD_RELATED_LABEL}
              <span aria-hidden="true" className="k-create-window__related-hint">or drop them here</span>
            </span>
            <span aria-hidden="true" className="k-create-window__related-zone">
              <strong>Release to add them</strong>
              <span>as related files</span>
            </span>
          </button>
        </div>
        <input
          aria-label="Choose related files"
          className="k-mnt-add-file-dialog__input"
          disabled={disabled}
          hidden
          multiple
          onChange={(event) => {
            onChoose(event.target.files)
            event.currentTarget.value = ''
          }}
          ref={inputRef}
          type="file"
        />
        {errors.map((error) => (
          <p className="k-mnt-uprev-dialog__field-error" key={error} role="alert">{error}</p>
        ))}
      </div>
    </div>
  )
}
