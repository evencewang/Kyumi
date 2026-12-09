import { parseOccurrencePath, serializeOccurrencePath } from '@/features/_shared'

export interface ReviewReturnTarget {
  partId: string
  nodeId: string
  occurrenceOrigin?: string
}

function canonicalOccurrenceOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null
  const path = parseOccurrencePath(raw)
  return path ? serializeOccurrencePath(path) : null
}

/** Build an in-app review URL without changing the review's canonical identity. */
export function reviewWorkspacePath(reviewId: string, occurrenceOrigin?: string): string {
  const path = `/reviews/${encodeURIComponent(reviewId)}`
  const origin = canonicalOccurrenceOrigin(occurrenceOrigin)
  return origin ? `${path}?${new URLSearchParams({ origin }).toString()}` : path
}

/** Read the optional Product Tree return origin carried by a review URL. */
export function reviewReturnOccurrenceOrigin(search: string): string | null {
  return canonicalOccurrenceOrigin(new URLSearchParams(search).get('origin'))
}

/** Build the deterministic project return path after leaving a review. */
export function reviewReturnWorkspacePath(
  projectId: string | undefined,
  returnTarget: ReviewReturnTarget | null,
): string {
  if (!projectId) return '/projects'
  if (!returnTarget) return `/project/${projectId}`

  const params = new URLSearchParams({ part: returnTarget.partId })
  const origin = canonicalOccurrenceOrigin(returnTarget.occurrenceOrigin)
  if (origin) params.set('origin', origin)
  params.set('node', returnTarget.nodeId)
  return `/project/${projectId}?${params.toString()}`
}
