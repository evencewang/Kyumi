import type {
  CollaborationProjectionWire,
  IssueMessageWire,
  IssueProjectionWire,
} from '@/features/_shared'

export type MasterNodeTreeIssueBucket = 'open' | 'closed' | 'archived'

export interface MasterNodeTreeIssueCounts {
  open: number
  closed: number
  archived: number
}

export interface MasterNodeTreeIssueAttachment {
  attachment_id: string
  thread_id: string
  message_id: string | null
  file_name: string
  content_type: string
  size_bytes: number
  state: 'ready'
  created_at: string
  ready_at?: string | null
  uploaded_by?: string | null
}

type MasterNodeTreeIssueAttachmentReader = Omit<
  MasterNodeTreeIssueAttachment,
  'message_id'
> & {
  message_id?: string | null
}

export type MasterNodeTreeIssueMessage = Omit<IssueMessageWire, 'attachments'> & {
  attachments?: readonly MasterNodeTreeIssueAttachment[]
}

/**
 * One page of an Issue's comments, oldest first, and the cursor that reads
 * the page after it; `nextCursor` is null on the last page (contract §4.5).
 */
export interface MasterNodeTreeIssueMessagePage {
  messages: readonly MasterNodeTreeIssueMessage[]
  nextCursor: string | null
}

type MasterNodeTreeIssueMessageReader = Omit<IssueMessageWire, 'attachments'> & {
  attachments?: readonly MasterNodeTreeIssueAttachmentReader[]
}

export type MasterNodeTreeIssueProjection = Omit<
  IssueProjectionWire,
  'attachments' | 'messages'
> & {
  archived_at?: string | null
  archived_by?: string | null
  archived_by_user?: IssueProjectionWire['author']
  attachments?: readonly MasterNodeTreeIssueAttachment[]
  messages?: readonly MasterNodeTreeIssueMessage[]
}

/**
 * A list row. It carries no comments: the list reads at `message_limit=0`
 * (the limits report's ruling), the tile draws from `message_count` and
 * `participants`, and the issue view reads its own comments.
 */
type MasterNodeTreeIssueProjectionReader = Omit<
  MasterNodeTreeIssueProjection,
  'attachments' | 'messages'
> & {
  attachments?: readonly MasterNodeTreeIssueAttachmentReader[]
}

export type MasterNodeTreeCollaborationProjection = Omit<
  CollaborationProjectionWire,
  'threads'
> & {
  thread_bucket?: MasterNodeTreeIssueBucket | null
  thread_counts?: MasterNodeTreeIssueCounts
  threads?: readonly MasterNodeTreeIssueProjection[]
}


export type MasterNodeTreeCollaborationReader = Omit<
  CollaborationProjectionWire,
  'threads'
> & {
  threads?: readonly MasterNodeTreeIssueProjectionReader[]
}

export function normalizeMasterNodeTreeIssueAttachment(
  attachment: MasterNodeTreeIssueAttachmentReader,
): MasterNodeTreeIssueAttachment {
  return { ...attachment, message_id: attachment.message_id ?? null }
}

export function normalizeMasterNodeTreeIssueMessage(
  message: MasterNodeTreeIssueMessageReader,
): MasterNodeTreeIssueMessage {
  return {
    ...message,
    attachments: message.attachments?.map(normalizeMasterNodeTreeIssueAttachment),
  }
}

export function normalizeMasterNodeTreeIssue(
  issue: MasterNodeTreeIssueProjectionReader,
): MasterNodeTreeIssueProjection {
  return {
    ...issue,
    attachments: issue.attachments?.map(normalizeMasterNodeTreeIssueAttachment),
  }
}

export function normalizeMasterNodeTreeCollaboration(
  projection: MasterNodeTreeCollaborationReader,
): MasterNodeTreeCollaborationProjection {
  return {
    ...projection,
    thread_counts: projection.thread_counts ?? undefined,
    threads: projection.threads?.map(normalizeMasterNodeTreeIssue),
  }
}

/** A pin put down on the model: the viewer's own placement (R126). */
export interface MasterNodeTreeModelPinGeometry {
  fileVersionId: string
  position: { x: number; y: number; z: number }
  normal: { x: number; y: number; z: number }
  labelOffset?: { x: number; y: number }
  cameraState?: {
    position: { x: number; y: number; z: number }
    target: { x: number; y: number; z: number }
    up?: { x: number; y: number; z: number }
    zoom?: number
  }
}

/** A pin put down on the drawing: its page and place in percent (R325). */
export interface MasterNodeTreeDrawingPinGeometry {
  fileVersionId: string
  page: number
  xPercent: number
  yPercent: number
  labelOffset?: { x: number; y: number }
}

/** A pin sits on the revision's model or its drawing (R325). */
export type MasterNodeTreePinGeometry =
  | MasterNodeTreeModelPinGeometry
  | MasterNodeTreeDrawingPinGeometry

/** The drawing's, told from the model's by its page (R325). */
export function isDrawingPinGeometry(
  geometry: MasterNodeTreePinGeometry,
): geometry is MasterNodeTreeDrawingPinGeometry {
  return 'page' in geometry
}

export type MasterNodeTreeIssuePin = NonNullable<
  IssueProjectionWire['annotations']
>[number]

export interface MasterNodeTreeIssueImageIntent {
  file: File
  operationId: string
}

export interface MasterNodeTreeIssueImageResult {
  intent: MasterNodeTreeIssueImageIntent
  attachment?: MasterNodeTreeIssueAttachment
  error?: string
}
