import type { ProjectRoleKey, OrgRoleKey } from '@/types'

const AVATAR_COLORS = [
  '#0D9488', '#2563EB', '#7C3AED', '#DB2777',
  '#EA580C', '#CA8A04', '#16A34A', '#0891B2',
]

export function avatarColorFor(name: string): string {
  if (!name) return '#6B7280'
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash)
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]
}

export function initialsFor(name: string): string {
  if (!name) return '?'
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase()
}

const PROJECT_ROLE_LABELS: Record<string, string> = {
  'project.owner': 'Owner',
  'project.reviewer': 'Reviewer',
  'project.commenter': 'Commenter',
  'project.viewer': 'Viewer',
  'project.guest': 'Guest',
}

const ORG_ROLE_LABELS: Record<string, string> = {
  'org.owner': 'Owner',
  'org.admin': 'Admin',
  'org.user': 'User',
  'org.guest': 'Guest',
}

export function roleLabelFor(
  projectRoleKey?: ProjectRoleKey | null,
  orgRoleKey?: OrgRoleKey | null,
): string | undefined {
  if (projectRoleKey && (ORG_ROLE_LABELS[projectRoleKey] || PROJECT_ROLE_LABELS[projectRoleKey])) {
    return ORG_ROLE_LABELS[projectRoleKey] ?? PROJECT_ROLE_LABELS[projectRoleKey]
  }
  if (orgRoleKey && ORG_ROLE_LABELS[orgRoleKey]) {
    return ORG_ROLE_LABELS[orgRoleKey]
  }
  return undefined
}
