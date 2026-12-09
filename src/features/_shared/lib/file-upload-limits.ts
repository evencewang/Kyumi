export const MAX_PROJECT_FILE_UPLOAD_BYTES = 200 * 1024 * 1024
export const PROJECT_FILE_UPLOAD_TOO_LARGE_MESSAGE = 'Each file must be 200 MiB or smaller.'

export function isProjectFileUploadSizeAllowed(sizeBytes: number): boolean {
  return Number.isFinite(sizeBytes)
    && sizeBytes >= 0
    && sizeBytes <= MAX_PROJECT_FILE_UPLOAD_BYTES
}

export function assertProjectFileUploadSize(file: Pick<File, 'size'>): void {
  if (!isProjectFileUploadSizeAllowed(file.size)) {
    throw new Error(PROJECT_FILE_UPLOAD_TOO_LARGE_MESSAGE)
  }
}
