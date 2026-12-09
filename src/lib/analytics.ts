import posthog, { type CaptureResult, type PostHogConfig, type Properties } from 'posthog-js'

/**
 * Product analytics (OpenSpec changes add-product-analytics D2/D5/D8/D9, refine-product-analytics
 * D1/D2/D4, activity-inbox D8).
 *
 * The browser sends only what only the browser knows: page paths, active time by surface and
 * page, file opens, and the Inbox's item opens and mark-all-reads (the kind of item opened, and how
 * many items a mark-all-read read). Every fact that comes from a database write is sent by the API after its commit. Nothing
 * is captured automatically (no clicks, recordings, heatmaps, flags or remote config), people are
 * their account UUID, organizations are a group keyed by UUID whose only property is the name, and
 * every URL leaves as origin plus a redacted path: no query, no fragment, no token.
 *
 * Nothing here does anything until `initAnalytics()` runs with `VITE_POSTHOG_KEY`; it is called
 * once from `main.tsx`, so tests and keyless builds never start PostHog. A local run (the dev
 * server, or a local host) never starts it either, unless `VITE_POSTHOG_ALLOW_LOCAL` is `true`
 * (refine-product-analytics D1).
 */

export type AnalyticsSurface = 'tree' | 'viewer_3d' | 'viewer_2d' | 'comments' | 'other'

/** Why an Inbox item reached its person (OpenSpec activity-inbox D8): the item's kind, an enum. */
export type AnalyticsInboxKind =
  | 'mentioned'
  | 'task_assigned'
  | 'commented'
  | 'closed'
  | 'reopened'
  | 'raised'

/** Why live presence could not connect (add-live-presence D14). At most one per reconnect cycle. */
export type PresenceFailureReason =
  | 'ticket_forbidden'
  | 'ticket_unavailable'
  | 'ticket_rejected'
  | 'relay_unreachable'
  | 'disabled'
  | 'protocol_unsupported'
  | 'too_many'

/** The most other people a presence session saw at once, bucketed. */
export type PresencePeersBucket = '0' | '1' | '2-4' | '5-9' | '10+'

/** The browser's event catalog: only IDs, enums, numbers and `analyticsPath` output. */
export interface AnalyticsEvents {
  active_time: { surface: AnalyticsSurface; page: string; seconds: number }
  file_opened: { project_id: string; file_version_id: string; view: '3d' | '2d' }
  /** An Inbox item opened: its kind alone, never the Issue, the actor or the excerpt. */
  inbox_item_opened: { kind: AnalyticsInboxKind }
  /** A mark-all-read that the server committed: how many items it read. */
  inbox_marked_all_read: { count: number }
  presence_connect_failed: { reason: PresenceFailureReason }
  presence_session: { max_peers_bucket: PresencePeersBucket; seconds: number }
}

const DEFAULT_HOST = 'https://us.i.posthog.com'
const ORGANIZATION_GROUP = 'organization'

// Every static segment of the app's routes (src/App.tsx). Any other segment (an ID, an invite
// token, a stale or unknown route) leaves as `:id`.
const ROUTE_WORDS = new Set([
  'account', 'activity', 'api-sessions', 'approve', 'auth', 'confirm', 'dashboard', 'documents',
  'email', 'fai', 'invite', 'lab-test', 'login', 'milestone', 'new', 'org', 'organization',
  'project', 'projects', 'queue', 'quick-reviews', 'report', 'reset-password', 'reviews',
  'settings', 'setup', 'shared', 'signup', 'unsubscribe', 'upload',
])

/** A path with every segment that is not a route word replaced by `:id`. */
export function analyticsPath(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean)
  return `/${segments.map((segment) => (ROUTE_WORDS.has(segment) ? segment : ':id')).join('/')}`
}

function redactUrl(value: string): string {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return value
    return `${url.origin}${analyticsPath(url.pathname)}`
  } catch {
    return value // `$direct` and other non-URL values
  }
}

function redactBag(bag: Properties | undefined): void {
  if (!bag) return
  for (const [key, value] of Object.entries(bag)) {
    if (typeof value !== 'string') continue
    if (/(url|referrer)$/i.test(key)) bag[key] = redactUrl(value)
    else if (/pathname$/i.test(key)) bag[key] = analyticsPath(value)
  }
}

/** `before_send`: every URL-valued property, person properties included, to origin + redacted path. */
export function redactCapture(capture: CaptureResult | null): CaptureResult | null {
  if (!capture) return capture
  redactBag(capture.properties)
  redactBag(capture.$set)
  redactBag(capture.$set_once)
  return capture
}

const CAPTURE_NOTHING_AUTOMATICALLY: Partial<PostHogConfig> = {
  person_profiles: 'identified_only',
  persistence: 'localStorage',
  autocapture: false,
  rageclick: false,
  capture_dead_clicks: false,
  capture_heatmaps: false,
  capture_exceptions: false,
  capture_performance: false,
  capture_pageview: false,
  capture_pageleave: false,
  disable_scroll_properties: true,
  disable_session_recording: true,
  disable_surveys: true,
  disable_product_tours: true,
  disable_conversations: true,
  disable_web_experiments: true,
  advanced_disable_flags: true,
  disable_external_dependency_loading: true,
  save_referrer: false,
  save_campaign_params: false,
  mask_personal_data_properties: true,
  disable_capture_url_hashes: true,
}

// The last group call sent (`<distinct id>|<organization id>|<name>`), kept for the tab session so
// a reload does not send it again (refine-product-analytics D2). Memory alone when storage throws.
const SENT_GROUP_STORAGE = 'kyumi:analytics-group'

let started = false
let organizationId: string | null = null
let sentGroup: string | null = null
let lastPagePath: string | null = null
const beforeReset = new Set<() => void>()

/** Analytics never breaks the app: an SDK or listener failure is dropped (and shown in dev). */
function safely(action: () => void): void {
  try {
    action()
  } catch (error) {
    if (import.meta.env.DEV) console.warn('[analytics]', error)
  }
}

interface AnalyticsEnv {
  VITE_POSTHOG_KEY?: string
  VITE_POSTHOG_HOST?: string
  DEV?: boolean
  VITE_POSTHOG_ALLOW_LOCAL?: string
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost'
    || hostname === '127.0.0.1'
    || hostname === '[::1]'
    || hostname.endsWith('.localhost')
  )
}

/** Starts PostHog once, if this build has a key and is not a local run: the dev server (also when
 * opened on a LAN address) or a local host (`vite preview`), unless the build allows local
 * analytics for a deliberate live check. Returns whether analytics is on. */
export function initAnalytics(
  env: AnalyticsEnv = {
    VITE_POSTHOG_KEY: import.meta.env.VITE_POSTHOG_KEY,
    VITE_POSTHOG_HOST: import.meta.env.VITE_POSTHOG_HOST,
    DEV: import.meta.env.DEV,
    VITE_POSTHOG_ALLOW_LOCAL: import.meta.env.VITE_POSTHOG_ALLOW_LOCAL,
  },
  hostname = window.location.hostname,
): boolean {
  const key = env.VITE_POSTHOG_KEY?.trim()
  if (started || !key) return started
  const local = env.DEV === true || isLocalHost(hostname)
  if (local && env.VITE_POSTHOG_ALLOW_LOCAL !== 'true') return false
  safely(() => {
    posthog.init(key, {
      ...CAPTURE_NOTHING_AUTOMATICALLY,
      api_host: env.VITE_POSTHOG_HOST?.trim() || DEFAULT_HOST,
      ui_host: 'https://us.posthog.com',
      before_send: redactCapture,
    })
    started = true
  })
  return started
}

export function analyticsEnabled(): boolean {
  return started
}

/** Runs `listener` just before the identity resets (a sign-out or a different person) or the tab's
 * organization changes, so what belongs to the person and organization leaving is sent as theirs.
 * Returns an unsubscribe. */
export function onBeforeAnalyticsReset(listener: () => void): () => void {
  beforeReset.add(listener)
  return () => {
    beforeReset.delete(listener)
  }
}

function isIdentified(): boolean {
  return posthog.get_property('$user_state') === 'identified'
}

function lastSentGroup(): string | null {
  if (sentGroup === null) {
    try {
      sentGroup = window.sessionStorage.getItem(SENT_GROUP_STORAGE)
    } catch {
      // memory only
    }
  }
  return sentGroup
}

function rememberSentGroup(groupKey: string | null): void {
  sentGroup = groupKey
  try {
    if (groupKey === null) window.sessionStorage.removeItem(SENT_GROUP_STORAGE)
    else window.sessionStorage.setItem(SENT_GROUP_STORAGE, groupKey)
  } catch {
    // memory only
  }
}

function reset(): void {
  for (const listener of beforeReset) safely(listener)
  posthog.reset()
  rememberSentGroup(null)
}

/** Keep PostHog's person equal to the signed-in account (its UUID), or anonymous. Idempotent:
 * call it on every session change. */
export function syncAnalyticsPerson(userId: string | null): void {
  if (!started) return
  safely(() => {
    if (userId === null) {
      if (isIdentified()) reset()
      return
    }
    if (posthog.get_distinct_id() === userId && isIdentified()) return
    if (isIdentified()) reset()
    posthog.identify(userId)
  })
}

/** This tab's organization: every event carries it, and its name is set on the group, but not sent
 * again in the tab session while the person, organization and name are the ones last sent. A load
 * starts with no organization until the memberships arrive, so `null` leaves the group but keeps
 * what was sent; only an identity reset forgets it. A skipped call sends nothing at all, not even
 * a property-less `group`: `withOrganization` adds the organization to each of our events. */
export function setAnalyticsOrganization(id: string | null, name?: string | null): void {
  if (started && organizationId !== null && id !== organizationId) {
    for (const listener of beforeReset) safely(listener)
  }
  organizationId = id
  if (!started) return
  safely(() => {
    if (id === null) {
      posthog.resetGroups()
      return
    }
    const groupKey = `${posthog.get_distinct_id()}|${id}|${name ?? ''}`
    if (lastSentGroup() === groupKey) return
    posthog.group(ORGANIZATION_GROUP, id, name ? { name } : undefined)
    rememberSentGroup(groupKey)
  })
}

function withOrganization(properties: Properties, organization: string | null = organizationId): Properties {
  return organization ? { ...properties, $groups: { [ORGANIZATION_GROUP]: organization } } : properties
}

/** Sends `event` as this tab's organization's, or as `options.organizationId`'s: the organization
 * an event that settles late belongs to (a change made in one organization and answered after the
 * tab switched to another), so it is not counted under the one switched to. */
export function track<E extends keyof AnalyticsEvents>(
  event: E,
  properties: AnalyticsEvents[E],
  options: { unloading?: boolean; organizationId?: string } = {},
): void {
  if (!started) return
  safely(() => {
    posthog.capture(
      event,
      withOrganization({ ...properties }, options.organizationId ?? organizationId),
      options.unloading ? { transport: 'sendBeacon', send_instantly: true } : undefined,
    )
  })
}

/** One page view per path: the same path again (a re-render, a remount on sign-in) sends none. */
export function trackPageview(pathname: string): void {
  if (!started || pathname === lastPagePath) return
  lastPagePath = pathname
  safely(() => {
    posthog.capture('$pageview', withOrganization({ $current_url: `${window.location.origin}${analyticsPath(pathname)}` }))
  })
}
