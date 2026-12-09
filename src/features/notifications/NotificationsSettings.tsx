import { useId } from 'react'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { KyumiCheckbox } from '@/components/ui/kyumi-forms'
import { useAuth } from '@/hooks/use-auth'
import { useProjects } from '@/hooks/use-projects'
import { cn } from '@/lib/utils'

import { channelLabel, NOTIFICATION_CHANNELS, topicDescriptions } from './lib/notification-copy'
import { channelChoice, choiceToSubscribed, projectChoice } from './lib/notification-preferences'
import type { NotificationChannel, NotificationTopicSetting, ProjectChoice } from './types'
import { useEmailSubscriptions, useNotificationPreferences } from './use-notification-settings'

const SELECT_CLASS =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30'

/**
 * Settings → Notifications (OpenSpec changes email-notifications and activity-inbox): Kyumi's own
 * updates by email, and the active organization's Issue notifications on each channel (Email, and
 * In-app for the Inbox), organization-wide and per project.
 */
export function NotificationsSettings({
  organizationId,
  organizationName,
}: {
  organizationId: string
  organizationName: string
}) {
  const { user } = useAuth()
  return (
    <div className="grid items-start gap-6 xl:grid-cols-2">
      <KyumiUpdatesCard userId={user?.id} />
      <IssueNotificationsCard userId={user?.id} organizationId={organizationId} organizationName={organizationName} />
    </div>
  )
}

function KyumiUpdatesCard({ userId }: { userId: string | undefined }) {
  const { subscriptions, isLoading, error, setSubscribed } = useEmailSubscriptions(userId)
  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium text-foreground">Kyumi updates</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {error ? <p className="text-sm text-destructive">Your email settings could not be loaded.</p> : null}
        {subscriptions.map((item) => (
          <div key={item.topic} className="space-y-1">
            <KyumiCheckbox
              checked={item.subscribed}
              disabled={item.locked}
              label={item.label}
              onCheckedChange={(checked) => setSubscribed(item.topic, checked)}
            />
            <p className="ml-7 text-xs text-muted-foreground">
              {item.description}
              {item.locked ? ' Always on.' : ''}
            </p>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

// The topic rows and each project's rows share these columns: what, Email, In-app.
const TOPIC_COLUMNS = 'grid grid-cols-[minmax(0,1fr)_3.5rem_3.5rem] gap-x-3'
const PROJECT_COLUMNS = 'grid grid-cols-2 gap-x-2 gap-y-1 sm:grid-cols-[minmax(0,1fr)_8rem_8rem] sm:items-center'

function IssueNotificationsCard({
  userId,
  organizationId,
  organizationName,
}: {
  userId: string | undefined
  organizationId: string
  organizationName: string
}) {
  const { preferences, isLoading, error, setPreference } = useNotificationPreferences(userId, organizationId)
  const { data: allProjects = [] } = useProjects(Boolean(userId))
  const projects = allProjects
    .flatMap((project) => (
      project.org_id === organizationId && project.name ? [{ id: project.id, name: project.name }] : []
    ))
    .sort((a, b) => a.name.localeCompare(b.name))

  return (
    <Card className="border border-border shadow-sm">
      <CardHeader>
        <CardTitle className="text-base font-medium text-foreground">
          Issue notifications in {organizationName}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {error ? <p className="text-sm text-destructive">Your notification settings could not be loaded.</p> : null}
        {preferences ? (
          <>
            <div className="space-y-3">
              <div aria-hidden="true" className={cn(TOPIC_COLUMNS, 'text-xs text-muted-foreground')}>
                <span />
                {NOTIFICATION_CHANNELS.map((channel) => (
                  <span key={channel} className="text-center">{channelLabel(channel)}</span>
                ))}
              </div>
              <ul className="space-y-4">
                {preferences.topics.map((topic) => (
                  <li key={topic.topic} className={cn(TOPIC_COLUMNS, 'items-start')} data-topic={topic.topic}>
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm text-foreground">{topic.label}</p>
                      {topicDescriptions(topic).map((line) => (
                        <p key={line.channel ?? 'all'} className="text-xs text-muted-foreground">
                          {line.channel ? `${channelLabel(line.channel)}: ` : ''}
                          {line.text}
                        </p>
                      ))}
                    </div>
                    {NOTIFICATION_CHANNELS.map((channel) => {
                      const choice = channelChoice(topic, channel)
                      return (
                        <div key={channel} className="flex justify-center">
                          {choice ? (
                            <KyumiCheckbox
                              checked={choice.subscribed}
                              label={<span className="sr-only">{topic.label}, {channelLabel(channel)}</span>}
                              onCheckedChange={(checked) => setPreference({
                                topic: topic.topic,
                                projectId: null,
                                channel,
                                subscribed: checked,
                              })}
                            />
                          ) : (
                            <NotSent topicLabel={topic.label} channel={channel} />
                          )}
                        </div>
                      )
                    })}
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-3">
              <h3 className="text-sm font-medium text-foreground">Per project</h3>
              <p className="text-xs text-muted-foreground">
                A project can follow the choices above or have its own, on each channel.
              </p>
              {projects.length === 0 ? (
                <p className="text-sm text-muted-foreground">No projects in this organization yet.</p>
              ) : (
                <ul className="divide-y divide-border">
                  {projects.map((project) => (
                    <ProjectRow
                      key={project.id}
                      projectId={project.id}
                      projectName={project.name}
                      topics={preferences.topics}
                      choice={(topic, channel) => projectChoice(preferences, project.id, topic, channel)}
                      onChange={(topic, channel, choice) => setPreference({
                        topic,
                        projectId: project.id,
                        channel,
                        subscribed: choiceToSubscribed(choice),
                      })}
                    />
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  )
}

/** A channel the topic is not sent on. */
function NotSent({ topicLabel, channel }: { topicLabel: string; channel: NotificationChannel }) {
  return (
    <span className="flex h-8 items-center text-sm text-muted-foreground">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{topicLabel}, {channelLabel(channel)}: not sent</span>
    </span>
  )
}

function ProjectRow({
  projectId,
  projectName,
  topics,
  choice,
  onChange,
}: {
  projectId: string
  projectName: string
  topics: NotificationTopicSetting[]
  choice: (topic: string, channel: NotificationChannel) => ProjectChoice
  onChange: (topic: string, channel: NotificationChannel, choice: ProjectChoice) => void
}) {
  const id = useId()
  return (
    <li className="space-y-2 py-3" data-project-id={projectId}>
      <p className="truncate text-sm font-medium text-foreground">{projectName}</p>
      <div className="space-y-2">
        <div aria-hidden="true" className={cn(PROJECT_COLUMNS, 'text-xs text-muted-foreground')}>
          <span className="hidden sm:block" />
          {NOTIFICATION_CHANNELS.map((channel) => <span key={channel}>{channelLabel(channel)}</span>)}
        </div>
        {topics.map((topic) => (
          <div key={topic.topic} className={PROJECT_COLUMNS} data-topic={topic.topic}>
            <p className="col-span-2 truncate text-xs text-muted-foreground sm:col-span-1">{topic.label}</p>
            {NOTIFICATION_CHANNELS.map((channel) => {
              const organization = channelChoice(topic, channel)
              if (!organization) return <NotSent key={channel} topicLabel={topic.label} channel={channel} />
              const selectId = `${id}-${topic.topic}-${channel}`
              return (
                <div key={channel} className="min-w-0">
                  <label className="sr-only" htmlFor={selectId}>
                    {topic.label}, {channelLabel(channel)}
                  </label>
                  <select
                    id={selectId}
                    className={SELECT_CLASS}
                    value={choice(topic.topic, channel)}
                    onChange={(event) => onChange(topic.topic, channel, event.target.value as ProjectChoice)}
                  >
                    <option value="inherit">As above ({organization.subscribed ? 'on' : 'off'})</option>
                    <option value="on">On</option>
                    <option value="off">Off</option>
                  </select>
                </div>
              )
            })}
          </div>
        ))}
      </div>
    </li>
  )
}
