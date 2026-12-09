export const UNSET_CHOICE = '' as const

export type DeliberateChoice<T extends string> = T | typeof UNSET_CHOICE

export function displayNameOr(
  authoredName: string | null | undefined,
  evidence: string | null | undefined,
): string {
  return authoredName?.trim() || evidence?.trim() || ''
}

export function fileNameStem(fileName: string): string {
  const trimmed = fileName.trim()
  const lastDot = trimmed.lastIndexOf('.')
  return lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed
}

interface ChangeIdentityEvidence {
  authoredLabel?: string | null
  note?: string | null
  actorName?: string | null
  occurredAt?: string | null
}

export function displayChangeIdentity({
  authoredLabel,
  note,
  actorName,
  occurredAt,
}: ChangeIdentityEvidence): string {
  const authored = authoredLabel?.trim()
  if (authored) return authored

  const noteWords = note?.trim().split(/\s+/).filter(Boolean) ?? []
  if (noteWords.length > 0) {
    const clipped = noteWords.slice(0, 8).join(' ')
    return noteWords.length > 8 ? `${clipped}…` : clipped
  }

  const actor = actorName?.trim()
  const date = occurredAt ? new Date(occurredAt) : null
  const when = date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date)
    : ''
  if (actor && when) return `${actor} · ${when}`
  if (actor) return `${actor} change`
  if (when) return `Change · ${when}`
  return 'Change'
}

interface ReviewIdentityEvidence {
  authoredTitle?: string | null
  contextNote?: string | null
  occurredAt?: string | null
}

export function displayReviewIdentity({
  authoredTitle,
  contextNote,
  occurredAt,
}: ReviewIdentityEvidence): string {
  const authored = authoredTitle?.trim()
  if (authored) return authored

  const noteWords = contextNote?.trim().split(/\s+/).filter(Boolean) ?? []
  if (noteWords.length > 0) {
    const clipped = noteWords.slice(0, 8).join(' ')
    return noteWords.length > 8 ? `${clipped}…` : clipped
  }

  const date = occurredAt ? new Date(occurredAt) : null
  const when = date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date)
    : ''
  return when ? `Review · ${when}` : 'Review'
}

export function displayProjectIdentity(
  authoredName: string | null | undefined,
): string {
  return authoredName?.trim() || 'Project'
}
