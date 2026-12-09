import { getErrorCode, getErrorMessage, toAppError } from '@/lib/error-utils'
import { getProjectPermissionReason } from './reasons'
import type { ProjectPermissionKey } from './reasons'

const ROW_LEVEL_SECURITY_ERROR_PATTERN = /row-level security/i
const STORAGE_PERMISSION_ERROR_PATTERN = /row-level security|permission denied/i
const PROJECT_PERMISSION_ERROR_PATTERN = /^(?:User cannot (?:launch reviews|create review sessions|upload files|upload revisions|create submissions|create threads|create share links|update this submission)(?: for (?:this project|every selected project))?|User cannot grant this invite role for every selected project|User cannot create projects for (?:any organization|the target organization)|Only assigned reviewers can (?:add review feedback for this session|complete review input)|You do not have permission to (?:view this review|view access for every selected project|cancel this invite|revoke this access|manage this share link|delete files in this project|delete every selected project|invite this organization role|replace this pending organization invite|change this member role|remove this member|grant this project role to the target user|view part versions in this project|modify part versions in this project))$/i
const EXACT_PROJECT_PERMISSION_MESSAGES = new Set([
  'insufficient permissions',
  'insufficient permissions to update milestone',
  'insufficient permissions to create fai report',
  'insufficient permissions to submit fai report',
  'insufficient permissions to decide fai report',
  'only the pin author or a project owner can rename this comment',
  'only the project owner or review creator with review-management permission can finalize this review',
  'permission_denied: missing project report access',
  'user cannot upload files to this project',
  'user cannot upload revisions to this project',
])

function errorHttpStatus(error: unknown) {
  if (!error || typeof error !== 'object') return null
  const { status, error: nested } = error as Record<string, unknown>
  if (typeof status === 'number') return status
  if (typeof status === 'string') {
    const parsed = Number(status)
    if (Number.isFinite(parsed)) return parsed
  }
  return errorHttpStatus(nested)
}

export function isProjectPermissionDeniedError(error: unknown) {
  const code = getErrorCode(error)
  if (code === '42501') return true
  const message = getErrorMessage(error, '')
  if (!message) return false
  if (ROW_LEVEL_SECURITY_ERROR_PATTERN.test(message)) return true
  if (errorHttpStatus(error) === 403 && STORAGE_PERMISSION_ERROR_PATTERN.test(message)) return true
  if (EXACT_PROJECT_PERMISSION_MESSAGES.has(message.trim().toLowerCase())) return true
  return PROJECT_PERMISSION_ERROR_PATTERN.test(message)
}

export function projectPermissionErrorMessage(
  error: unknown,
  permission: ProjectPermissionKey | string,
  fallback = 'This action could not be completed.',
  deniedReason?: string,
) {
  return isProjectPermissionDeniedError(error)
    ? (deniedReason ?? getProjectPermissionReason(permission))
    : getErrorMessage(error, fallback)
}

export function toProjectPermissionAppError(
  error: unknown,
  permission: ProjectPermissionKey | string,
  fallback = 'This action could not be completed.',
  deniedReason?: string,
) {
  if (!isProjectPermissionDeniedError(error)) return toAppError(error, fallback)
  const wrapped = new Error(deniedReason ?? getProjectPermissionReason(permission)) as Error & {
    code?: string
    cause?: unknown
  }
  wrapped.name = 'KyumiPermissionError'
  wrapped.code = '42501'
  wrapped.cause = error
  return wrapped
}
