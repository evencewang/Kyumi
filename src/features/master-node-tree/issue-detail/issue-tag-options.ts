export const KINDS = [
  { value: 'question', label: 'Question' },
  { value: 'finding', label: 'Finding' },
  { value: 'blocker', label: 'Blocker' },
  { value: 'note', label: 'Note' },
] as const

/** The severity mark's modifier, as the list rows draw it. */
export function severityLevel(severity: string | null | undefined) {
  return severity === 'crit' ? 'critical'
    : severity === 'maj' ? 'major'
      : severity === 'min' ? 'minor' : 'unknown'
}

export const SEVERITIES = [
  { value: 'crit', label: 'Critical' },
  { value: 'maj', label: 'Major' },
  { value: 'min', label: 'Minor' },
] as const

/** A legacy severity the wire does not name reads as unassessed. */
export function severityTagLabel(severity: string | null | undefined) {
  return SEVERITIES.find((item) => item.value === severity)?.label ?? 'Unassessed'
}
