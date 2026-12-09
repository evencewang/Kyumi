const REVISION_TAGS = [
  { value: 'design_change', label: 'Design change' },
  { value: 'fix', label: 'Fix' },
  { value: 'investigation', label: 'Investigation' },
  { value: 'cost', label: 'Cost' },
  { value: 'manufacturability', label: 'Manufacturability' },
  { value: 'supplier_request', label: 'Supplier request' },
  { value: 'okt', label: 'OKT' },
  { value: 'nokt', label: 'NOKT' },
] as const

export type RevisionTag = typeof REVISION_TAGS[number]['value']

const REVISION_TAG_VALUES = new Set<string>(REVISION_TAGS.map((tag) => tag.value))

export function isRevisionTag(value: unknown): value is RevisionTag {
  return typeof value === 'string' && REVISION_TAG_VALUES.has(value)
}

export function revisionTagLabel(value: RevisionTag): string {
  return REVISION_TAGS.find((tag) => tag.value === value)?.label ?? value
}

export function validRevisionTags(value: unknown): value is RevisionTag[] {
  if (!Array.isArray(value) || !value.every(isRevisionTag)) return false
  if (new Set(value).size !== value.length) return false
  return !(value.includes('okt') && value.includes('nokt'))
}
