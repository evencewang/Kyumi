export type ShareRole = 'view' | 'comment' | 'edit'
export interface ShareGrant { email: string; role: ShareRole }
export interface ShareTarget {
  partId: string
  releaseNodeId: string | null
  draftId: string | null
  occurrencePath: readonly string[]
  structureMode: 'live' | 'historical'
  contextRootPartId?: string
  contextReleaseNodeId?: string
  name: string
}
export interface ShareSettings {
  access_mode?: 'project_guest' | 'snapshot'
  audience: 'anyone' | 'restricted'
  role: ShareRole
  allow_download: boolean
  recipient_grants: ShareGrant[]
  expires_at: string
  label: string
}
export interface ShareLink extends Omit<ShareSettings, 'label'> {
  label: string | null
  id: string
  capability: string
  project_id: string
  part_id: string
  subject_kind: 'revision' | 'draft'
  draft_id: string | null
  release_node_id: string | null
  occurrence_path?: string[]
  structure_mode?: 'live' | 'historical'
  context_root_part_id?: string | null
  context_release_node_id?: string | null
  revoked_at: string | null
  created_at: string
  revision: number
  accepted_guests?: Array<{ user_id: string; email: string; expires_at: string }>
  invited_members?: Array<{ user_id: string; email: string; role_key: 'org.owner' | 'org.admin' | 'org.user' }>
}
export interface ShareSession { capability: string; visitor_token?: string }
export interface ShareEntry { access_mode: 'project_guest' | 'snapshot'; requires_sign_in: boolean; audience: 'anyone' | 'restricted' }
export interface AcceptedProjectShare {
  org_id: string
  project_id: string
  part_id: string
  release_node_id: string | null
  draft_id: string | null
  occurrence_path: string[]
  structure_mode: 'live' | 'historical'
  context_root_part_id: string | null
  context_release_node_id: string | null
  role_key: string
  already_accepted: boolean
  expires_at?: string
}
export interface SharedOccurrence {
  id: string
  parent_id: string | null
  part_id: string
  release_node_id: string | null
  draft_id: string | null
  name: string
  part_number: string | null
  kind: string
  revision_number: number | null
  occurrence_path: string[]
  file_version_ids: string[]
  files?: Array<{ file_version_id: string; slot: 'model' | 'drawing' | 'related'; classification?: string | null }>
}
export interface SharedComment { id: string; body: string; author_name: string; created_at: string }
export interface SharedPin {
  id: string
  thread_id: string
  file_version_id: string
  created_by: string | null
  page_number: number | null
  shape: 'pin_3d' | 'pin'
  x_percent: number | null
  y_percent: number | null
  geometry: Record<string, unknown> | null
  severity: 'crit' | 'maj' | 'min'
  created_at: string
  updated_at: string
}
export interface SharedIssue {
  id: string
  part_id: string
  release_node_id: string | null
  title: string
  body: string
  kind: string
  state: string
  comments: SharedComment[]
  pins?: SharedPin[]
}
export interface SharedFile {
  file_id: string
  file_version_id: string
  file_name: string
  file_type: string
  role: string
  mime_type: string
  processing_status: string
  available_resources: string[]
}
export interface SharedSnapshot {
  project: { id: string; name: string }
  part: { id: string; name: string }
  node: { id: string; label: string; kind: string; state: string | null }
  checkin: { id: string; note: string } | null
  subject_kind: 'revision' | 'draft'
  draft_id: string | null
  target_occurrence_id: string
  occurrences: SharedOccurrence[]
  files: SharedFile[]
  issues: SharedIssue[]
  expires_at: string
  permissions: {
    legacy_notice?: string | null
    role: ShareRole
    can_view: boolean
    can_comment: boolean
    can_edit: boolean
    can_download: boolean
    is_member: boolean
    email_verified: boolean
    requires_verification: boolean
    requires_sign_in: boolean
  }
}
export interface ShareProposal {
  id: string
  share_link_id: string
  part_id: string
  author_user_id: string
  state: 'draft' | 'submitted' | 'accepted' | 'rejected'
  name: string | null
  description: string | null
  changed_fields: string[]
  created_at: string
  updated_at: string
  files: Array<{
    upload_id: string
    slot: 'model' | 'drawing' | 'related'
    replace_file_version_id: string | null
    file_name: string
    file_type: string
    size_bytes: number
    state: string
  }>
  applied_draft_id: string | null
}
