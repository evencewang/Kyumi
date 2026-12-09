import { useContext } from 'react'
import { ProjectPermissionContext } from './context'
import { getProjectPermissionReason } from './reasons'
import type { ProjectPermissionKey } from './reasons'

export function useProjectPermissionContext() {
  const value = useContext(ProjectPermissionContext)
  if (!value) throw new Error('useProjectPermissionContext must be used within ProjectPermissionProvider')
  return value
}

export function useOptionalProjectPermissionContext() {
  return useContext(ProjectPermissionContext)
}

export function useCan(permission?: ProjectPermissionKey | string) {
  const { can } = useProjectPermissionContext()
  return permission ? can(permission) : can
}

export function useActionGuard(permission: ProjectPermissionKey | string, deniedReason?: string) {
  const { can } = useProjectPermissionContext()
  const allowed = can(permission)
  return {
    allowed,
    reason: allowed ? undefined : (deniedReason ?? getProjectPermissionReason(permission)),
  }
}

export function useOptionalActionGuard(permission?: ProjectPermissionKey | string, deniedReason?: string) {
  const context = useOptionalProjectPermissionContext()
  if (!permission) return { allowed: true, reason: undefined }
  if (!context) return { allowed: false, reason: deniedReason ?? getProjectPermissionReason(permission) }
  const allowed = context.can(permission)
  return {
    allowed,
    reason: allowed ? undefined : (deniedReason ?? getProjectPermissionReason(permission)),
  }
}
