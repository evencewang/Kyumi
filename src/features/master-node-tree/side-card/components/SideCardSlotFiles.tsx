import { useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'

import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiMntDialogContent } from '@/components/ui/kyumi-mnt-overlays'
import { KyumiIcon } from '@/design-system'

import { REMOVE_FAILED_LINE } from '../lib/file-refusals'
import { slotUploadLine } from '../lib/slot-upload-line'
import type {
  MasterNodeTreeSlot,
  MasterNodeTreeSlotFiles,
  MasterNodeTreeSlotUpload,
} from '../use-master-node-tree-slot-files'

/**
 * A slot's file on its way up (the Related rows' look), drawn under the
 * slot's current file (11-files fix, item 3): progress with Cancel while it
 * runs, then its one line with Retry · Dismiss when it failed.
 */
export function SlotUploadRow({
  slot,
  slots,
  upload,
}: {
  slot: MasterNodeTreeSlot
  slots: MasterNodeTreeSlotFiles
  upload: MasterNodeTreeSlotUpload
}) {
  const failed = upload.status === 'failed'
  return (
    <div
      className="k-mnt-side-card__file-row k-mnt-side-card__upload-row"
      data-slot={slot}
      data-status={failed ? 'upload-failed' : upload.status}
      style={{ '--k-upload-progress': `${upload.percent}%` } as CSSProperties}
    >
      <span className="k-mnt-side-card__row-glyph">
        <KyumiIcon aria-hidden="true" name={slot === 'model' ? 'part' : 'drawing'} />
      </span>
      <span className="k-mnt-side-card__row-2l">
        <span className="k-mnt-side-card__row-label">{upload.fileName}</span>
        <span className="k-mnt-side-card__row-sub" role={failed ? 'alert' : undefined}>
          {slotUploadLine(upload)}
        </span>
      </span>
      {upload.status === 'uploading' ? (
        <span
          aria-label={`Upload progress for ${upload.fileName}`}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={upload.percent}
          className="sr-only"
          role="progressbar"
        />
      ) : null}
      <span className="k-mnt-side-card__upload-row-actions">
        {failed ? (
          <>
            {upload.retryable ? (
              <KyumiButton onClick={() => slots.retry(slot)} variant="ghost">Retry</KyumiButton>
            ) : null}
            <KyumiButton onClick={() => slots.dismiss(slot)} variant="ghost">Dismiss</KyumiButton>
          </>
        ) : (
          <KyumiButton aria-label={`Cancel ${upload.fileName}`} onClick={() => slots.cancel(slot)} variant="ghost">
            Cancel
          </KyumiButton>
        )}
      </span>
    </div>
  )
}

/**
 * Replace on a draft's model or drawing asks first (R37, R38): the draft
 * gets its own file and the revision it started from keeps its own. The
 * line typed is stored on the draft's row and seeds the Note step. Enter
 * replaces. It holds while the replace runs, closes when it lands, and on a
 * refusal keeps its one line and the typed line while Replace retries (R83);
 * Cancel and Escape stop it. A draft sent meanwhile turns it into the one
 * line with Close.
 */
export function ReplaceSlotConfirm({ slots }: { slots: MasterNodeTreeSlotFiles }) {
  const [line, setLine] = useState('')
  const lineRef = useRef<HTMLInputElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const confirm = slots.confirm
  if (!confirm) return null
  const noun = confirm.slot === 'model' ? 'model' : 'drawing'
  const running = confirm.status === 'running'
  const close = () => {
    setLine('')
    slots.cancelReplace()
  }
  const replace = () => {
    if (running || confirm.blocked) return
    slots.confirmReplace(line)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    replace()
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <KyumiMntDialogContent
        className="k-mnt-compact-dialog"
        initialFocus={confirm.blocked ? closeRef : lineRef}
        showCloseButton={false}
      >
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">Replace {confirm.currentName}?</DialogTitle>
          <DialogDescription className="k-mnt-compact-dialog__subtitle">
            This draft&apos;s {noun} is replaced. Rev {confirm.fromRevision} keeps its own.
          </DialogDescription>
        </DialogHeader>
        {confirm.blocked ? (
          <p className="k-mnt-compact-dialog__status" role="alert">{confirm.blocked}</p>
        ) : (
          <div className="k-mnt-compact-dialog__body">
            <label className="k-mnt-uprev-dialog__field">
              <span className="k-mnt-uprev-dialog__label">What changed? (optional)</span>
              <input
                className="k-mnt-uprev-dialog__input k-mnt-compact-dialog__input"
                disabled={running}
                maxLength={500}
                onChange={(event) => setLine(event.target.value)}
                onKeyDown={onKeyDown}
                ref={lineRef}
                value={line}
              />
            </label>
            {confirm.error ? (
              <p className="k-mnt-compact-dialog__error" role="alert">{confirm.error}</p>
            ) : null}
          </div>
        )}
        <footer className="k-mnt-compact-dialog__footer">
          {confirm.blocked ? (
            <KyumiButton onClick={close} ref={closeRef} variant="secondary">Close</KyumiButton>
          ) : (
            <>
              <KyumiButton onClick={close} variant="ghost">Cancel</KyumiButton>
              <KyumiButton disabled={running} onClick={replace} variant="primary">
                {running ? 'Replacing…' : `Replace ${noun}`}
              </KyumiButton>
            </>
          )}
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}

/**
 * Takes a file off the draft or off an open Revision 1, on the compact
 * remove recipe (R164, R223): the file and its versions stay in the project.
 * It holds, both buttons dead, while the remove runs; a refusal reads its
 * one line and the same button retries (principle 13).
 */
export function RemoveFileConfirm({
  fileName,
  from,
  onCancel,
  onConfirm,
}: {
  fileName: string
  /** "this draft", "Rev 1" or "Related". */
  from: string
  onCancel: () => void
  /** Rejects with the refusal's one line. */
  onConfirm: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : REMOVE_FAILED_LINE)
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
      <KyumiMntDialogContent
        className="k-mnt-compact-dialog k-mnt-remove-dialog"
        initialFocus={cancelRef}
        showCloseButton={false}
        tone="destructive"
      >
        <DialogHeader className="k-mnt-compact-dialog__header">
          <DialogTitle className="k-mnt-compact-dialog__title">Remove {fileName} from {from}?</DialogTitle>
          <DialogDescription className="sr-only">{fileName}</DialogDescription>
        </DialogHeader>
        {error ? <p className="k-mnt-compact-dialog__error" role="alert">{error}</p> : null}
        <footer className="k-mnt-compact-dialog__footer">
          <KyumiButton disabled={busy} onClick={onCancel} ref={cancelRef} variant="ghost">Cancel</KyumiButton>
          <KyumiButton disabled={busy} onClick={() => void confirm()} variant="danger">
            {busy ? 'Removing…' : 'Remove'}
          </KyumiButton>
        </footer>
      </KyumiMntDialogContent>
    </Dialog>
  )
}
