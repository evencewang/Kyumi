export const THREAD_ATTACHMENT_MAX_FILES = 10
export const THREAD_ATTACHMENT_MAX_FILE_BYTES = 50 * 1024 * 1024
export const THREAD_ATTACHMENT_MAX_FILE_NAME_LENGTH = 255

type AttachmentTypeRule = {
  mimeType: string
  acceptedMimeTypes: readonly string[]
}

const ATTACHMENT_TYPE_BY_EXTENSION: Readonly<Record<string, AttachmentTypeRule>> = {
  pdf: { mimeType: 'application/pdf', acceptedMimeTypes: ['application/pdf'] },
  png: { mimeType: 'image/png', acceptedMimeTypes: ['image/png'] },
  jpg: { mimeType: 'image/jpeg', acceptedMimeTypes: ['image/jpeg'] },
  jpeg: { mimeType: 'image/jpeg', acceptedMimeTypes: ['image/jpeg'] },
  webp: { mimeType: 'image/webp', acceptedMimeTypes: ['image/webp'] },
  txt: { mimeType: 'text/plain', acceptedMimeTypes: ['text/plain'] },
  csv: { mimeType: 'text/csv', acceptedMimeTypes: ['text/csv', 'application/csv'] },
  doc: { mimeType: 'application/msword', acceptedMimeTypes: ['application/msword'] },
  docx: {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    acceptedMimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
  xls: { mimeType: 'application/vnd.ms-excel', acceptedMimeTypes: ['application/vnd.ms-excel'] },
  xlsx: {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    acceptedMimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  },
  ppt: { mimeType: 'application/vnd.ms-powerpoint', acceptedMimeTypes: ['application/vnd.ms-powerpoint'] },
  pptx: {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    acceptedMimeTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  },
  zip: { mimeType: 'application/zip', acceptedMimeTypes: ['application/zip', 'application/x-zip-compressed'] },
  step: { mimeType: 'model/step', acceptedMimeTypes: ['model/step', 'application/step', 'application/octet-stream'] },
  stp: { mimeType: 'model/step', acceptedMimeTypes: ['model/step', 'application/step', 'application/octet-stream'] },
  iges: { mimeType: 'model/iges', acceptedMimeTypes: ['model/iges', 'application/iges', 'application/octet-stream'] },
  igs: { mimeType: 'model/iges', acceptedMimeTypes: ['model/iges', 'application/iges', 'application/octet-stream'] },
  dwg: { mimeType: 'image/vnd.dwg', acceptedMimeTypes: ['image/vnd.dwg', 'application/acad', 'application/x-acad', 'application/octet-stream'] },
  dxf: { mimeType: 'image/vnd.dxf', acceptedMimeTypes: ['image/vnd.dxf', 'application/dxf', 'application/octet-stream'] },
}

const BROWSER_ACTIVE_MIME_TYPES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
])

function fileExtension(fileName: string): string {
  const dotIndex = fileName.lastIndexOf('.')
  return dotIndex > -1 ? fileName.slice(dotIndex + 1).toLowerCase() : ''
}

export function sanitizeThreadAttachmentFileName(fileName: string): string {
  const normalized = Array.from(fileName.normalize('NFKC'), (character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return character === '/' || character === '\\' || codePoint <= 31 || codePoint === 127
      ? '_'
      : character
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
  const safeName = normalized.replace(/^\.+/, '') || 'attachment'
  return Array.from(safeName).slice(0, THREAD_ATTACHMENT_MAX_FILE_NAME_LENGTH).join('')
}

/** Returns the canonical upload MIME type, or null when the file is not allowed. */
export function threadAttachmentMimeType(file: Pick<File, 'name' | 'type'>): string | null {
  const extension = fileExtension(file.name)
  const rule = ATTACHMENT_TYPE_BY_EXTENSION[extension]
  if (!rule) return null

  const declaredMimeType = file.type.toLowerCase().split(';', 1)[0].trim()
  if (BROWSER_ACTIVE_MIME_TYPES.has(declaredMimeType)) return null
  if (!declaredMimeType) return rule.mimeType
  return rule.acceptedMimeTypes.includes(declaredMimeType) ? rule.mimeType : null
}

/** Returns actionable copy for the first invalid file, or null when the batch is valid. */
export function validateThreadAttachmentFiles(
  files: readonly Pick<File, 'name' | 'type' | 'size'>[],
  existingCount = 0,
): string | null {
  if (existingCount + files.length > THREAD_ATTACHMENT_MAX_FILES) {
    return `A comment can have at most ${THREAD_ATTACHMENT_MAX_FILES} attachments.`
  }

  for (const file of files) {
    const safeName = sanitizeThreadAttachmentFileName(file.name)
    const normalizedNameLength = Array.from(file.name.normalize('NFKC').trim()).length
    if (!file.name.trim() || normalizedNameLength > THREAD_ATTACHMENT_MAX_FILE_NAME_LENGTH) {
      return 'Attachment names must be between 1 and 255 characters.'
    }
    if (file.size <= 0) return `“${safeName}” is empty.`
    if (file.size > THREAD_ATTACHMENT_MAX_FILE_BYTES) {
      return `“${safeName}” exceeds the 50 MiB attachment limit.`
    }
    if (!threadAttachmentMimeType(file)) {
      return `“${safeName}” is not a supported attachment type. HTML and SVG files are not allowed.`
    }
  }

  return null
}

export function assertValidThreadAttachmentFiles(
  files: readonly Pick<File, 'name' | 'type' | 'size'>[],
  existingCount = 0,
): void {
  const validationError = validateThreadAttachmentFiles(files, existingCount)
  if (validationError) throw new Error(validationError)
}
