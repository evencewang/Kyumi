import type { ProjectPermissionKey } from './reasons'

export interface ProjectPermissionContextValue {
  projectId: string | undefined
  permissions: string[]
  isLoading: boolean
  isReadOnly: boolean
  can: (permission: ProjectPermissionKey | string) => boolean
}
