export const EMPTY_DISPLAY = '-'

export const AUTHENTICATION_REQUIRED_COPY = 'Authentication required'
export const NEW_DFM_ITEM_COPY = 'New DFM Item'
export const WORKSPACE_ONLY_NO_SUBMISSION_CHANGED_COPY = 'Workspace only: no review package changed.'

export const FILE_KIND_COPY = {
  model3d: '3D model',
  file2d: '2D file',
  drawing: 'drawing',
} as const

export type ProcessingSubjectCopy = typeof FILE_KIND_COPY.drawing | typeof FILE_KIND_COPY.model3d

export function displayOrFallback(value: string | null | undefined) {
  const trimmed = value?.trim()
  return trimmed ? value : EMPTY_DISPLAY
}
