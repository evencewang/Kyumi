import type { IssuePinSeverityWire } from '../transport/collaboration-runtime-client'

export const ISSUE_SEVERITY_OPTIONS: readonly { value: IssuePinSeverityWire; label: string }[] = [
  { value: 'crit', label: 'Critical' },
  { value: 'maj', label: 'Major' },
  { value: 'min', label: 'Minor' },
]
