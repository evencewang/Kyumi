import { useRef, useState, type CSSProperties, type DragEvent } from 'react'

import { KyumiButton } from '@/components/ui/kyumi-actions'
import { KyumiIcon } from '@/design-system'

import { fileSizeLabel } from '../lib/files'
import { relatedClassificationLabel } from '../lib/related'
import type { MasterNodeTreeRelatedUploadBatch } from '../use-master-node-tree-related-upload-batch'
import type { MasterNodeTreeRelatedClassification } from '../types'
import { TakeoverHeader } from './SideCardTakeovers'

const CLASSIFICATIONS: readonly MasterNodeTreeRelatedClassification[] = [
  'analysis', 'test', 'datasheet', 'photo', 'document', 'others',
]

function rowStatus(item: MasterNodeTreeRelatedUploadBatch['items'][number]): string {
  if (item.status === 'queued') return fileSizeLabel(item.sizeBytes)
  if (item.status === 'uploading') {
    return `Uploading · ${fileSizeLabel(item.bytesSent)} of ${fileSizeLabel(item.sizeBytes)}`
  }
  if (item.status === 'associating' || item.status === 'awaiting-arrival') return 'Adding to Related…'
  if (item.status === 'complete') return `${fileSizeLabel(item.sizeBytes)} · uploaded`
  return item.error ?? 'Upload could not be completed.'
}

export function SideCardRelatedUploadTakeover({
  batch,
  classify = true,
  onBack,
}: {
  batch: MasterNodeTreeRelatedUploadBatch
  /** False on a draft: its related rows keep no classification. */
  classify?: boolean
  onBack: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const failed = batch.items.filter((item) => (
    item.status === 'upload-failed' || item.status === 'associate-failed'
  )).length
  const waiting = batch.items.some((item) => item.status === 'queued')
  const active = batch.items.some((item) => (
    item.status === 'uploading'
    || item.status === 'associating'
    || item.status === 'awaiting-arrival'
  ))
  const settled = batch.total > 0 && !waiting && !active
  const heading = batch.total === 0
    ? null
    : `${batch.completed} of ${batch.total} uploaded${
      settled && failed > 0
        ? ` · ${failed} could not be uploaded`
        : !batch.running && classify
          ? ' · guessed types, correct any before uploading'
          : ''
    }`

  const addFiles = (files: FileList | null) => {
    if (files?.length) batch.add([...files])
  }
  const takeDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setDragging(false)
    addFiles(event.dataTransfer.files)
  }

  return (
    <section aria-label="Upload related files" className="k-mnt-takeover">
      <TakeoverHeader
        autoFocusBack
        backLabel="Back to Files"
        onBack={onBack}
        title="Upload files"
      />
      <div className="k-mnt-takeover__body k-mnt-side-card__upload-takeover">
        <input
          // A related file may be of any type (R336): the picker offers them
          // all and the preflight refuses the names that may not be kept.
          aria-label="Choose related files"
          className="k-mnt-side-card__file-input"
          multiple
          onChange={(event) => {
            addFiles(event.currentTarget.files)
            event.currentTarget.value = ''
          }}
          ref={inputRef}
          type="file"
        />
        {batch.total === 0 ? (
          <button
            className="k-mnt-side-card__dropzone"
            data-active={dragging || undefined}
            onClick={() => inputRef.current?.click()}
            onDragEnter={(event) => { event.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={takeDrop}
            type="button"
          >
            <KyumiIcon aria-hidden="true" name="import" />
            <strong>{dragging ? 'Release to add files' : 'Drop files here'}</strong>
            <span>or click to browse · up to 200 MiB</span>
          </button>
        ) : (
          <>
            <div
              className="k-mnt-side-card__upload-list"
              data-active={dragging || undefined}
              onDragEnter={(event) => { event.preventDefault(); setDragging(true) }}
              onDragLeave={() => setDragging(false)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={takeDrop}
            >
              {heading ? (
                <p aria-live="polite" className="k-mnt-side-card__upload-summary" role="status">
                  {heading}
                </p>
              ) : null}
              {batch.items.map((item) => {
                const canClassify = classify && (item.status === 'queued' || item.status === 'upload-failed')
                const removable = item.status !== 'complete'
                return (
                  <div
                    className="k-mnt-side-card__upload-item"
                    data-status={item.status}
                    key={item.clientId}
                    style={{ '--k-upload-progress': `${item.percent}%` } as CSSProperties}
                  >
                    <span className="k-mnt-side-card__upload-item-copy">
                      <strong>{item.fileName}</strong>
                      <span>{rowStatus(item)}</span>
                    </span>
                    {item.status === 'uploading' ? (
                      <span
                        aria-label={`Upload progress for ${item.fileName}`}
                        aria-valuemax={100}
                        aria-valuemin={0}
                        aria-valuenow={item.percent}
                        className="sr-only"
                        role="progressbar"
                      />
                    ) : null}
                    {canClassify ? (
                      <select
                        aria-label={`Classification for ${item.fileName}`}
                        className="k-input"
                        onChange={(event) => batch.setClassification(
                          item.clientId,
                          event.target.value as MasterNodeTreeRelatedClassification,
                        )}
                        value={item.classification}
                      >
                        {CLASSIFICATIONS.map((classification) => (
                          <option key={classification} value={classification}>
                            {relatedClassificationLabel(classification)}
                          </option>
                        ))}
                      </select>
                    ) : item.status === 'uploading' ? (
                      <span className="k-mnt-side-card__count">{item.percent}%</span>
                    ) : item.status === 'complete' ? (
                      <KyumiIcon aria-label="Uploaded" name="check" />
                    ) : null}
                    {removable ? (
                      <span className="k-mnt-side-card__upload-item-actions">
                        {item.retryable ? (
                          <KyumiButton onClick={() => batch.retry(item.clientId)} variant="ghost">Retry</KyumiButton>
                        ) : null}
                        <KyumiButton onClick={() => batch.remove(item.clientId)} variant="ghost">Remove</KyumiButton>
                      </span>
                    ) : null}
                  </div>
                )
              })}
              {dragging ? <div className="k-mnt-side-card__drop-beat">Release to add more</div> : null}
            </div>
            <KyumiButton className="k-mnt-side-card__append-files" onClick={() => inputRef.current?.click()} variant="ghost">
              <KyumiIcon aria-hidden="true" name="plus" />
              Add more files
            </KyumiButton>
          </>
        )}
      </div>
      <footer className="k-mnt-side-card__takeover-foot k-mnt-side-card__upload-foot">
        <KyumiButton
          onClick={() => {
            batch.cancel()
            onBack()
          }}
          variant="ghost"
        >
          Cancel
        </KyumiButton>
        {settled ? (
          <KyumiButton onClick={onBack} variant="primary">Done</KyumiButton>
        ) : !batch.running ? (
          <KyumiButton disabled={batch.total === 0} onClick={batch.start} variant="primary">
            {batch.total === 0 ? 'Upload' : `Upload ${batch.total} ${batch.total === 1 ? 'file' : 'files'}`}
          </KyumiButton>
        ) : null}
      </footer>
    </section>
  )
}
