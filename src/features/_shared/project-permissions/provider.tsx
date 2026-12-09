import { useCallback, useMemo } from 'react'
import { ProjectPermissionContext } from './context'
import { PROJECT_WRITE_PERMISSION_KEYS } from './reasons'
import type { ProjectPermissionKey } from './reasons'
import type { ProjectPermissionContextValue } from './types'

const NO_PERMISSIONS: string[] = []

interface ProjectPermissionProviderProps {
  projectId: string | undefined
  permissions?: string[]
  isLoading?: boolean
  children: React.ReactNode
}

export function ProjectPermissionProvider({ projectId, permissions = NO_PERMISSIONS, isLoading = false, children }: ProjectPermissionProviderProps) {
  const can = useCallback(
    (permission: ProjectPermissionKey | string) => !isLoading && permissions.includes(permission),
    [isLoading, permissions],
  )

  const value = useMemo<ProjectPermissionContextValue>(() => ({
    projectId,
    permissions: isLoading ? NO_PERMISSIONS : permissions,
    isLoading,
    isReadOnly: !PROJECT_WRITE_PERMISSION_KEYS.some(can),
    can,
  }), [can, isLoading, permissions, projectId])

  return (
    <ProjectPermissionContext.Provider value={value}>
      {children}
    </ProjectPermissionContext.Provider>
  )
}
