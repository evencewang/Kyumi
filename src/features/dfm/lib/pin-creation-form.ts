import type { IssuePriority } from '@/types'
import type { IssuePinSeverityWire } from '@/features/_shared'

export interface PinCreationFormValues {
  title: string
  priority: IssuePriority
  severity: IssuePinSeverityWire | null
  description: string
  attachments: File[]
}

export function createPinCreationFormValues(
  priority: IssuePriority = 'medium',
): PinCreationFormValues {
  return {
    title: '',
    priority,
    severity: null,
    description: '',
    attachments: [],
  }
}

export function pinCreationFormHasContent(
  values: PinCreationFormValues,
  defaultPriority: IssuePriority = 'medium',
): boolean {
  return values.title.length > 0
    || values.description.length > 0
    || values.priority !== defaultPriority
    || values.severity !== null
    || values.attachments.length > 0
}
