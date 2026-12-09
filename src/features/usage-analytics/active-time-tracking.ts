import { documentVisibilityPort } from '@/features/_shared'
import {
  analyticsEnabled,
  analyticsPath,
  onBeforeAnalyticsReset,
  track,
  type AnalyticsSurface,
} from '@/lib/analytics'

import { createActiveTimeTracker, type ActiveTimeTracker } from './lib/active-time'

// The tracker's key is `<surface>|<page>` (refine-product-analytics D4). The page is always
// `analyticsPath` output, which never contains `|`, so the first `|` splits them again.
type ActiveTimeKey = `${AnalyticsSurface}|${string}`

// One tracker per tab, for the page's lifetime; started from main.tsx once analytics is on.
let tracker: ActiveTimeTracker<ActiveTimeKey> | null = null
let stopFlushBeforeReset: (() => void) | null = null
let surface: AnalyticsSurface = 'other'
let page = '/'

function currentKey(): ActiveTimeKey {
  return `${surface}|${page}`
}

function sendActiveTime(key: ActiveTimeKey, seconds: number, unloading: boolean): void {
  const split = key.indexOf('|')
  track(
    'active_time',
    { surface: key.slice(0, split) as AnalyticsSurface, page: key.slice(split + 1), seconds },
    { unloading },
  )
}

export function startActiveTimeTracking(): void {
  if (tracker || !analyticsEnabled() || typeof window === 'undefined') return
  // The load's first seconds belong to the page it opened, before the router's first page change.
  setActiveTimePage(window.location.pathname)
  tracker = createActiveTimeTracker<ActiveTimeKey>(currentKey(), {
    now: () => Date.now(),
    isVisible: () => documentVisibilityPort.state() === 'visible',
    onVisibilityChange: documentVisibilityPort.subscribe,
    input: window,
    setInterval: (callback, ms) => window.setInterval(callback, ms),
    clearInterval: (handle) => window.clearInterval(handle as number),
    send: sendActiveTime,
  })
  // The time so far belongs to the person and organization leaving, so it goes before the
  // identity resets or the tab switches organization.
  stopFlushBeforeReset = onBeforeAnalyticsReset(() => tracker?.flush())
}

/** Ends the tracker after sending what it counted, and forgets its surface and page. The app keeps
 * one for the page's lifetime and never calls this; tests stop it so each starts a fresh tab. */
export function stopActiveTimeTracking(): void {
  tracker?.stop()
  stopFlushBeforeReset?.()
  tracker = null
  stopFlushBeforeReset = null
  surface = 'other'
  page = '/'
}

export function setActiveTimeSurface(next: AnalyticsSurface): void {
  surface = next
  tracker?.setKey(currentKey())
}

/** The route path the time is spent on, redacted here as a page view's path is. */
export function setActiveTimePage(pathname: string): void {
  page = analyticsPath(pathname)
  tracker?.setKey(currentKey())
}
