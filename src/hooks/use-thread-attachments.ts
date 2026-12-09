import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/hooks/use-auth'
import { isCurrentAuthUser } from '@/lib/auth-identity'
import {
  AttachmentRuntimeError,
  assertValidThreadAttachmentFiles,
  cancelThreadAttachmentRuntime,
  createThreadAttachmentUploadGrant,
  fetchThreadAttachmentDownload,
  fetchThreadAttachmentOperationStatus,
  finalizeThreadAttachmentRuntime,
  reserveThreadAttachmentRuntime,
  sanitizeThreadAttachmentFileName,
  threadAttachmentMimeType,
  uploadThreadAttachmentToSignedUrl,
  type ThreadAttachmentOperationStatusWire,
  type ThreadAttachmentReservationWire,
} from '@/features/_shared'

/** Short-lived URL that always downloads rather than rendering active browser content. */
export async function getThreadAttachmentUrl(
  attachmentId: string,
  _fileName?: string,
): Promise<string> {
  void _fileName
  const download = await fetchThreadAttachmentDownload(attachmentId)
  return download.signed_download_url
}

/**
 * Reserve metadata, upload the exact authorized object, and finalize it. Each
 * file is independent so partial success persists; failed names are returned.
 */
type SingleThreadAttachmentUpload = {
  projectId: string
  threadId: string
  file: File
  userId: string
  operationId: string
  mimeType: string
}

function isUncertainAttachmentFailure(error: unknown): boolean {
  return error instanceof AttachmentRuntimeError && error.certainty === 'uncertain'
}

async function attachmentOperationStatusOrNull(
  operationId: string,
): Promise<ThreadAttachmentOperationStatusWire | null> {
  try {
    return await fetchThreadAttachmentOperationStatus(operationId)
  } catch {
    return null
  }
}

async function reserveHttpThreadAttachment(
  input: SingleThreadAttachmentUpload,
): Promise<ThreadAttachmentReservationWire | null> {
  const request = {
    threadId: input.threadId,
    operationId: input.operationId,
    fileName: sanitizeThreadAttachmentFileName(input.file.name),
    contentType: input.mimeType,
    sizeBytes: input.file.size,
  }

  try {
    return await reserveThreadAttachmentRuntime(request)
  } catch (error) {
    if (!isUncertainAttachmentFailure(error)) throw error

    const status = await attachmentOperationStatusOrNull(input.operationId)
    if (status?.state === 'ready') return null
    if (status && status.state !== 'pending') throw error

    // Reservation is idempotent by the stable operation ID. Replaying on the
    // same selected transport recovers a lost response without dual dispatch.
    return reserveThreadAttachmentRuntime(request)
  }
}

async function freshHttpUploadGrant(
  input: SingleThreadAttachmentUpload,
  reservation: ThreadAttachmentReservationWire,
) {
  const request = {
    attachmentId: reservation.attachment_id,
    reservationVersion: reservation.reservation_version,
    threadId: input.threadId,
    operationId: input.operationId,
    fileName: sanitizeThreadAttachmentFileName(input.file.name),
    contentType: input.mimeType,
    sizeBytes: input.file.size,
  }

  try {
    return await createThreadAttachmentUploadGrant(request)
  } catch (error) {
    if (!isUncertainAttachmentFailure(error)) throw error
    // Grants are deliberately non-receipted. A same-version replay mints a new
    // short-lived capability without allocating another attachment.
    return createThreadAttachmentUploadGrant(request)
  }
}

async function finalizeHttpThreadAttachment(
  attachmentId: string,
  operationId: string,
): Promise<void> {
  const request = { attachmentId, operationId }
  try {
    await finalizeThreadAttachmentRuntime(request)
  } catch (error) {
    if (!isUncertainAttachmentFailure(error)) throw error

    const status = await attachmentOperationStatusOrNull(operationId)
    if (status?.state === 'ready') return
    if (status && status.state !== 'pending') throw error

    // Finalization is idempotent. Replay only on HTTP after status failed to
    // prove that the first response committed.
    await finalizeThreadAttachmentRuntime(request)
  }
}

async function cancelHttpThreadAttachment(
  attachmentId: string,
  operationId: string,
): Promise<void> {
  try {
    await cancelThreadAttachmentRuntime({ attachmentId, operationId })
  } catch (error) {
    if (isUncertainAttachmentFailure(error)) {
      const status = await attachmentOperationStatusOrNull(operationId)
      if (status?.state === 'cancelled' || status?.state === 'deleted') return
    }
    throw error
  }
}

async function uploadSingleThreadAttachmentHttp(
  input: SingleThreadAttachmentUpload,
): Promise<void> {
  let reservation: ThreadAttachmentReservationWire | null = null

  try {
    if (!isCurrentAuthUser(input.userId)) {
      throw new Error('Your account changed before the attachment upload started.')
    }

    reservation = await reserveHttpThreadAttachment(input)
    if (!reservation || reservation.state === 'ready') return
    if (reservation.state !== 'pending') {
      throw new Error('The attachment reservation is no longer available.')
    }

    if (!isCurrentAuthUser(input.userId)) {
      throw new Error('Your account changed during the attachment upload.')
    }

    const grant = await freshHttpUploadGrant(input, reservation)
    await uploadThreadAttachmentToSignedUrl({
      signedUploadUrl: grant.signed_upload_url,
      requiredHeaders: grant.required_headers,
      file: input.file,
      contentType: input.mimeType,
    })

    if (!isCurrentAuthUser(input.userId)) {
      throw new Error('Your account changed before the attachment upload completed.')
    }
    await finalizeHttpThreadAttachment(reservation.attachment_id, input.operationId)
  } catch (error) {
    if (reservation && isCurrentAuthUser(input.userId)) {
      const status = await attachmentOperationStatusOrNull(input.operationId)
      if (status?.state === 'ready') return

      const shouldCancel = status?.state === 'pending'
        || (!status && !isUncertainAttachmentFailure(error))
      if (shouldCancel) {
        try {
          await cancelHttpThreadAttachment(reservation.attachment_id, input.operationId)
        } catch (cleanupError) {
          console.error(`Could not queue attachment “${input.file.name}” for cleanup:`, cleanupError)
        }
      }
    }
    throw error
  }
}

export async function uploadThreadAttachments(input: {
  projectId: string
  threadId: string
  files: File[]
  userId: string
  operationIds?: readonly string[]
}): Promise<string[]> {
  assertValidThreadAttachmentFiles(input.files)
  if (input.operationIds && input.operationIds.length !== input.files.length) {
    throw new Error('Every attachment must have one stable operation ID.')
  }

  const failed: string[] = []
  for (const [index, file] of input.files.entries()) {
    try {
      const mimeType = threadAttachmentMimeType(file)
      if (!mimeType) throw new Error(`Unsupported attachment type: ${file.name}`)
      const upload = {
        projectId: input.projectId,
        threadId: input.threadId,
        operationId: input.operationIds?.[index] ?? crypto.randomUUID(),
        file,
        userId: input.userId,
        mimeType,
      }
      await uploadSingleThreadAttachmentHttp(upload)
    } catch (error) {
      console.error(`Failed to attach “${file.name}”:`, error)
      failed.push(file.name)
    }
  }
  return failed
}

/** Attach files to an existing DFM item from its popover. */
export function useAddThreadAttachments() {
  const queryClient = useQueryClient()
  const { user } = useAuth()

  return useMutation({
    mutationFn: async (input: { projectId: string; threadId: string; files: File[] }) => {
      if (!user?.id) throw new Error('You must be signed in to add attachments.')
      const failed = await uploadThreadAttachments({
        projectId: input.projectId,
        threadId: input.threadId,
        files: input.files,
        userId: user.id,
      })
      if (failed.length) {
        throw new Error(`${failed.length} attachment${failed.length === 1 ? '' : 's'} failed to upload: ${failed.join(', ')}`)
      }
      return input
    },
    onSettled: (_data, _error, variables) => {
      if (isCurrentAuthUser(user?.id)) {
        queryClient.invalidateQueries({
          queryKey: ['dfm-items', variables.projectId],
          predicate: (query) => query.queryKey.includes('__user__') && query.queryKey.includes(user.id),
        })
      }
    },
  })
}
