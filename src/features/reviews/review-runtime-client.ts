import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type components,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

export type ReviewProjectionWire = components['schemas']['ReviewProjection']
export type ReviewWorkspaceWire = components['schemas']['ReviewWorkspaceProjection']
export type ReviewConfigurationWire = components['schemas']['ReviewConfigurationProjection']
export type FinalizeDecisionCommandWire = components['schemas']['FinalizeDecisionCommand']

export interface ReviewCommandIdentity {
  operationId: string
  idempotencyKey: string
}

class ReviewRuntimeError extends Error {
  readonly code: string
  readonly certainty: 'definite' | 'uncertain'

  constructor(
    message: string,
    code: string,
    certainty: 'definite' | 'uncertain' = 'definite',
  ) {
    super(message)
    this.name = 'ReviewRuntimeError'
    this.code = code
    this.certainty = certainty
  }
}

export function reviewCommandIntentKey(command: string, payload: unknown): string {
  return `${command}:${JSON.stringify(canonicalValue(payload))}`
}

export function stableReviewCommandIdentity(
  identities: Map<string, ReviewCommandIdentity>,
  intentKey: string,
): ReviewCommandIdentity {
  const existing = identities.get(intentKey)
  if (existing) return existing
  const operationId = crypto.randomUUID()
  const identity = { operationId, idempotencyKey: operationId }
  identities.set(intentKey, identity)
  return identity
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, canonicalValue(value[key])]),
  )
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function runtimeFailure(failure: TransportFailure): ReviewRuntimeError {
  return new ReviewRuntimeError(failure.message, failure.code, failure.certainty)
}

function invalidResponse(): never {
  throw new ReviewRuntimeError(
    'The review service returned an unexpected result.',
    'invalid_response',
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function requireReview(
  value: unknown,
  expected: { reviewId?: string; projectId?: string } = {},
): ReviewProjectionWire {
  if (!isRecord(value)
    || typeof value.id !== 'string'
    || typeof value.project_id !== 'string'
    || !(value.title === null || typeof value.title === 'string')
    || typeof value.status !== 'string'
    || (expected.reviewId && value.id !== expected.reviewId)
    || (expected.projectId && value.project_id !== expected.projectId)) invalidResponse()
  return value as ReviewProjectionWire
}

function querySuffix(entries: Array<[string, string | number | null | undefined]>): string {
  const query = new URLSearchParams()
  for (const [key, value] of entries) {
    if (value !== null && value !== undefined && value !== '') query.set(key, String(value))
  }
  return query.size ? `?${query.toString()}` : ''
}

export async function fetchProjectReviews(
  input: {
    projectId: string
    status?: ReviewProjectionWire['status']
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ReviewProjectionWire[]> {
  const reviews: ReviewProjectionWire[] = []
  let cursor: string | null = null

  do {
    const suffix = querySuffix([
      ['status', input.status],
      ['cursor', cursor],
      ['limit', 100],
    ])
    const result = await transport.request<components['schemas']['ReviewPage']>({
      method: 'GET',
      path: `/projects/${encodeURIComponent(input.projectId)}/reviews${suffix}`,
      signal: input.signal,
    })
    if (!result.ok) throw runtimeFailure(result)
    if (!isRecord(result.data) || !Array.isArray(result.data.items)) invalidResponse()

    reviews.push(...result.data.items.map((review) => requireReview(review, {
      projectId: input.projectId,
    })))
    const nextCursor = result.data.next_cursor ?? null
    if (nextCursor && nextCursor === cursor) invalidResponse()
    cursor = nextCursor
  } while (cursor)

  return reviews
}

export async function fetchReview(
  reviewId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ReviewProjectionWire> {
  const result = await transport.request<ReviewProjectionWire>({
    method: 'GET',
    path: `/reviews/${encodeURIComponent(reviewId)}`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireReview(result.data, { reviewId })
}

export async function fetchReviewWorkspace(
  reviewId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ReviewWorkspaceWire> {
  const result = await transport.request<ReviewWorkspaceWire>({
    method: 'GET',
    path: `/reviews/${encodeURIComponent(reviewId)}/workspace`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data)
    || !isRecord(result.data.session)
    || !isRecord(result.data.project)
    || !isRecord(result.data.participants)
    || !isRecord(result.data.capabilities)) invalidResponse()
  requireReview(result.data.session, { reviewId })
  return result.data
}

export async function fetchReviewConfiguration(
  projectId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<ReviewConfigurationWire> {
  const result = await transport.request<ReviewConfigurationWire>({
    method: 'GET',
    path: `/projects/${encodeURIComponent(projectId)}/review-configuration`,
    signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data)
    || result.data.project_id !== projectId
    || typeof result.data.etag !== 'string'
    || !Array.isArray(result.data.milestones)) invalidResponse()
  return result.data
}

export async function setMilestoneCheck(
  input: {
    projectId: string
    milestoneCheckId: string
    completed: boolean
    expectedEtag: string
    identity: ReviewCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ReviewConfigurationWire> {
  const body: components['schemas']['SetMilestoneCheckCommand'] = {
    completed: input.completed,
  }
  const result = await transport.request<ReviewConfigurationWire, typeof body>({
    method: 'PATCH',
    path: `/projects/${encodeURIComponent(input.projectId)}/review-configuration/milestone-checks/${encodeURIComponent(input.milestoneCheckId)}`,
    headers: { 'If-Match': input.expectedEtag },
    body,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  if (!isRecord(result.data)
    || result.data.project_id !== input.projectId
    || typeof result.data.etag !== 'string'
    || !Array.isArray(result.data.milestones)) invalidResponse()
  return result.data
}

export async function completeReviewReviewer(
  input: {
    reviewId: string
    identity: ReviewCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ReviewProjectionWire> {
  const result = await transport.request<
    ReviewProjectionWire,
    components['schemas']['CompleteReviewerCommand']
  >({
    method: 'POST',
    path: `/reviews/${encodeURIComponent(input.reviewId)}/reviewers/me/complete`,
    body: {},
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireReview(result.data, { reviewId: input.reviewId })
}

export async function finalizeReviewDecision(
  input: {
    reviewId: string
    command: FinalizeDecisionCommandWire
    identity: ReviewCommandIdentity
    signal?: AbortSignal
  },
  transport: CommandTransport = defaultTransport(),
): Promise<ReviewProjectionWire> {
  const result = await transport.request<ReviewProjectionWire, FinalizeDecisionCommandWire>({
    method: 'POST',
    path: `/reviews/${encodeURIComponent(input.reviewId)}/decision`,
    body: input.command,
    operationId: input.identity.operationId,
    idempotencyKey: input.identity.idempotencyKey,
    signal: input.signal,
  })
  if (!result.ok) throw runtimeFailure(result)
  return requireReview(result.data, { reviewId: input.reviewId })
}
