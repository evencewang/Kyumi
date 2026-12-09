import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type { InviteLifetime } from './lib/invite-lifetime'

export type OrganizationRuntimeRecord = Record<string, unknown>

export class OrganizationRuntimeError extends Error {
  readonly code: string
  readonly status: number | null

  constructor(failure: TransportFailure) {
    super(failure.message)
    this.name = 'OrganizationRuntimeError'
    this.code = failure.code
    this.status = failure.status
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

function record(value: unknown): OrganizationRuntimeRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as OrganizationRuntimeRecord
}

function records(value: unknown): OrganizationRuntimeRecord[] {
  if (!Array.isArray(value)) invalid()
  return value.map(record)
}

function invalid(): never {
  throw new Error('The organization service returned an unexpected result.')
}

function failed(result: TransportFailure): never {
  throw new OrganizationRuntimeError(result)
}

export async function bootstrapOrganizationRuntime(
  input: { name: string; slug?: string; operationId?: string },
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord> {
  const operationId = input.operationId ?? crypto.randomUUID()
  const result = await transport.request<OrganizationRuntimeRecord, {
    name: string
    slug?: string
  }>({
    method: 'POST',
    path: '/organizations/bootstrap',
    body: { name: input.name, ...(input.slug ? { slug: input.slug } : {}) },
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record(result.data)
}

export async function fetchOrganizationMembersRuntime(
  organizationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord[]> {
  const result = await transport.request<OrganizationRuntimeRecord[]>({
    method: 'GET',
    path: `/organizations/${encodeURIComponent(organizationId)}/members`,
    signal,
  })
  if (!result.ok) failed(result)
  return records(result.data)
}

export async function fetchOrganizationInvitesRuntime(
  organizationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord[]> {
  const result = await transport.request<OrganizationRuntimeRecord[]>({
    method: 'GET',
    path: `/organizations/${encodeURIComponent(organizationId)}/invites`,
    signal,
  })
  if (!result.ok) failed(result)
  return records(result.data)
}

export async function createOrganizationInviteRuntime(
  input: {
    organizationId: string
    email: string
    roleKey: string
    /** How long the link lasts; without it, the server's default week. */
    expiresIn?: InviteLifetime
    operationId?: string
  },
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord> {
  const operationId = input.operationId ?? crypto.randomUUID()
  const result = await transport.request<OrganizationRuntimeRecord, {
    email: string
    role_key: string
    expires_in?: InviteLifetime
  }>({
    method: 'POST',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/invites`,
    body: {
      email: input.email,
      role_key: input.roleKey,
      ...(input.expiresIn ? { expires_in: { value: input.expiresIn.value, unit: input.expiresIn.unit } } : {}),
    },
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record(result.data)
}

/** Withdraw a pending invite (#123); the answer is the invite, revoked. */
export async function withdrawOrganizationInviteRuntime(
  input: { organizationId: string; inviteId: string },
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<OrganizationRuntimeRecord>({
    method: 'DELETE',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/invites/${encodeURIComponent(input.inviteId)}`,
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record(result.data)
}

export async function resolveOrganizationInviteRuntime(
  token: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord | null> {
  const result = await transport.request<OrganizationRuntimeRecord | null, { token: string }>({
    method: 'POST',
    path: '/organization-invites/resolve',
    body: { token },
    auth: 'optional',
    signal,
  })
  if (!result.ok) failed(result)
  return result.data === null ? null : record(result.data)
}

export async function acceptOrganizationInviteRuntime(
  token: string,
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<OrganizationRuntimeRecord, { token: string }>({
    method: 'POST',
    path: '/organization-invites/accept',
    body: { token },
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record(result.data)
}

export async function removeOrganizationMemberRuntime(
  input: { organizationId: string; userId: string },
  transport: CommandTransport = defaultTransport(),
): Promise<void> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<null>({
    method: 'DELETE',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/members/${encodeURIComponent(input.userId)}`,
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
}

export async function changeOrganizationMemberRoleRuntime(
  input: { organizationId: string; userId: string; roleKey: string },
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<OrganizationRuntimeRecord, { role_key: string }>({
    method: 'PATCH',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/members/${encodeURIComponent(input.userId)}/role`,
    body: { role_key: input.roleKey },
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record(result.data)
}

/** What removing a person takes, for the owner's confirm (contract §4.7). */
export interface MemberRemovalPreview {
  drafts: number
  asksWithdrawn: number
  asksSentBack: number
  tasksScrapped: number
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) invalid()
  return value
}

export async function previewOrganizationMemberRemovalRuntime(
  input: { organizationId: string; userId: string },
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<MemberRemovalPreview> {
  const result = await transport.request<OrganizationRuntimeRecord>({
    method: 'POST',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/members/${encodeURIComponent(input.userId)}/remove-preview`,
    signal,
  })
  if (!result.ok) failed(result)
  const preview = record(result.data)
  return {
    drafts: count(preview.drafts),
    asksWithdrawn: count(preview.asks_withdrawn),
    asksSentBack: count(preview.asks_sent_back),
    tasksScrapped: count(preview.tasks_scrapped),
  }
}

export async function transferOrganizationOwnershipRuntime(
  input: { organizationId: string; userId: string },
  transport: CommandTransport = defaultTransport(),
): Promise<OrganizationRuntimeRecord> {
  const operationId = crypto.randomUUID()
  const result = await transport.request<OrganizationRuntimeRecord, { user_id: string }>({
    method: 'POST',
    path: `/organizations/${encodeURIComponent(input.organizationId)}/ownership-transfer`,
    body: { user_id: input.userId },
    operationId,
    idempotencyKey: operationId,
  })
  if (!result.ok) failed(result)
  return record(result.data)
}
