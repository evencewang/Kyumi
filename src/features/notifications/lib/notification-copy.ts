import type { NotificationChannel, NotificationTopicSetting } from '../types'

/** The channels Settings shows, in column order. */
export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = ['email', 'in_app']

const CHANNEL_LABELS: Record<NotificationChannel, string> = {
  email: 'Email',
  in_app: 'In-app',
}

export function channelLabel(channel: NotificationChannel): string {
  return CHANNEL_LABELS[channel]
}

/**
 * Topics whose channels reach different people, so one description would mislead. Activity email
 * goes to the person who raised the Issue; the Inbox gets activity on every Issue the person
 * follows (OpenSpec activity-inbox, decision Q14: the catalog's copy is email's).
 */
const CHANNEL_DESCRIPTIONS: Partial<Record<string, Partial<Record<NotificationChannel, string>>>> = {
  'issue.activity': {
    email: 'An Issue you raised gets a comment, or is closed or reopened.',
    in_app: 'Activity on Issues you follow.',
  },
}

/**
 * What the topic sends, as lines to show under its label: the catalog's description, or one line
 * per channel the topic uses when its channels differ.
 */
export function topicDescriptions(
  topic: Pick<NotificationTopicSetting, 'topic' | 'description' | 'channels'>,
): { channel: NotificationChannel | null; text: string }[] {
  const byChannel = CHANNEL_DESCRIPTIONS[topic.topic]
  if (!byChannel) return [{ channel: null, text: topic.description }]
  return topic.channels.map(({ channel }) => ({ channel, text: byChannel[channel] ?? topic.description }))
}
