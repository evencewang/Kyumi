import { useEffect, useState, type ReactNode } from 'react'
import {
  createSupabaseTransportAuthPort,
  documentVisibilityPort,
  runProjectEventStream,
  type VisibilityPort,
} from '@/features/_shared'
import { track, type PresencePeersBucket } from '@/lib/analytics'
import { getBackendApiBaseUrl } from '@/lib/runtime-mode'
import {
  readPresencePreferences,
  tabSessionId,
  writeHideCursors,
  writeSharePointer,
} from './lib/preferences'
import { PresenceStore } from './lib/presence-store'
import { PresenceContext } from './presence-context'
import { fetchPresenceTicketRuntime } from './presence-ticket-runtime-client'
import type { PresenceFileResolver, PresenceMemberResolver } from './types'
import { openBrowserRealtimeSocket } from './websocket-transport'

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const
const INPUT_THROTTLE_MS = 1000

function peersBucket(count: number): PresencePeersBucket {
  if (count <= 0) return '0'
  if (count === 1) return '1'
  if (count <= 4) return '2-4'
  if (count <= 9) return '5-9'
  return '10+'
}

const browserTimers = {
  setTimeout: (callback: () => void, ms: number) => window.setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => window.clearTimeout(handle as number),
  setInterval: (callback: () => void, ms: number) => window.setInterval(callback, ms),
  clearInterval: (handle: unknown) => window.clearInterval(handle as number),
}

export interface PresenceProviderProps {
  projectId: string | undefined
  userId: string | undefined
  organizationId: string | undefined
  /** Names come from the organization member list the workspace already reads; never from the realtime plane. */
  resolveMember: PresenceMemberResolver
  /** Read the member list again (someone in the room is not in it yet). */
  refreshMembers: () => void
  /** File names for the avatar stack, from the project's file list the workspace already reads. */
  resolveFileName: PresenceFileResolver
  visibility?: VisibilityPort
  children: ReactNode
}

/**
 * Joins the project's live presence room while the workspace is open (add-live-presence D11). Fails open: if
 * presence is off, unreachable or refused, children render exactly as without it.
 */
export function PresenceProvider({
  projectId,
  userId,
  organizationId,
  resolveMember,
  refreshMembers,
  resolveFileName,
  visibility = documentVisibilityPort,
  children,
}: PresenceProviderProps) {
  const [store, setStore] = useState<PresenceStore | null>(null)
  // A page restored from the back/forward cache rejoins: pagehide stopped the old session for good.
  const [epoch, setEpoch] = useState(0)

  useEffect(() => {
    if (!projectId || !userId || !organizationId) return undefined
    const sid = tabSessionId()
    const next = new PresenceStore({
      ownUid: userId.toLowerCase(),
      resolveMember,
      refreshMembers,
      preferences: readPresencePreferences(),
      writePreferences: (patch) => {
        if (patch.hideCursors !== undefined) writeHideCursors(patch.hideCursors)
        if (patch.sharePointer !== undefined) writeSharePointer(patch.sharePointer)
      },
      fetchTicket: (signal) => fetchPresenceTicketRuntime({ projectId, sid, signal, now: Date.now }),
      openSocket: openBrowserRealtimeSocket,
      visibility,
      timers: browserTimers,
      now: Date.now,
      random: Math.random,
      onFailure: (reason) => track('presence_connect_failed', { reason }),
      onSessionEnd: ({ maxPeers, seconds }) => track(
        'presence_session',
        { max_peers_bucket: peersBucket(maxPeers), seconds },
        { unloading: true },
      ),
      sender: {
        now: () => performance.now(),
        requestFrame: (callback) => window.requestAnimationFrame(callback),
        cancelFrame: (handle) => window.cancelAnimationFrame(handle as number),
        setTimeout: browserTimers.setTimeout,
        clearTimeout: browserTimers.clearTimeout,
      },
    })
    setStore(next)
    next.start()

    // The shared project event stream (no new connection): honest clients leave the moment access ends.
    const events = new AbortController()
    void runProjectEventStream({
      baseUrl: getBackendApiBaseUrl(),
      userId,
      organizationId,
      auth: createSupabaseTransportAuthPort(),
      signal: events.signal,
      handlers: {
        // The API is reachable again: a tripped reconnect breaker may try at once.
        onReady: () => next.streamReconnected(),
        onEvent: () => undefined,
        onGap: () => undefined,
        onResyncRequired: () => undefined,
        onAccessRevoked: () => next.accessRevoked(),
      },
    })

    let lastInput = 0
    const onInput = () => {
      const now = Date.now()
      if (now - lastInput < INPUT_THROTTLE_MS) return
      lastInput = now
      next.noteInput()
    }
    for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { passive: true, capture: true })
    const onPageHide = () => next.stop()
    window.addEventListener('pagehide', onPageHide)
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setEpoch((value) => value + 1)
    }
    window.addEventListener('pageshow', onPageShow)

    return () => {
      for (const type of INPUT_EVENTS) window.removeEventListener(type, onInput, { capture: true })
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
      events.abort()
      next.stop()
      setStore((current) => (current === next ? null : current))
    }
    // The resolvers reach the store through setResolvers below, never as a reason to reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, userId, organizationId, visibility, epoch])

  useEffect(() => {
    store?.setResolvers(resolveMember, resolveFileName)
  }, [store, resolveMember, resolveFileName])

  return <PresenceContext value={store}>{children}</PresenceContext>
}

/** Tests only (not in the barrel): render children against a store built from fakes. */
export function PresenceStoreProvider({ store, children }: { store: PresenceStore | null; children: ReactNode }) {
  return <PresenceContext value={store}>{children}</PresenceContext>
}
