export const filterTabs = ['All', 'Files', 'Reviews', 'FAI', 'Decisions', 'System'] as const

export type FilterTab = (typeof filterTabs)[number]

export function toCategory(action: string, entityType: string): FilterTab {
  const normalizedAction = action.toLowerCase()
  const normalizedEntity = entityType.toLowerCase()

  if (normalizedEntity.includes('fai') || normalizedAction.includes('fai_report')) return 'FAI'
  if (
    (normalizedEntity === 'milestones' && normalizedAction.includes('milestone_advanced'))
    || (normalizedEntity === 'phases' && normalizedAction.includes('phase_advanced'))
  ) return 'FAI'
  if (normalizedEntity.includes('file') || normalizedAction.includes('upload')) return 'Files'
  if (normalizedAction.includes('decision')) return 'Decisions'
  if (normalizedEntity.includes('review') || normalizedAction.includes('review')) return 'Reviews'
  if (
    normalizedAction.includes('resolved')
    || normalizedAction.includes('approved')
    || normalizedAction.includes('accepted')
  ) return 'Decisions'
  if (normalizedEntity === 'projects' && normalizedAction === 'project_created') return 'System'
  if (
    normalizedEntity.includes('thread')
    || normalizedAction.includes('thread')
    || normalizedAction.includes('feedback')
  ) return 'Reviews'
  return 'System'
}
