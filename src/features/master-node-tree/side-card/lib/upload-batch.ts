import {
  MAX_PROJECT_FILE_UPLOAD_BYTES,
  PROJECT_FILE_UPLOAD_TOO_LARGE_MESSAGE,
  getProjectPermissionReason,
} from '@/features/_shared'

import type { MasterNodeTreeRelatedClassification } from '../types'

/** Fixed by the approved frames: two uploads active, later rows wait. */
export const MASTER_NODE_TREE_RELATED_UPLOAD_CONCURRENCY = 2

/**
 * A related file may be of any type at all (R336), so what is listed is what
 * may NOT be kept: a file that runs, one a browser would run from the storage
 * origin, or one with no extension to say what it is. The server's own list,
 * `BLOCKED_FILE_EXTENSIONS` in `app/repositories/files.py`, kept in step with
 * it so a file is refused where the person is rather than after the upload.
 *
 * The extension decides, never the MIME type: a spoofed `.exe` stays refused
 * whatever it says it is.
 */
const RELATED_UPLOAD_BLOCKED_EXTENSIONS: readonly string[] = [
  // Runs on Windows
  '.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.dll', '.hta', '.lnk',
  '.reg', '.vbs', '.vbe', '.jse', '.wsf', '.ps1',
  // Runs on a Mac or a Linux box, or installs something that does
  '.sh', '.command', '.app', '.dmg', '.pkg', '.deb', '.rpm', '.apk',
  // Runs in a browser from the storage origin
  '.js', '.mjs', '.jar', '.html', '.htm', '.xhtml', '.shtml', '.mhtml',
  '.svg', '.svgz',
]

/** What the Files region says about a name it may not keep (R336, §6). */
export const RELATED_UPLOAD_BLOCKED_MESSAGE = "That file type can't be added."

export interface MasterNodeTreeRelatedUploadPreflight {
  ok: boolean
  error: string | null
}

/**
 * The pure per-item preflight: the existing shared app-wide size limit (the
 * real one, not any illustrative mockup number) and the block list above. A
 * refused file becomes a remove-only row; the batch never starts an upload
 * for it.
 *
 * The name is trimmed and its suffix trimmed again, as the server does it:
 * "payload.exe " lands on disk as `payload.exe` on both Windows and macOS.
 */
export function relatedUploadPreflight(
  file: { name: string; size: number },
): MasterNodeTreeRelatedUploadPreflight {
  if (file.size > MAX_PROJECT_FILE_UPLOAD_BYTES) {
    return { ok: false, error: PROJECT_FILE_UPLOAD_TOO_LARGE_MESSAGE }
  }
  const name = file.name.trim()
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot).trim().toLowerCase() : ''
  if (!extension || RELATED_UPLOAD_BLOCKED_EXTENSIONS.includes(extension)) {
    return { ok: false, error: RELATED_UPLOAD_BLOCKED_MESSAGE }
  }
  return { ok: true, error: null }
}

export type MasterNodeTreeRelatedUploadItemStatus =
  | 'queued'
  | 'uploading'
  | 'associating'
  | 'awaiting-arrival'
  | 'complete'
  | 'upload-failed'
  | 'associate-failed'

/**
 * One row of the persistent Related upload batch: headless state only, the
 * visible takeover draws from it. `file` stays on the item so the Files
 * region handoff can present name/size and the retry can replay the exact
 * bytes.
 */
export interface MasterNodeTreeRelatedUploadItem {
  clientId: string
  file: File
  fileName: string
  /** The total byte count of the file; the denominator of `percent`. */
  sizeBytes: number
  classification: MasterNodeTreeRelatedClassification
  status: MasterNodeTreeRelatedUploadItemStatus
  /** Bytes the signed transfer has confirmed; `sizeBytes` is the total. */
  bytesSent: number
  /** 0..100 integer projection of the confirmed transfer. */
  percent: number
  error: string | null
  /** A canceled item is gone; only failed rows stay retryable. */
  retryable: boolean
  /** Durable project-file identity once the upload lands. */
  fileId: string | null
  fileVersionId: string | null
}

/**
 * The Related presentation authority (#64), projected by the host from the
 * backend-owned effective permissions. Failing closed is the only rule: an
 * unknown or loading permission state is no authority at all.
 */
export interface MasterNodeTreeRelatedAuthority {
  canUploadAndAssociate: boolean
  uploadDisabledReason: string | null
  canRemove: boolean
  removeDisabledReason: string | null
}

/** The fail-closed authority the data hook applies when a host projects none. */
export const RELATED_AUTHORITY_UNAVAILABLE_REASON
  = 'Related file actions are unavailable until project permissions load.'

export function relatedAuthorityFromPermissions(permissions: {
  isLoading: boolean
  can: (permission: string) => boolean
}): MasterNodeTreeRelatedAuthority {
  if (permissions.isLoading) {
    return {
      canUploadAndAssociate: false,
      uploadDisabledReason: 'Project permissions are still loading.',
      canRemove: false,
      removeDisabledReason: 'Project permissions are still loading.',
    }
  }
  const canWrite = permissions.can('files.write')
  const canEditMembers = permissions.can('part.edit_members')
  return {
    canUploadAndAssociate: canWrite && canEditMembers,
    uploadDisabledReason: !canWrite
      ? getProjectPermissionReason('files.write')
      : !canEditMembers
        ? getProjectPermissionReason('part.edit_members')
        : null,
    canRemove: canEditMembers,
    removeDisabledReason: canEditMembers
      ? null
      : getProjectPermissionReason('part.edit_members'),
  }
}

const PHOTO_TYPES = /^image\//i
const PHOTO_EXTENSIONS = /\.(png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i
const DATASHEET_TOKENS = new Set(['datasheet', 'specsheet'])
const ANALYSIS_TOKENS = new Set(['analysis', 'analyses', 'fea'])
const TEST_TOKENS = new Set(['test', 'tests'])
const DOCUMENT_TOKENS = new Set([
  'document', 'documents', 'report', 'reports', 'memo', 'note', 'notes',
  'pdf', 'txt', 'md', 'doc', 'docx', 'rtf',
])

/**
 * The tiny deterministic classification guess (#64): only an initial
 * selection the user can change, never a new accepted file format. Whole
 * filename tokens beat substring guesses, so "latest-report.pdf" is a
 * document, not a test.
 */
export function guessRelatedClassification(
  input: { name: string; type: string },
): MasterNodeTreeRelatedClassification {
  if (PHOTO_TYPES.test(input.type) || PHOTO_EXTENSIONS.test(input.name)) return 'photo'
  const tokens = input.name.toLowerCase().split(/[^a-z0-9]+/)
  const has = (vocabulary: ReadonlySet<string>) => tokens.some((token) => vocabulary.has(token))
  if (has(DATASHEET_TOKENS)) return 'datasheet'
  if (has(ANALYSIS_TOKENS)) return 'analysis'
  if (has(TEST_TOKENS)) return 'test'
  if (has(DOCUMENT_TOKENS)) return 'document'
  return 'others'
}

/** Upload and association occupy one fixed concurrency slot each. */
export function isRelatedUploadSlotActive(
  item: Pick<MasterNodeTreeRelatedUploadItem, 'status'>,
): boolean {
  return item.status === 'uploading' || item.status === 'associating'
}

export function activeRelatedUploadCount(
  items: readonly Pick<MasterNodeTreeRelatedUploadItem, 'status'>[],
): number {
  return items.filter(isRelatedUploadSlotActive).length
}

export function completedRelatedUploadCount(
  items: readonly Pick<MasterNodeTreeRelatedUploadItem, 'status'>[],
): number {
  return items.filter((item) => item.status === 'complete').length
}
