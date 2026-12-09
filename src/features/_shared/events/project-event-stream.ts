import type { TransportAuthPort } from '../transport'
import { SseFrameParser, type SseFrame } from './sse-parser'
import type { DomainEventEnvelopeV1, ProjectEventStreamHandlers } from './types'
import { documentVisibilityPort, type VisibilityPort } from './visibility-port'

interface CursorStorage {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem?: (key: string) => void
}

interface RunEventStreamSharedOptions {
  baseUrl: string
  userId: string
  auth: TransportAuthPort
  signal: AbortSignal
  handlers: ProjectEventStreamHandlers
  fetch?: typeof globalThis.fetch
  storage?: CursorStorage | null
  random?: () => number
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>
  visibility?: VisibilityPort
}

/**
 * Exactly one scope, because the server accepts exactly one: `project_id` for a
 * single project, `organization_id` for everything the caller may read in the
 * active organisation. The two scopes issue different (and mutually
 * unacceptable) cursors, so they also keep different cursor namespaces below —
 * offering one scope's cursor to the other is a 422, not a resumable stream.
 */
export type RunProjectEventStreamOptions = RunEventStreamSharedOptions & (
  | { projectId: string; organizationId?: never }
  | { organizationId: string; projectId?: never }
)

const MIN_RECONNECT_MS = 500
const MAX_RECONNECT_MS = 15_000
const MAX_SEEN_EVENTS = 1_000
const HIDDEN_GRACE_MS = 60_000
// Three missed backend heartbeats. Keep aligned with the server's
// EVENT_STREAM_HEARTBEAT_SECONDS default (15 seconds).
const STREAM_SILENCE_TIMEOUT_MS = 45_000

export async function runProjectEventStream({
  baseUrl,
  projectId,
  organizationId,
  userId,
  auth,
  signal,
  handlers,
  fetch: fetchImpl = globalThis.fetch,
  storage = safeSessionStorage(),
  random = Math.random,
  sleep = abortableSleep,
  visibility = documentVisibilityPort,
}: RunProjectEventStreamOptions): Promise<void> {
  const scope = organizationId
    ? { kind: 'organization' as const, id: organizationId }
    : { kind: 'project' as const, id: projectId ?? '' }
  if (!scope.id) return
  const cursorKey = scope.kind === 'organization'
    ? organizationEventCursorKey(userId, scope.id)
    : projectEventCursorKey(userId, scope.id)
  const scopeQuery = scope.kind === 'organization'
    ? `organization_id=${encodeURIComponent(scope.id)}`
    : `project_id=${encodeURIComponent(scope.id)}`
  // Project scope answers for one project and drops anything else. Organisation
  // scope trusts the server: every frame it delivers already passed the caller's
  // current permission on the event's own project, re-evaluated each poll.
  const acceptProjectId = scope.kind === 'organization' ? null : scope.id
  let cursor = safeRead(storage, cursorKey)
  // Cursors the server has already refused for this scope. Re-offering one is
  // the reconnect loop this bound exists to stop.
  const rejectedCursors = new Set<string>()
  let reconnectMs = MIN_RECONNECT_MS
  const seenEvents = new Set<string>()
  const seenOrder: string[] = []
  const aggregateRevisions = new Map<string, number>()
  let activeAttempt: AbortController | null = null
  let hiddenGraceTimer: ReturnType<typeof globalThis.setTimeout> | null = null
  let pausedForVisibility = false
  let visibleWaiter: (() => void) | null = null
  let resetActiveSilenceWatchdog: (() => void) | null = null

  const clearHiddenGrace = () => {
    if (hiddenGraceTimer === null) return
    globalThis.clearTimeout(hiddenGraceTimer)
    hiddenGraceTimer = null
  }
  const handleVisibilityChange = () => {
    if (visibility.state() === 'visible') {
      clearHiddenGrace()
      resetActiveSilenceWatchdog?.()
      visibleWaiter?.()
      return
    }
    if (hiddenGraceTimer !== null || pausedForVisibility) return
    hiddenGraceTimer = globalThis.setTimeout(() => {
      hiddenGraceTimer = null
      if (visibility.state() !== 'hidden') return
      pausedForVisibility = true
      activeAttempt?.abort()
    }, HIDDEN_GRACE_MS)
  }
  const waitForVisible = (): Promise<void> => {
    if (signal.aborted || visibility.state() === 'visible') return Promise.resolve()
    return new Promise((resolve) => {
      const finish = () => {
        signal.removeEventListener('abort', finish)
        if (visibleWaiter === finish) visibleWaiter = null
        resolve()
      }
      visibleWaiter = finish
      signal.addEventListener('abort', finish, { once: true })
      if (signal.aborted || visibility.state() === 'visible') finish()
    })
  }

  const unsubscribeVisibility = visibility.subscribe(handleVisibilityChange)
  handleVisibilityChange()

  try {
    while (!signal.aborted) {
      if (pausedForVisibility) {
        if (visibility.state() === 'hidden') await waitForVisible()
        if (signal.aborted) return
        pausedForVisibility = false
        reconnectMs = MIN_RECONNECT_MS
      }

      let accessToken: string | null
      let activeOrganizationId: string | null = null
      try {
        accessToken = await auth.getAccessToken()
        activeOrganizationId = await auth.getActiveOrganizationId?.() ?? null
      } catch {
        accessToken = null
      }
      if (!accessToken || signal.aborted) return
      if (pausedForVisibility && visibility.state() === 'hidden') continue

      const headers = new Headers({
        Accept: 'text/event-stream',
        Authorization: `Bearer ${accessToken}`,
        'Cache-Control': 'no-cache',
      })
      if (activeOrganizationId) {
        headers.set('X-Kyumi-Organization-Id', activeOrganizationId)
      }
      if (cursor && rejectedCursors.has(cursor)) cursor = null
      const sentCursor = Boolean(cursor)
      if (cursor) headers.set('Last-Event-ID', cursor)

      const attemptController = new AbortController()
      activeAttempt = attemptController
      const unlinkOuterAbort = linkAbort(signal, attemptController)
      let silenceTimer: ReturnType<typeof globalThis.setTimeout> | null = null
      const clearSilenceWatchdog = () => {
        if (silenceTimer === null) return
        globalThis.clearTimeout(silenceTimer)
        silenceTimer = null
      }
      const armSilenceWatchdog = () => {
        clearSilenceWatchdog()
        silenceTimer = globalThis.setTimeout(() => {
          silenceTimer = null
          if (visibility.state() === 'hidden') return
          attemptController.abort()
        }, STREAM_SILENCE_TIMEOUT_MS)
      }
      resetActiveSilenceWatchdog = armSilenceWatchdog
      armSilenceWatchdog()
      try {
        let response: Response
        try {
          response = await fetchImpl(
            `${baseUrl.replace(/\/$/, '')}/events/stream?${scopeQuery}`,
            { method: 'GET', headers, signal: attemptController.signal },
          )
        } catch {
          if (signal.aborted) return
          if (pausedForVisibility) continue
          clearSilenceWatchdog()
          await sleep(jitter(reconnectMs, random), signal)
          reconnectMs = Math.min(MAX_RECONNECT_MS, reconnectMs * 2)
          continue
        }

        if (signal.aborted) return
        if (pausedForVisibility && attemptController.signal.aborted) continue

        if (response.status === 409) {
          const currentCursor = await resyncCursor(response)
          if (!currentCursor) return
          cursor = currentCursor
          safeWrite(storage, cursorKey, cursor)
          aggregateRevisions.clear()
          await handlers.onResyncRequired(cursor)
          reconnectMs = MIN_RECONNECT_MS
          continue
        }
        // 422 `invalid_event_scope_or_cursor`: the cursor we offered does not
        // belong to this scope - a project cursor sent to the organisation
        // stream, or the reverse. The cursor is dropped once, never offered
        // again, and the connection restarts from the live edge with a
        // reconcile. A *cursorless* 422 is a scope problem rather than a cursor
        // one, so it falls through to ordinary backoff instead of spinning.
        if (response.status === 422 && sentCursor && cursor) {
          rejectedCursors.add(cursor)
          cursor = null
          safeForget(storage, cursorKey)
          seenEvents.clear()
          seenOrder.length = 0
          aggregateRevisions.clear()
          await handlers.onResyncRequired(null)
          reconnectMs = MIN_RECONNECT_MS
          continue
        }
        if (response.status === 401 || response.status === 403) {
          await handlers.onAccessRevoked?.()
          return
        }
        if (!response.ok || !response.body) {
          clearSilenceWatchdog()
          await sleep(jitter(reconnectMs, random), signal)
          reconnectMs = Math.min(MAX_RECONNECT_MS, reconnectMs * 2)
          continue
        }

        let acceptedFrame = false
        const parser = new SseFrameParser()
        const reader = response.body.getReader()
        try {
          while (!attemptController.signal.aborted) {
            const { done, value } = await reader.read()
            armSilenceWatchdog()
            const frames = done ? parser.finish() : parser.feed(value)
            for (const frame of frames) {
              if (frame.retry !== undefined) {
                reconnectMs = Math.max(
                  MIN_RECONNECT_MS,
                  Math.min(MAX_RECONNECT_MS, frame.retry),
                )
              }
              const outcome = await acceptFrame(frame, {
                acceptProjectId,
                handlers,
                seenEvents,
                seenOrder,
                aggregateRevisions,
                resumed: sentCursor,
              })
              if (outcome.stop) return
              if (outcome.cursor) {
                cursor = outcome.cursor
                safeWrite(storage, cursorKey, cursor)
              }
              acceptedFrame ||= outcome.accepted
              if (signal.aborted) return
            }
            if (done) break
          }
        } catch {
          if (signal.aborted) return
        } finally {
          reader.releaseLock()
        }

        if (signal.aborted) return
        if (pausedForVisibility) continue
        if (acceptedFrame) reconnectMs = MIN_RECONNECT_MS
        clearSilenceWatchdog()
        await sleep(jitter(reconnectMs, random), signal)
        reconnectMs = Math.min(MAX_RECONNECT_MS, reconnectMs * 2)
      } finally {
        clearSilenceWatchdog()
        if (resetActiveSilenceWatchdog === armSilenceWatchdog) {
          resetActiveSilenceWatchdog = null
        }
        unlinkOuterAbort()
        if (activeAttempt === attemptController) activeAttempt = null
      }
    }
  } finally {
    clearHiddenGrace()
    const pendingVisibleWaiter = visibleWaiter as (() => void) | null
    pendingVisibleWaiter?.()
    unsubscribeVisibility()
  }
}

interface FrameState {
  /** The only project this stream answers for, or null for organisation scope. */
  acceptProjectId: string | null
  handlers: ProjectEventStreamHandlers
  seenEvents: Set<string>
  seenOrder: string[]
  aggregateRevisions: Map<string, number>
  resumed: boolean
}

async function acceptFrame(
  frame: SseFrame,
  state: FrameState,
): Promise<{ accepted: boolean; cursor?: string; stop?: boolean }> {
  if (frame.event === 'stream.access-revoked.v1') {
    await state.handlers.onAccessRevoked?.()
    return { accepted: true, stop: true }
  }
  if (frame.event === 'stream.ready.v1') {
    const parsed = parseJsonRecord(frame.data)
    const cursor = typeof parsed?.cursor === 'string' ? parsed.cursor : frame.id
    if (!cursor) return { accepted: false }
    state.aggregateRevisions.clear()
    await state.handlers.onReady(cursor, { resumed: state.resumed })
    return { accepted: true, cursor }
  }
  if (frame.event !== 'domain-event') return { accepted: false }

  const event = parseDomainEvent(frame.data)
  if (!event) return { accepted: false }
  if (state.acceptProjectId !== null
    && event.project_id !== null
    && event.project_id !== state.acceptProjectId) {
    return { accepted: false }
  }
  if (state.seenEvents.has(event.event_id)) {
    return { accepted: false, ...(frame.id ? { cursor: frame.id } : {}) }
  }
  rememberEvent(state.seenEvents, state.seenOrder, event.event_id)
  const revision = typeof event.aggregate_revision === 'number'
    ? event.aggregate_revision
    : Number(event.aggregate_revision)
  const aggregateKey = `${event.aggregate_type}:${event.aggregate_id}`
  const previousRevision = state.aggregateRevisions.get(aggregateKey)
  state.aggregateRevisions.set(aggregateKey, revision)
  if (previousRevision !== undefined && Number.isFinite(revision) && revision > previousRevision + 1) {
    await state.handlers.onGap(event)
  } else if (previousRevision === undefined || revision > previousRevision) {
    await state.handlers.onEvent(event)
  }
  return { accepted: true, cursor: frame.id ?? event.cursor }
}

function parseDomainEvent(value: string): DomainEventEnvelopeV1 | null {
  const event = parseJsonRecord(value)
  if (!event
    || typeof event.event_id !== 'string'
    || typeof event.event_type !== 'string'
    || event.schema_version !== 1
    // A self-scoped event (queue.changed.v1) names a person, not a project.
    || !(typeof event.project_id === 'string'
      || (event.project_id === null && event.delivery_scope === 'principal_self'))
    || typeof event.aggregate_type !== 'string'
    || typeof event.aggregate_id !== 'string'
    || !('aggregate_revision' in event)
    || typeof event.cursor !== 'string'
    || !event.payload
    || typeof event.payload !== 'object'
    || Array.isArray(event.payload)) return null
  return event as unknown as DomainEventEnvelopeV1
}

function parseJsonRecord(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

async function resyncCursor(response: Response): Promise<string | null> {
  try {
    const body = await response.json() as {
      error?: { code?: unknown; details?: { current_cursor?: unknown } }
    }
    return body.error?.code === 'resync_required'
      && typeof body.error.details?.current_cursor === 'string'
      ? body.error.details.current_cursor
      : null
  } catch {
    return null
  }
}

function rememberEvent(seen: Set<string>, order: string[], eventId: string): void {
  seen.add(eventId)
  order.push(eventId)
  if (order.length <= MAX_SEEN_EVENTS) return
  const removed = order.shift()
  if (removed) seen.delete(removed)
}

function projectEventCursorKey(userId: string, projectId: string): string {
  return `kyumi:event-cursor:v1:${userId}:${projectId}`
}

// A separate namespace, not a separate suffix: the organisation scope's cursors
// are a different format bound to the actor and the organisation, and the
// server refuses one scope's cursor offered to the other. Sharing the key would
// guarantee that refusal on every first connect.
function organizationEventCursorKey(userId: string, organizationId: string): string {
  return `kyumi:org-event-cursor:v1:${userId}:${organizationId}`
}

function safeSessionStorage(): CursorStorage | null {
  try {
    return globalThis.sessionStorage ?? null
  } catch {
    return null
  }
}

function safeRead(storage: CursorStorage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function safeForget(storage: CursorStorage | null, key: string): void {
  try {
    if (storage?.removeItem) storage.removeItem(key)
    else storage?.setItem(key, '')
  } catch {
    // Same reasoning as safeWrite: the in-memory cursor is the one that matters
    // for this connection, and it has already been dropped by the caller.
  }
}

function safeWrite(storage: CursorStorage | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value)
  } catch {
    // A private/locked-down browser may reject storage. The in-memory cursor
    // still protects this connection and the ready refetch closes restart gaps.
  }
}

function jitter(maximumMs: number, random: () => number): number {
  return Math.max(0, Math.floor(maximumMs * Math.min(1, Math.max(0, random()))))
}

function abortableSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted || milliseconds <= 0) {
      resolve()
      return
    }
    const timeout = globalThis.setTimeout(done, milliseconds)
    signal.addEventListener('abort', done, { once: true })
    function done() {
      globalThis.clearTimeout(timeout)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}

function linkAbort(signal: AbortSignal, controller: AbortController): () => void {
  const abort = () => controller.abort()
  if (signal.aborted) {
    abort()
    return () => undefined
  }
  signal.addEventListener('abort', abort, { once: true })
  return () => signal.removeEventListener('abort', abort)
}
