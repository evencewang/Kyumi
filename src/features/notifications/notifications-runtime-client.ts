import {
  createCommandTransport,
  createSupabaseTransportAuthPort,
  type CommandTransport,
  type TransportFailure,
} from '@/features/_shared'
import type { components } from '@/features/_shared'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'

import type {
  ChannelChoice,
  EmailSubscription,
  NotificationChannel,
  NotificationPreferenceChange,
  NotificationPreferences,
  NotificationTopicSetting,
  ProjectNotificationOverride,
  UnsubscribeTarget,
} from './types'

type Wire = components['schemas']

export class NotificationsRuntimeError extends Error {
  readonly status: number | null
  readonly code: string

  constructor(message: string, status: number | null, code = 'notifications_failed') {
    super(message)
    this.name = 'NotificationsRuntimeError'
    this.status = status
    this.code = code
  }
}

function defaultTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: createSupabaseTransportAuthPort(),
  })
}

// The unsubscribe page is opened from an email, usually signed out.
function publicTransport(): CommandTransport {
  return createCommandTransport({
    baseUrl: getBackendApiBaseUrl(),
    auth: { getAccessToken: async () => null },
  })
}

function failure(result: TransportFailure): NotificationsRuntimeError {
  return new NotificationsRuntimeError(result.message, result.status, result.code)
}

function invalid(): never {
  throw new NotificationsRuntimeError('Email settings came back in an unexpected shape.', 500, 'invalid_response')
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : invalid()
}

function flag(value: unknown): boolean {
  return typeof value === 'boolean' ? value : invalid()
}

function nullableFlag(value: unknown): boolean | null {
  return value === null ? null : flag(value)
}

/**
 * Every channel the app can show. A channel the server adds is refused here until the app learns
 * it; this record fails the build first when the generated schema gains one.
 */
const CHANNELS: Record<Wire['NotificationChannelSetting']['channel'], NotificationChannel> = {
  email: 'email',
  in_app: 'in_app',
}

function channel(value: unknown): NotificationChannel {
  return typeof value === 'string' && Object.hasOwn(CHANNELS, value)
    ? CHANNELS[value as keyof typeof CHANNELS]
    : invalid()
}

function parseSubscriptions(value: unknown): EmailSubscription[] {
  if (!record(value) || !Array.isArray(value.subscriptions)) invalid()
  return value.subscriptions.map((item: unknown) => {
    if (!record(item)) invalid()
    return {
      topic: text(item.topic),
      label: text(item.label),
      description: text(item.description),
      subscribed: flag(item.subscribed),
      locked: flag(item.locked),
    }
  })
}

function parseChannelChoice(item: unknown): ChannelChoice {
  if (!record(item)) invalid()
  return {
    channel: channel(item.channel),
    defaultSubscribed: flag(item.default_subscribed),
    organizationSubscribed: nullableFlag(item.organization_subscribed),
    subscribed: flag(item.subscribed),
  }
}

/**
 * The topic's per-channel values. The served top-level values repeat the email channel's (for
 * clients from before channels), so they are not read; `channels` must start with email and name
 * each channel once.
 */
function parseTopicSetting(item: unknown): NotificationTopicSetting {
  if (!record(item) || !Array.isArray(item.channels)) invalid()
  const channels = item.channels.map(parseChannelChoice)
  const named = new Set(channels.map((choice) => choice.channel))
  if (channels[0]?.channel !== 'email' || named.size !== channels.length) invalid()
  return {
    topic: text(item.topic),
    label: text(item.label),
    description: text(item.description),
    channels,
  }
}

function parseOverride(item: unknown): ProjectNotificationOverride {
  if (!record(item)) invalid()
  return {
    projectId: text(item.project_id),
    topic: text(item.topic),
    channel: channel(item.channel),
    subscribed: flag(item.subscribed),
  }
}

function parsePreferences(value: unknown): NotificationPreferences {
  if (!record(value) || !Array.isArray(value.topics) || !Array.isArray(value.project_overrides)) invalid()
  return {
    topics: value.topics.map(parseTopicSetting),
    projectOverrides: value.project_overrides.map(parseOverride),
  }
}

function parseTarget(value: unknown): UnsubscribeTarget {
  if (!record(value)) invalid()
  const scope = value.scope
  if (scope !== 'person' && scope !== 'organization' && scope !== 'project') invalid()
  const name = (field: unknown) => (field === null ? null : text(field))
  return {
    topic: text(value.topic),
    label: text(value.label),
    scope,
    organizationName: name(value.organization_name),
    projectName: name(value.project_name),
  }
}

export async function fetchEmailSubscriptions(
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<EmailSubscription[]> {
  const result = await transport.request<unknown>({ method: 'GET', path: '/me/email-subscriptions', signal })
  if (!result.ok) throw failure(result)
  return parseSubscriptions(result.data)
}

export async function setEmailSubscription(
  topic: string,
  subscribed: boolean,
  transport: CommandTransport = defaultTransport(),
): Promise<EmailSubscription[]> {
  const result = await transport.request<unknown, { topic: string; subscribed: boolean }>({
    method: 'PUT',
    path: '/me/email-subscriptions',
    body: { topic, subscribed },
  })
  if (!result.ok) throw failure(result)
  return parseSubscriptions(result.data)
}

/**
 * Requests on an organization's preferences name it, so the transport refuses one that would go out
 * under another organization (`organization_context_conflict`) instead of reading or saving there.
 */
function organizationHeaders(organizationId: string) {
  return { 'X-Kyumi-Organization-Id': organizationId }
}

export async function fetchNotificationPreferences(
  organizationId: string,
  signal?: AbortSignal,
  transport: CommandTransport = defaultTransport(),
): Promise<NotificationPreferences> {
  const result = await transport.request<unknown>({
    method: 'GET',
    path: '/notification-preferences/current',
    headers: organizationHeaders(organizationId),
    signal,
  })
  if (!result.ok) throw failure(result)
  return parsePreferences(result.data)
}

/**
 * One channel's choice, organization-wide or for one project; the other channels are untouched.
 * `subscribed: null` clears the choice, so the organization choice or the channel's default applies.
 */
export async function setNotificationPreference(
  organizationId: string,
  change: NotificationPreferenceChange,
  transport: CommandTransport = defaultTransport(),
): Promise<NotificationPreferences> {
  const result = await transport.request<unknown, Wire['SetNotificationPreferenceCommand']>({
    method: 'PUT',
    path: '/notification-preferences/current',
    headers: organizationHeaders(organizationId),
    body: {
      topic: change.topic,
      project_id: change.projectId,
      channel: change.channel,
      subscribed: change.subscribed,
    },
  })
  if (!result.ok) throw failure(result)
  return parsePreferences(result.data)
}

export async function resolveEmailUnsubscribe(
  token: string,
  transport: CommandTransport = publicTransport(),
): Promise<UnsubscribeTarget> {
  const result = await transport.request<unknown, { token: string }>({
    method: 'POST',
    path: '/public/email-unsubscribe/resolve',
    body: { token },
    auth: 'optional',
  })
  if (!result.ok) throw failure(result)
  return parseTarget(result.data)
}

export async function confirmEmailUnsubscribe(
  token: string,
  transport: CommandTransport = publicTransport(),
): Promise<UnsubscribeTarget> {
  const result = await transport.request<unknown, { token: string }>({
    method: 'POST',
    path: '/public/email-unsubscribe',
    body: { token },
    auth: 'optional',
  })
  if (!result.ok) throw failure(result)
  return parseTarget(result.data)
}
