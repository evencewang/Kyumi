import { UPLOAD_FAILED_LINE } from './file-refusals'
import type { MasterNodeTreeSlotUpload } from '../slot-upload-store'

/** A 2D/3D slot's upload in words (11-files fix, item 3): its progress, then "Adding…", then its refusal. */
export function slotUploadLine(upload: MasterNodeTreeSlotUpload): string {
  if (upload.status === 'uploading') return `Uploading · ${upload.percent}%`
  if (upload.status === 'saving') return 'Adding…'
  return upload.error ?? UPLOAD_FAILED_LINE
}
