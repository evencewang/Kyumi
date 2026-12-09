/**
 * The commit window's uploads into its draft (03c-2), run by the host's slot
 * store and related batch: one row per file on its way, failed, or saving
 * onto the draft. A row goes once its file is a row of the draft.
 */
export interface UprevDraftUpload {
  key: string
  name: string
  kind: 'model' | 'drawing' | 'related'
  /** The share sent while it uploads; null once the bytes are up or it failed. */
  percent: number | null
  status: 'uploading' | 'saving' | 'failed'
  error: string | null
  /** Sends a failed one again; null when the same file would meet the same refusal. */
  retry: (() => void) | null
  /** Stops one on its way, or takes a failed one's row away. */
  cancel: () => void
}

export interface UprevDraftUploads {
  uploads: readonly UprevDraftUpload[]
  /**
   * Routes each file by its type: a STEP the model, a PDF, PNG or JPG the
   * drawing, anything else a related file. Answers the line of a refusal
   * (related files the viewer cannot add), or null.
   */
  choose: (files: readonly File[]) => string | null
  /** Adds files as related rows whatever their type (the related tile's chooser); a refusal's line, or null. */
  chooseRelated: (files: readonly File[]) => string | null
  /** Why related files cannot be added now; null while they can. */
  relatedDisabledReason: string | null
}
