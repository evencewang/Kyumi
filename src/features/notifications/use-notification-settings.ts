import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import {
  fetchEmailSubscriptions,
  fetchNotificationPreferences,
  setEmailSubscription,
  setNotificationPreference,
} from './notifications-runtime-client'
import { storedPreference, withPreference, withSubscription } from './lib/notification-preferences'
import type { EmailSubscription, NotificationPreferenceChange, NotificationPreferences } from './types'

export function emailSubscriptionsQueryKey(userId: string) {
  return ['notifications', 'email-subscriptions', userId] as const
}

export function notificationPreferencesQueryKey(userId: string, organizationId: string) {
  return ['notifications', 'preferences', userId, organizationId] as const
}

function notificationPreferenceChangesKey(queryKey: ReturnType<typeof notificationPreferencesQueryKey>) {
  return [...queryKey, 'change'] as const
}

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/** The caller's person topics, with an optimistic toggle that rolls back on failure. */
export function useEmailSubscriptions(userId: string | undefined) {
  const queryClient = useQueryClient()
  const queryKey = emailSubscriptionsQueryKey(userId ?? '')
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchEmailSubscriptions(signal),
    enabled: Boolean(userId),
    retry: false,
  })
  const mutation = useMutation({
    mutationFn: ({ topic, subscribed }: { topic: string; subscribed: boolean; queryKey: typeof queryKey }) => (
      setEmailSubscription(topic, subscribed)
    ),
    onMutate: async ({ topic, subscribed, queryKey: key }) => {
      await queryClient.cancelQueries({ queryKey: key })
      const previous = queryClient.getQueryData<EmailSubscription[]>(key)
      if (previous) queryClient.setQueryData(key, withSubscription(previous, topic, subscribed))
      return { previous }
    },
    onError: (error, { queryKey: key }, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous)
      toast.error(message(error, 'Could not save your email settings.'))
    },
    onSuccess: (subscriptions, { queryKey: key }) => queryClient.setQueryData(key, subscriptions),
  })
  return {
    subscriptions: query.data ?? [],
    isLoading: query.isLoading,
    error: query.error,
    setSubscribed: (topic: string, subscribed: boolean) => {
      if (userId) mutation.mutate({ topic, subscribed, queryKey })
    },
  }
}

/**
 * The caller's Issue notification choices in the active organization, per channel, each change
 * shown at once and then settled by the server.
 *
 * Changes on one key run one after another (`scope`), so the server answers them in order. While
 * more than one is out (Email then In-app toggled quickly), the one that answers first does not
 * take the server's preferences, which would show the later change undone until its own answer;
 * the last to answer takes them. A change that fails puts back only what it changed, says so, and
 * reads the preferences again, since a request whose answer never arrived may still have landed.
 *
 * Every read and change names the organization of its key, so a change still queued when the
 * person switches organization is refused rather than saved in the new one (then put back).
 */
export function useNotificationPreferences(userId: string | undefined, organizationId: string | null | undefined) {
  const queryClient = useQueryClient()
  const ready = Boolean(userId && organizationId)
  const queryKey = notificationPreferencesQueryKey(userId ?? '', organizationId ?? '')
  const query = useQuery({
    queryKey,
    queryFn: ({ queryKey: [, , , keyOrganizationId], signal }) => (
      fetchNotificationPreferences(keyOrganizationId, signal)
    ),
    enabled: ready,
    retry: false,
  })
  const changesKey = notificationPreferenceChangesKey(queryKey)
  // The mutation calling this is still counted while its own callbacks run.
  const lastOut = (key: typeof queryKey) => (
    queryClient.isMutating({ mutationKey: notificationPreferenceChangesKey(key) }) <= 1
  )
  const mutation = useMutation({
    mutationKey: changesKey,
    scope: { id: changesKey.join(':') },
    mutationFn: ({ change, queryKey: [, , , keyOrganizationId] }: {
      change: NotificationPreferenceChange
      queryKey: typeof queryKey
    }) => setNotificationPreference(keyOrganizationId, change),
    onMutate: async ({ change, queryKey: key }) => {
      await queryClient.cancelQueries({ queryKey: key })
      const current = queryClient.getQueryData<NotificationPreferences>(key)
      if (!current) return { shown: false, previous: null }
      queryClient.setQueryData(key, withPreference(current, change))
      return { shown: true, previous: storedPreference(current, change) }
    },
    onError: (error, { change, queryKey: key }, context) => {
      if (context?.shown) {
        queryClient.setQueryData<NotificationPreferences>(key, (current) => (
          current ? withPreference(current, { ...change, subscribed: context.previous }) : current
        ))
      }
      toast.error(message(error, 'Could not save your notification settings.'))
    },
    onSuccess: (preferences, { queryKey: key }) => {
      if (lastOut(key)) queryClient.setQueryData(key, preferences)
    },
    onSettled: (_preferences, error, { queryKey: key }) => {
      if (error && lastOut(key)) void queryClient.invalidateQueries({ queryKey: key, exact: true })
    },
  })
  return {
    preferences: query.data ?? null,
    isLoading: query.isLoading,
    error: query.error,
    setPreference: (change: NotificationPreferenceChange) => {
      if (ready) mutation.mutate({ change, queryKey })
    },
  }
}
