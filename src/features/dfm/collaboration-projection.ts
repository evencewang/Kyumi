import type { CollaborationProjectionWire, IssueProjectionWire } from '@/features/_shared'
import { avatarColorFor, initialsFor, roleLabelFor } from '@/lib/author-utils'
import { compareDfmItemsByPriority } from '@/lib/dfm-priority'
import type { DfmComment, DfmItem, ThreadMessageType } from '@/types'

function latestTimestamp(values: Array<string | null | undefined>): string | undefined {
  return values
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => Date.parse(right) - Date.parse(left))[0]
}

function roleLabel(user: IssueProjectionWire['author'], fallback?: string): string | undefined {
  if (!user) return fallback
  return roleLabelFor(user.project_role_key ?? undefined, user.organization_role_key ?? undefined)
    ?? fallback
}

function messageComment(
  message: NonNullable<IssueProjectionWire['messages']>[number],
): DfmComment {
  const messageType = message.message_type as ThreadMessageType
  const isSystem = messageType === 'system' || messageType === 'decision'
  const authorName = isSystem && !message.author
    ? 'System'
    : (message.author?.full_name ?? 'Unknown')

  return {
    id: message.id,
    authorId: message.author_id ?? undefined,
    authorName,
    authorInitials: initialsFor(authorName),
    authorColor: avatarColorFor(authorName),
    authorRoleLabel: roleLabel(message.author, isSystem ? undefined : 'Collaborator'),
    body: message.body,
    timestamp: message.created_at,
    messageType,
    isSystem,
  }
}

function mapThread(thread: IssueProjectionWire): DfmItem | null {
  const detail = thread.dfm_detail
  if (!detail) return null
  const annotation = (thread.annotations ?? []).find((candidate) => candidate.shape !== 'freehand')
  const authorName = thread.author?.full_name ?? 'Unknown'
  const messages = thread.messages ?? []
  const latestActivityAt = latestTimestamp([
    ...messages.map((message) => message.updated_at ?? message.created_at),
    detail.updated_at,
    thread.updated_at,
    annotation?.updated_at,
    thread.created_at,
  ])

  return {
    id: thread.id,
    createdBy: annotation?.created_by ?? undefined,
    authorId: thread.created_by ?? undefined,
    reviewSessionId: thread.review_session_id ?? undefined,
    code: `Balloon ${detail.pin_number ?? 0}`,
    title: thread.title,
    description: thread.body,
    location: detail.location_label,
    priority: detail.priority,
    severity: thread.severity,
    category: detail.category,
    status: detail.workflow_status === 'closed' ? 'resolved' : detail.workflow_status,
    commentCount: thread.message_count + (thread.body ? 1 : 0),
    pinNumber: detail.pin_number ?? 0,
    pinX: annotation?.x_percent ?? 0,
    pinY: annotation?.y_percent ?? 0,
    file_version_id: thread.file_version_id,
    part_id: thread.part_id ?? null,
    checkin_id: thread.checkin_id ?? null,
    shape: annotation?.shape,
    geometry: annotation?.geometry,
    createdAt: thread.created_at,
    updatedAt: thread.updated_at,
    resolvedAt: thread.resolved_at ?? undefined,
    latestActivityAt,
    attachments: (thread.attachments ?? []).map((attachment) => ({
      id: attachment.attachment_id,
      threadId: attachment.thread_id,
      // The legacy UI field is a locator. On the HTTP path it intentionally
      // carries the opaque attachment ID; the download adapter resolves it.
      storagePath: attachment.attachment_id,
      fileName: attachment.file_name,
      mimeType: attachment.content_type,
      sizeBytes: attachment.size_bytes,
      uploadedBy: attachment.uploaded_by ?? undefined,
      createdAt: attachment.created_at,
    })),
    rootComment: thread.body ? {
      id: `${thread.id}:root`,
      authorId: thread.created_by ?? undefined,
      authorName,
      authorInitials: initialsFor(authorName),
      authorColor: avatarColorFor(authorName),
      authorRoleLabel: roleLabel(thread.author, 'Collaborator'),
      body: thread.body,
      timestamp: thread.created_at,
      messageType: 'comment',
    } : undefined,
    comments: messages.map(messageComment),
  }
}

export function collaborationProjectionToDfmItems(
  projection: CollaborationProjectionWire,
): DfmItem[] {
  return (projection.threads ?? [])
    .flatMap((thread) => {
      const item = mapThread(thread)
      return item ? [item] : []
    })
    .sort(compareDfmItemsByPriority)
}
