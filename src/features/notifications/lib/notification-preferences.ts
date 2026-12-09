import type {
  ChannelChoice,
  EmailSubscription,
  NotificationChannel,
  NotificationPreferenceChange,
  NotificationPreferences,
  NotificationTopicSetting,
  ProjectChoice,
} from '../types'

/** The topic's values on one channel, or null when the topic is not sent on that channel. */
export function channelChoice(topic: NotificationTopicSetting, channel: NotificationChannel): ChannelChoice | null {
  return topic.channels.find((item) => item.channel === channel) ?? null
}

/** A project's choice for one topic on one channel. */
export function projectChoice(
  preferences: NotificationPreferences,
  projectId: string,
  topic: string,
  channel: NotificationChannel,
): ProjectChoice {
  const override = preferences.projectOverrides.find(
    (item) => item.projectId === projectId && item.topic === topic && item.channel === channel,
  )
  if (!override) return 'inherit'
  return override.subscribed ? 'on' : 'off'
}

export function choiceToSubscribed(choice: ProjectChoice): boolean | null {
  if (choice === 'inherit') return null
  return choice === 'on'
}

/**
 * The stored choice a change replaces (null when there is none), so a failed change can put back
 * exactly what it changed and nothing another change did meanwhile.
 */
export function storedPreference(
  preferences: NotificationPreferences,
  change: Omit<NotificationPreferenceChange, 'subscribed'>,
): boolean | null {
  if (change.projectId !== null) {
    return choiceToSubscribed(projectChoice(preferences, change.projectId, change.topic, change.channel))
  }
  const topic = preferences.topics.find((item) => item.topic === change.topic)
  return (topic && channelChoice(topic, change.channel)?.organizationSubscribed) ?? null
}

/** The optimistic view of a person topic change. */
export function withSubscription(
  subscriptions: EmailSubscription[],
  topic: string,
  subscribed: boolean,
): EmailSubscription[] {
  return subscriptions.map((item) => (item.topic === topic && !item.locked ? { ...item, subscribed } : item))
}

/**
 * The optimistic view of an organization topic change on one channel, organization-wide or for one
 * project. The topic's other channels, and a channel the topic is not sent on, are left as they are.
 */
export function withPreference(
  preferences: NotificationPreferences,
  change: NotificationPreferenceChange,
): NotificationPreferences {
  const topic = preferences.topics.find((item) => item.topic === change.topic)
  if (!topic || !channelChoice(topic, change.channel)) return preferences
  if (change.projectId === null) {
    return {
      ...preferences,
      topics: preferences.topics.map((item) => {
        if (item !== topic) return item
        return {
          ...item,
          channels: item.channels.map((choice) => {
            if (choice.channel !== change.channel) return choice
            return {
              ...choice,
              organizationSubscribed: change.subscribed,
              subscribed: change.subscribed ?? choice.defaultSubscribed,
            }
          }),
        }
      }),
    }
  }
  const others = preferences.projectOverrides.filter((item) => !(
    item.projectId === change.projectId && item.topic === change.topic && item.channel === change.channel
  ))
  return {
    ...preferences,
    projectOverrides: change.subscribed === null
      ? others
      : [
          ...others,
          { projectId: change.projectId, topic: change.topic, channel: change.channel, subscribed: change.subscribed },
        ],
  }
}
