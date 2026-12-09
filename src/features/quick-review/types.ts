import type { FileRecord, FileVersion, IssuePriority } from '@/types'
import type { CollaborationProjectionWire, IssuePinSeverityWire, IssueProjectionWire, components } from '@/features/_shared'

export interface QuickReviewIdentity { userId: string; organizationId: string }
export interface QuickReviewItem {
  id: string
  org_id: string
  state: 'unassigned' | 'assigned' | 'expired' | 'deleted'
  readiness: 'pending' | 'uploading' | 'processing' | 'ready' | 'error'
  progress: number | null
  last_activity_at: string
  expires_at: string
  created_at: string
  updated_at: string
  file: (Omit<FileRecord, 'project_id'> & { project_id: string | null; quick_review_item_id: string | null }) | null
  assignment?: QuickReviewAssignmentContext | null
  capabilities: { can_open: boolean; can_comment: boolean; can_delete: boolean; can_assign: boolean }
}
export type QuickReviewAssignmentContext = components['schemas']['QuickReviewAssignmentContext']
export type QuickReviewAssignmentPreview = components['schemas']['QuickReviewAssignmentPreview']
type QuickReviewAssignWire = components['schemas']['QuickReviewAssignCommand']
/**
 * The new project's body: the route defaults `starting_revision` to 1 and
 * refuses any other number or file for a Quick Review project (batch 03), so
 * the key is left out, as the node create body does.
 */
type QuickReviewNewProject =
  Omit<NonNullable<QuickReviewAssignWire['new_project']>, 'starting_revision'>
  & { starting_revision?: number }
export type QuickReviewAssignCommand =
  Omit<QuickReviewAssignWire, 'new_project'> & { new_project?: QuickReviewNewProject | null }
export type QuickReviewAssignmentResult = components['schemas']['QuickReviewAssignmentResult']
export type QuickReviewProjectPage = components['schemas']['ProjectCatalogPage']
export interface QuickReviewPage {
  items: QuickReviewItem[]
  total_count: number
  limit: number
  offset: number
  capabilities: { can_create: boolean; entry_enabled: boolean }
  limits: { max_file_size_bytes: number }
}
export type QuickReviewThread = Omit<IssueProjectionWire, 'project_id'> & {
  project_id: null
  quick_review_item_id: string
}
export type QuickReviewCollaboration = Omit<CollaborationProjectionWire, 'project_id' | 'threads'> & {
  project_id: null
  quick_review_item_id: string
  threads: QuickReviewThread[]
}
export interface QuickReviewReservation {
  reservation_id: string
  operation_id: string
  owner_kind: 'quick_review_file'
  quick_review_item_id: string
  reservation_version: string
  state: 'pending' | 'sealed' | 'finalized' | 'cancelled'
  expires_at: string
  draft_id: null
  project_id: null
  file_id: string | null
  file_version_id: string | null
  signed_upload_url: string
  required_headers: Record<string, string>
}
export interface QuickReviewUploadAttempt {
  identity: { operationId: string; idempotencyKey: string }
  reservation: QuickReviewReservation | null
  transferAttempted: boolean
}
export interface QuickReviewUploadState {
  file: File
  stage: 'preparing' | 'uploading' | 'processing' | 'error'
  error?: string
}
export interface QuickReviewCommentDraft {
  title: string
  description: string
  priority: IssuePriority
  severity: IssuePinSeverityWire | null
  attachments: File[]
}
export interface QuickReviewAnchor {
  shape: 'pin' | 'pin_3d'
  x?: number
  y?: number
  geometry?: Record<string, unknown>
}
export function quickReviewVersion(item: QuickReviewItem): FileVersion | undefined {
  return item.file?.versions?.find((version) => version.id === item.file?.current_version_id)
}
