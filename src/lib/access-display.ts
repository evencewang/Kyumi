import type { ProjectRoleKey } from '@/types'

/**
 * The single formatter module for permission and review vocabulary. The backend
 * is the source of truth for what a user can do; this module only translates its
 * values into plain-English UI copy and never recomputes authority.
 */

/**
 * Plain-English label per project permission key. Display vocabulary only —
 * which permissions a grant carries always comes from the backend.
 */
export const PROJECT_PERMISSION_LABELS: Record<string, string> = {
  'project.read': 'View the project',
  'project.update': 'Edit project details',
  'project.delete': 'Delete the project',
  'project.members.read': 'See who has access',
  'project.members.manage': 'Manage people and access',
  'files.read': 'View files',
  'files.write': 'Upload and update files',
  'files.delete': 'Delete files',
  'part.create': 'Create Parts and Assemblies',
  'part.place': 'Place Parts in Assemblies',
  'part.move': 'Move placements between Assemblies',
  'part.edit_usage': 'Edit placement details',
  'part.remove': 'Remove placements from Assemblies',
  'part.archive': 'Archive unused Parts',
  'part.edit_members': 'Edit Part files',
  'threads.read': 'Read comments',
  'threads.write': 'Comment and annotate',
  'reviews.read': 'View reviews',
  'reviews.manage': 'Run and manage reviews',
}

export function projectPermissionLabel(permissionKey: string): string {
  return PROJECT_PERMISSION_LABELS[permissionKey] ?? permissionKey.replaceAll('_', ' ').replaceAll('.', ' ')
}

// ---- Review responsibility (db `watcher` <-> UI "Observer") ----
// This is the ONLY translation boundary; no other file may compare against 'watcher'
// to produce user-facing copy.

export function reviewResponsibilityLabel(responsibility: string | null | undefined): string {
  return responsibility === 'watcher' ? 'Observer' : 'Reviewer'
}

export function isReviewObserver(responsibility: string | null | undefined): boolean {
  return responsibility === 'watcher'
}

/** DB responsibility -> the client review-role vocabulary used in summaries. */
export function currentUserReviewRole(
  responsibility: string | null | undefined,
): 'assigned_reviewer' | 'observer' {
  return responsibility === 'reviewer' ? 'assigned_reviewer' : 'observer'
}

const REVIEW_ROLE_LABELS: Record<string, string> = {
  assigned_reviewer: 'Assigned reviewer',
  observer: 'Observer',
  requester: 'Requester',
  project_observer: 'Project observer',
}

/** Client review-role value -> display label (tones/icons stay with the surface). */
export function reviewRoleLabel(role: string | null | undefined): string {
  return (role && REVIEW_ROLE_LABELS[role]) || 'Project observer'
}

export type { ProjectRoleKey }
