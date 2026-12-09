import { createContext } from 'react'
import type { ProjectPermissionContextValue } from './types'

export const ProjectPermissionContext = createContext<ProjectPermissionContextValue | null>(null)
