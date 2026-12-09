// ============================================================
// Kyumi Workspace - TypeScript Types
// ============================================================

import type { Database } from '@/types/database'

export type DbEnum<T extends keyof Database['public']['Enums']> = Database['public']['Enums'][T]

export type OrgRoleKey = 'org.owner' | 'org.admin' | 'org.user' | 'org.guest' | (string & {})
export type ProjectRoleKey =
  | 'project.owner'
  | 'project.reviewer'
  | 'project.commenter'
  | 'project.viewer'
  // Stored restriction ("No access"): can appear as an explicit role on access surfaces,
  // never as an effective role — backend resolution maps it to null.
  | 'project.none'
  | (string & {})
export type AuthzPermissionKey = string
export type ParticipantResponsibility = 'requester' | 'reviewer' | 'watcher' | 'decision_owner'

export type ReviewStatus = 'draft' | 'open' | 'in_review' | 'closed'
export type ReviewSessionStatus = ReviewStatus
export type ReviewDecisionOutcome = DbEnum<'review_decision_outcome'>

export type IssueStatus = 'open' | 'in_progress' | 'resolved'

export type IssuePriority = 'low' | 'medium' | 'high' | 'critical'

export type AnnotationCategory =
  | 'tolerance'
  | 'material'
  | 'surface'
  | 'geometry'
  | 'assembly'
  | 'structural'
  | 'electrical'
  | 'cost'
  | 'general'

export type AnnotationType = 'pin' | 'pin_3d' | 'arrow' | 'rect' | 'circle' | 'freehand' | 'text' | 'gdt'
/** The four kinds the issue wire names (21-issues-tasks B9). */
export type ThreadType = 'question' | 'finding' | 'blocker' | 'note'
export type ThreadStatus = 'open' | 'in_progress' | 'resolved' | 'closed'
export type ThreadMessageType = 'comment' | 'system' | 'decision'
export type ParticipantKind = 'internal' | 'external'
export type ReviewParticipantRole = 'reviewer' | 'watcher'
/** Where a backend project-access projection comes from. */
export type ProjectAccessSource = 'org_derived' | 'explicit_grant'
export type ReviewParticipantCandidateSource = ProjectAccessSource

export type DrawingTool = 'select' | 'pan' | 'pin' | 'arrow' | 'rect' | 'freehand' | 'text'

// ---- Entities ----

export interface User {
  id: string
  email: string
  full_name: string
  avatar_url?: string
  created_at: string
}

export interface Organization {
  id: string
  name: string
  slug: string
  created_at: string
}

export interface OrgMember {
  id: string
  org_id: string
  user_id: string
  role_key: OrgRoleKey
  user?: User
}

export interface Project {
  id: string
  org_id: string
  name: string
  description?: string
  status: 'active' | 'archived'
  created_by: string
  created_at: string
  // Computed / joined
  file_count?: number
  open_issues?: number
  last_activity?: string
}

export interface FileRecord {
  id: string
  project_id: string
  name: string
  /** A file may be of any type (R334): the database's own enum, all four. */
  file_type: DbEnum<'file_type'>
  current_version_id?: string
  created_by: string
  created_at: string
  // Joined
  versions?: FileVersion[]
}

export interface FileVersion {
  id: string
  file_id: string
  version_number: number
  storage_path: string
  file_size_bytes: number
  mime_type: string
  content_hash: string | null
  uploaded_by: string
  change_summary?: string
  metadata?: Record<string, unknown>
  cad_metadata_form?: Record<string, unknown>
  created_at: string
}

export interface ReviewSession {
  id: string
  project_id: string
  checkin_id?: string | null
  title: string | null
  session_type: string
  status: ReviewSessionStatus
  created_by?: string
  requested_at: string
  due_at?: string
  context_note?: string
  engineering_context?: Record<string, unknown> | null
  closed_at?: string
  created_at: string
  updated_at: string
  assignees?: User[]
  reviewers?: User[]
  watchers?: User[]
  decision?: ReviewDecision | null
  completion_summary?: ReviewCompletionSummary
}

export interface ReviewUnresolvedIssueSnapshot {
  total: number
  by_status: Partial<Record<ThreadStatus, number>>
  by_priority: Partial<Record<IssuePriority, number>>
  by_status_priority: Array<{
    workflow_status: ThreadStatus
    priority: IssuePriority
    count: number
  }>
}

export interface ReviewDecision {
  id: string
  review_session_id: string
  project_id: string
  checkin_id?: string | null
  decided_by?: string | null
  decided_at: string
  outcome: ReviewDecisionOutcome
  decision_note: string
  unresolved_issue_snapshot: ReviewUnresolvedIssueSnapshot
  unresolved_issue_acknowledged: boolean
  created_at: string
  updated_at: string
  decided_by_user?: User | null
}

export interface ReviewCompletionSummary {
  incomplete_reviewer_count: number
  all_reviewers_complete: boolean
}

export interface Thread {
  id: string
  project_id: string
  review_session_id?: string
  file_version_id?: string
  created_by?: string
  thread_type: ThreadType
  title: string
  body: string
  description?: string
  status: ThreadStatus
  resolved_by?: string
  resolved_at?: string
  created_at: string
  updated_at: string
  dfm_details?: Database['public']['Tables']['dfm_thread_details']['Row']
  dfm_priority?: IssuePriority
  dfm_category?: AnnotationCategory
}

export interface ThreadMessage {
  id: string
  thread_id: string
  author_id?: string
  body: string
  message_type: ThreadMessageType
  created_at: string
  updated_at: string
  author?: User
}

export interface Annotation {
  id: string
  thread_id: string
  file_version_id: string
  created_by?: string
  page_number: number
  shape: AnnotationType
  x_percent?: number
  y_percent?: number
  geometry?: Record<string, unknown>
  created_at: string
  updated_at: string
}

export interface Annotation3dVector {
  x: number
  y: number
  z: number
}

export interface LabelOffset {
  x: number
  y: number
}

export interface Annotation3dCameraState {
  position: Annotation3dVector
  target: Annotation3dVector
  zoom?: number
  up?: Annotation3dVector
}

export interface Annotation3dGeometry {
  position: Annotation3dVector
  normal: Annotation3dVector
  cameraState?: Annotation3dCameraState
  labelOffset?: LabelOffset
}

export interface Annotation3dPin {
  id: string
  threadId: string
  pinNumber: number
  priority: IssuePriority
  /** An Issue pin's own colour, its severity (R325); DFM's take their priority's. */
  color?: string
  /** An Issue pin wears the pin glyph; DFM's balloons wear their number. */
  glyph?: 'pin'
  position: Annotation3dVector
  normal: Annotation3dVector
  cameraState?: Annotation3dCameraState
  labelOffset?: LabelOffset
  canDragLabel?: boolean
  isDraft?: boolean
  _pendingStatus?: 'saving' | 'failed'
  _tempId?: string
}

export type ReviewCheckinFileRole = 'drawing' | 'model'

export interface ReviewPackageFile {
  checkin_id?: string | null
  role: ReviewCheckinFileRole
  metadata?: Record<string, unknown>
  file_id: string
  file_name: string
  file_type: FileRecord['file_type']
  file_version_id: string
  /** Server-resolved version-tree node label (get_review_workspace_bundle); null when no node pins the save. */
  version_label?: string | null
  version_node_kind?: 'change' | 'release' | null
  version_node_state?: string | null
  storage_path: string
  file_size_bytes: number
  mime_type: string
  uploaded_by?: string | null
  change_summary?: string | null
  created_at: string
}

export interface ReviewParticipantEntry {
  user_id: string
  email: string
  full_name: string
  avatar_url?: string | null
  created_at?: string
  kind?: ParticipantKind | null
  role_key?: ProjectRoleKey | null
  effective_project_role_key?: ProjectRoleKey | null
  explicit_project_role_key?: ProjectRoleKey | null
  org_role_key?: OrgRoleKey | null
  project_role_source?: ReviewParticipantCandidateSource | null
  assigned_at?: string
  completed_at?: string | null
}

export interface ReviewParticipantCandidate {
  user_id: string
  email: string
  full_name: string
  avatar_url?: string | null
  effective_project_role_key?: ProjectRoleKey | null
  explicit_project_role_key?: ProjectRoleKey | null
  org_role_key?: OrgRoleKey | null
  kind: ParticipantKind
  candidate_source: ReviewParticipantCandidateSource
  can_assign_as_reviewer: boolean
  can_assign_as_watcher: boolean
  requires_project_grant: boolean
  grantable_project_roles: ProjectRoleKey[]
  recommended_grant_role?: ProjectRoleKey | null
  unavailable_reason?: string | null
}

export interface ReviewFeedbackThread {
  id: string
  file_version_id?: string | null
  thread_type: ThreadType
  title: string
  status: ThreadStatus
  created_by?: string | null
  created_at: string
  updated_at: string
  dfm?: Database['public']['Tables']['dfm_thread_details']['Row'] | null
}

export interface ReviewWorkspaceBundle {
  session: ReviewSession
  project: Database['public']['Tables']['projects']['Row']
  checkin?: {
    id: string
    part_id: string
    node_id: string
    seq: number
    checked_in_by: string
    checked_in_at: string
    note: string
    proposed_part_number?: string | null
    composite_hash: string
  } | null
  package_files: ReviewPackageFile[]
  participants: {
    requester?: User | null
    reviewers: ReviewParticipantEntry[]
    watchers: ReviewParticipantEntry[]
  }
  capabilities: {
    review_role: 'assigned_reviewer' | 'observer' | 'requester' | 'project_observer' | string
    project_role_key?: ProjectRoleKey | null
    project_kind?: ParticipantKind | null
    project_role_source?: ReviewParticipantCandidateSource | null
    project_permissions: string[]
    can_add_feedback: boolean
    can_complete_review: boolean
    can_manage_review: boolean
    can_finalize_decision: boolean
    read_only_reason?: string | null
    decision_owner_reason?: string | null
  }
  decision?: ReviewDecision | null
  unresolved_issue_snapshot?: ReviewUnresolvedIssueSnapshot
  completion_summary?: ReviewCompletionSummary
  feedback?: {
    threads: ReviewFeedbackThread[]
  }
}

export interface LaunchSubmissionReviewResult {
  session: ReviewSession
  review_route: string
}

export interface Review {
  id: string
  project_id: string
  file_version_id: string
  title: string
  review_type: string
  status: ReviewStatus
  created_by: string
  created_at: string
  closed_at?: string
  // Joined
  assignees?: User[]
  comments?: Comment[]
  file_version?: FileVersion
}

export interface Comment {
  id: string
  file_version_id: string
  review_id?: string
  author_id: string
  parent_comment_id?: string
  body: string
  // Spatial
  x_percent?: number
  y_percent?: number
  page_number?: number
  pin_number?: number
  annotation_type?: AnnotationType
  annotation_data?: Record<string, unknown>
  // Issue tracking
  issue_id?: string
  category?: AnnotationCategory
  priority?: IssuePriority
  status?: IssueStatus
  assigned_to?: string
  resolved_at?: string
  resolved_by?: string
  created_at: string
  updated_at: string
  // Joined
  author?: User
  replies?: Comment[]
  assignee?: User
}

export interface DraftComment {
  id: string
  x_percent: number
  y_percent: number
  body: string
  category: AnnotationCategory
  priority: IssuePriority
  created_at: string
}

export interface ActivityEntry {
  id: string
  user_id: string
  action: string
  entity_type: string
  entity_id: string
  metadata?: Record<string, unknown>
  created_at: string
  // Joined
  user?: User
}

export interface ProjectMember {
  id: string
  project_id: string
  user_id: string
  role_key: ProjectRoleKey
  kind: ParticipantKind
  added_by: string
  added_at: string
  last_active?: string
  // Joined
  user?: User
}

// ============================================================
// Milestone & Demo Deck Types
// ============================================================

export type MilestoneCode = DbEnum<'milestone_code'>
export type MilestoneStatus = DbEnum<'milestone_status'>
export type SubMilestoneStatus = DbEnum<'sub_milestone_status'>
export type ProjectWorkflowStatus = 'Needs Action' | 'On Track' | 'In Review' | 'Blocked'
export type DocumentCategory = 'Engineering' | 'Quality' | 'Commercial'
export type DocumentStatus = 'Draft' | 'Shared' | 'In Review' | 'Signed'
export type TemplateType = 'quick_prototype' | 'tooled_production' | 'hvm_ramp'

export interface Milestone {
  code: MilestoneCode
  label: string
  status: MilestoneStatus
}

export interface SubMilestone {
  code: string
  label: string
  status: SubMilestoneStatus
  checks: MilestoneCheck[]
  started?: string
  target?: string
  owner?: string
}

export interface MilestoneCheck {
  id: string
  label: string
  completed: boolean
}

export interface PartDetails {
  name: string
  partNumber: string
  revision: string
  material: string
  process: string
  surfaceFinish: string
  environmentalConditions: string
  criticalTolerances: string
  notes: string
}

export interface ExternalContact {
  id: string
  name: string
  company: string
  email: string
  role: string
  avatarColor: string
  lastViewed?: string
}

export interface DfmComment {
  id: string
  authorId?: string
  authorName: string
  authorInitials: string
  authorColor: string
  authorRoleLabel?: string
  body: string
  timestamp: string
  messageType: ThreadMessageType
  isSystem?: boolean
}

export interface DfmAttachment {
  id: string
  threadId: string
  storagePath: string
  fileName: string
  mimeType: string
  sizeBytes: number
  uploadedBy?: string
  createdAt: string
}

export interface DfmItem {
  /** Effective canonical Issue assessment; null means untouched legacy unknown. */
  severity?: import('@/features/_shared').IssuePinSeverityWire | null
  id: string
  /** A pinned ordinary Issue projected into the legacy comment popover. */
  _issuePin?: boolean
  /** Its supported side-card severity; ordinary Issues have no DFM priority. */
  _issuePinSeverity?: 'crit' | 'maj' | 'min' | null
  createdBy?: string
  /** Thread author (threads.created_by) - used to gate who may rename the pin title. */
  authorId?: string
  reviewSessionId?: string
  code: string
  title: string
  description: string
  location: string
  priority: IssuePriority
  category?: AnnotationCategory
  status: IssueStatus
  commentCount: number
  pinNumber: number
  pinX: number
  pinY: number
  file_version_id?: string | null
  /** Immutable snapshot scope for comments created from a saved Check-in. */
  part_id?: string | null
  checkin_id?: string | null
  shape?: AnnotationType
  geometry?: Record<string, unknown>
  createdAt?: string
  updatedAt?: string
  /** When the thread was last resolved (threads.resolved_at); undefined while open. */
  resolvedAt?: string
  latestActivityAt?: string
  rootComment?: DfmComment
  comments: DfmComment[]
  /** Files attached to this item (thread_attachments). */
  attachments?: DfmAttachment[]
  _pendingStatus?: 'saving' | 'failed'
  _pendingError?: string
  _tempId?: string
}

export type DfmReviewStatus = 'idle' | 'requested' | 'in_review' | 'submitted' | 'completed'

export interface DfmUser {
  name: string
  initials: string
  color: string
}

export interface DemoProject {
  id: string
  partName: string
  partNumber: string
  revision: string
  status: ProjectWorkflowStatus
  currentMilestone: MilestoneCode
  milestoneProgress: string
  externalPartner: string
  dfmItems: Record<IssuePriority, number>
  updatedAgo: string
  milestones: Milestone[]
}

export interface DocumentVaultEntry {
  id: string
  fileName: string
  project: string
  category: DocumentCategory
  revision?: string
  uploadedBy: string
  date: string
  status: DocumentStatus
}

export interface ActivityLogEntry {
  id: string
  userId: string
  userName: string
  userCompany: string
  avatarColor: string
  action: string
  timestamp: string
  source: 'Manual' | 'Email' | 'System'
}

export interface ReviewRequest {
  id: string
  projectName: string
  partNumber: string
  status: 'Action Required' | 'Completed'
  fromUser: string
  sentDate: string
  dueDate?: string
  revision: string
  process: string
  material: string
  filesAttached: number
  itemsReviewed?: number
  completedDate?: string
}
