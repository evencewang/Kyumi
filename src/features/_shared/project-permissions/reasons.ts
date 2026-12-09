export const PROJECT_PERMISSION_KEYS = [
  'project.read',
  'project.update',
  'project.delete',
  'project.members.read',
  'project.members.manage',
  'files.read',
  'files.write',
  'files.delete',
  'part.create',
  'part.place',
  'part.move',
  'part.edit_usage',
  'part.remove',
  'part.archive',
  'part.edit_members',
  'threads.read',
  'threads.comment',
  'threads.write',
  'reviews.read',
  'reviews.manage',
  'share_links.create',
  'share_links.manage',
] as const

export type ProjectPermissionKey = typeof PROJECT_PERMISSION_KEYS[number]

export const PROJECT_WRITE_PERMISSION_KEYS: ProjectPermissionKey[] = [
  'project.update',
  'project.delete',
  'project.members.manage',
  'files.write',
  'files.delete',
  'part.create',
  'part.place',
  'part.move',
  'part.edit_usage',
  'part.remove',
  'part.archive',
  'part.edit_members',
  'threads.write',
  'reviews.manage',
  'share_links.create',
  'share_links.manage',
]

export const PROJECT_PERMISSION_REASON: Record<ProjectPermissionKey, string> = {
  'project.read': 'You do not have permission to view this project.',
  'project.update': 'You do not have permission to edit this project.',
  'project.delete': 'Only project owners can delete projects.',
  'project.members.read': 'You do not have permission to view project members.',
  'project.members.manage': 'You do not have permission to manage project members.',
  'files.read': 'You do not have permission to view project files.',
  'files.write': "You have view-only access to this project, so you can't upload or edit files.",
  'files.delete': 'Only project owners can delete files.',
  'part.create': 'You do not have permission to create Parts.',
  'part.place': 'You do not have permission to place Parts in Assemblies.',
  'part.move': 'You do not have permission to move placements between Assemblies.',
  'part.edit_usage': 'You do not have permission to edit placement details.',
  'part.remove': 'You do not have permission to remove placements from Assemblies.',
  'part.archive': 'You do not have permission to archive unused Parts.',
  'part.edit_members': 'You do not have permission to edit Part membership.',
  'threads.read': 'You do not have permission to view project comments.',
  'threads.comment': 'You do not have permission to add or change your comments in this project.',
  'threads.write': "You do not have permission to create or edit issues or markup.",
  'reviews.read': 'You do not have permission to view reviews.',
  'reviews.manage': 'You do not have permission to perform this review action.',
  'share_links.create': 'You do not have permission to share saved revisions.',
  'share_links.manage': 'You do not have permission to manage share links.',
}

export const VIEW_ONLY_PROJECT_REASON = "You can view this project, but you can't make changes."
export const DECISION_TRACING_PERMISSION_REASON = "You do not have permission to generate or ask about decision tracing reports."
export const FAI_WRITE_PERMISSION_REASON = "You have view-only access, so you can't create or edit FAI reports."
export const FAI_DECISION_PERMISSION_REASON = 'You do not have permission to approve or reject FAI reports.'
export const MILESTONE_CHECK_PERMISSION_REASON = 'You do not have permission to update milestone checks.'
export const DFM_GEOMETRY_PERMISSION_REASON = 'Only the comment creator or a review manager can move this pin.'

export function getProjectPermissionReason(permission: string) {
  return PROJECT_PERMISSION_REASON[permission as ProjectPermissionKey] ?? 'You do not have permission for this action.'
}

/**
 * The wording for this permission, or nothing if there isn't one for it.
 *
 * `getProjectPermissionReason` always answers, which makes it the wrong tool
 * for a caller that has better wording of its own: passing its generic string
 * *overrides* the specific one and never falls through. Measured, that put "You
 * do not have permission for this action." on five of the tree menu's seven
 * gates, and "You do not have permission to edit Part membership." — the wrong
 * noun — on Rename.
 *
 * This table covers the permissions whose refusal a *shell* surface reports.
 * The Part actions are named by the menu that offers them, which is the place
 * that knows whether it is talking about freezing, moving or removing.
 */
export function projectPermissionReasonIfKnown(permission: string): string | undefined {
  return PROJECT_PERMISSION_REASON[permission as ProjectPermissionKey]
}
