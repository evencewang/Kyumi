/** A person topic (product updates, service notices). */
export interface EmailSubscription {
  topic: string
  label: string
  description: string
  subscribed: boolean
  /** A topic that cannot be turned off. */
  locked: boolean
}

/** Where an organization topic reaches a person: email, or the Inbox (`in_app`). */
export type NotificationChannel = 'email' | 'in_app'

/** An organization topic on one channel in the active organization. */
export interface ChannelChoice {
  channel: NotificationChannel
  defaultSubscribed: boolean
  /** The caller's organization-wide choice on this channel, or null when they never made one. */
  organizationSubscribed: boolean | null
  /** What applies across the organization on this channel. */
  subscribed: boolean
}

/** An organization topic (Issue activity) in the active organization. */
export interface NotificationTopicSetting {
  topic: string
  label: string
  description: string
  /** Every channel the topic uses, email first; a channel left out is not sent for this topic. */
  channels: ChannelChoice[]
}

export interface ProjectNotificationOverride {
  projectId: string
  topic: string
  channel: NotificationChannel
  subscribed: boolean
}

export interface NotificationPreferences {
  topics: NotificationTopicSetting[]
  projectOverrides: ProjectNotificationOverride[]
}

/**
 * One choice for an organization topic on one channel, organization-wide (`projectId` null) or
 * for one project. `subscribed: null` clears it, so the organization choice or the default applies.
 */
export interface NotificationPreferenceChange {
  topic: string
  projectId: string | null
  channel: NotificationChannel
  subscribed: boolean | null
}

/** A project's choice for one topic on one channel: follow the organization, or its own on or off. */
export type ProjectChoice = 'inherit' | 'on' | 'off'

export interface UnsubscribeTarget {
  topic: string
  label: string
  scope: 'person' | 'organization' | 'project'
  organizationName: string | null
  projectName: string | null
}
